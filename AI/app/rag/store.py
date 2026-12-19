"""The only module that talks to Qdrant. Tenancy lives here: every read and delete is built with the org's filter by
`_org_filter`, and `search` cannot be called without an org id. Dense and sparse legs both carry the filter, and so does
the fusion. One collection per embedder (id and dimension in its name), `org_id` indexed as the tenant key."""

import asyncio
import re
import uuid
import warnings
from dataclasses import dataclass

from qdrant_client import AsyncQdrantClient
from qdrant_client import models as q

from app.rag.text import sparse_vector

DENSE, SPARSE = "dense", "sparse"
_NAMESPACE = uuid.UUID("6f1c2f0e-8a54-4c55-a1f6-2f6a3b0f7d11")


class TenantError(ValueError):
    """A store call without a usable org id. Never silently becomes an unscoped query."""


@dataclass(frozen=True)
class Hit:
    record_type: str
    record_id: str
    chunk_idx: int
    title: str
    text: str
    fused_rank: int


def collection_name(embedder_id: str, dim: int) -> str:
    return re.sub(r"[^a-z0-9_]+", "_", f"nimbus_{embedder_id}_{dim}".lower())


def _org_filter(org_id: str, *extra: q.FieldCondition) -> q.Filter:
    if not isinstance(org_id, str) or not org_id.strip():
        raise TenantError("org_id is required")
    return q.Filter(must=[q.FieldCondition(key="org_id", match=q.MatchValue(value=org_id)), *extra])


def _without_tombstones(scope: q.Filter) -> q.Filter:
    scope.must_not = [q.FieldCondition(key="tombstone", match=q.MatchValue(value=True))]
    return scope


def _eq(key: str, value: str) -> q.FieldCondition:
    return q.FieldCondition(key=key, match=q.MatchValue(value=value))


def point_id(org_id: str, record_type: str, record_id: str, idx: int) -> str:
    return str(uuid.uuid5(_NAMESPACE, f"{org_id}/{record_type}/{record_id}/{idx}"))


class Store:
    def __init__(self, url: str, embedder_id: str, dim: int, api_key: str = "") -> None:
        # The key goes on every call the client makes (the `api-key` header); empty sends none (development).
        self._client = AsyncQdrantClient(url=url, api_key=api_key or None) if url else AsyncQdrantClient(":memory:")
        self.collection = collection_name(embedder_id, dim)
        self._dim = dim
        self._ready = False
        self._locks: dict[tuple[str, str, str], asyncio.Lock] = {}

    async def ensure(self) -> None:
        if self._ready:
            return
        if not await self._client.collection_exists(self.collection):
            await self._client.create_collection(
                self.collection,
                vectors_config={DENSE: q.VectorParams(size=self._dim, distance=q.Distance.COSINE)},
                sparse_vectors_config={SPARSE: q.SparseVectorParams(modifier=q.Modifier.IDF)},
            )
            with warnings.catch_warnings():
                # The in-process store (tests) says payload indexes do nothing there; the server's honours it.
                warnings.simplefilter("ignore", UserWarning)
                await self._client.create_payload_index(
                    self.collection, "org_id", q.KeywordIndexParams(type=q.KeywordIndexType.KEYWORD, is_tenant=True)
                )
        self._ready = True

    async def close(self) -> None:
        await self._client.close()

    def _lock(self, key: tuple[str, str, str]) -> asyncio.Lock:
        return self._locks.setdefault(key, asyncio.Lock())

    async def upsert_record(
        self,
        *,
        org_id: str,
        record_type: str,
        record_id: str,
        version: int,
        title: str,
        chunks: list[str],
        vectors: list[list[float]],
    ) -> bool:
        """Replaces a record's chunks. Returns False (and writes nothing) when a newer version is already stored: an
        older job that finishes late must never put stale text back."""
        await self.ensure()
        scope = _org_filter(org_id, _eq("record_type", record_type), _eq("record_id", record_id))
        async with self._lock((org_id, record_type, record_id)):
            stored, _ = await self._client.scroll(
                self.collection, scroll_filter=scope, limit=500, with_payload=["version", "tombstone"]
            )
            for point in stored:
                have = int(point.payload["version"])  # type: ignore[index]
                # A tombstone is the version of a delete: an index call at or before it must not bring the record back.
                if point.payload.get("tombstone"):  # type: ignore[union-attr]
                    if have >= version:
                        return False
                elif have > version:
                    return False
            points = []
            for idx, (text, vec) in enumerate(zip(chunks, vectors, strict=True)):
                indices, values = sparse_vector(f"{title} {text}")
                points.append(
                    q.PointStruct(
                        id=point_id(org_id, record_type, record_id, idx),
                        vector={DENSE: vec, SPARSE: q.SparseVector(indices=indices, values=values)},
                        payload={
                            "org_id": org_id,
                            "record_type": record_type,
                            "record_id": record_id,
                            "chunk_idx": idx,
                            "version": version,
                            "title": title,
                            "text": text,
                        },
                    )
                )
            if points:
                await self._client.upsert(self.collection, points=points, wait=True)
            # Chunks past the new count belong to an older, longer text.
            stale = q.FieldCondition(key="chunk_idx", range=q.Range(gte=len(chunks)))
            await self._client.delete(
                self.collection,
                points_selector=q.FilterSelector(
                    filter=_org_filter(org_id, _eq("record_type", record_type), _eq("record_id", record_id), stale)
                ),
                wait=True,
            )
            return True

    async def delete_record(self, *, org_id: str, record_type: str, record_id: str, version: int) -> None:
        """Removes a record's chunks and leaves a tombstone at `version`: an index call for the record at or before it
        (a slow one that was already in flight) stores nothing. Searches never return a tombstone."""
        await self.ensure()
        scope = _org_filter(org_id, _eq("record_type", record_type), _eq("record_id", record_id))
        async with self._lock((org_id, record_type, record_id)):
            stored, _ = await self._client.scroll(
                self.collection, scroll_filter=scope, limit=500, with_payload=["version", "tombstone"]
            )
            newest = max([version] + [int(p.payload["version"]) for p in stored if p.payload.get("tombstone")])  # type: ignore[index,union-attr]
            await self._client.delete(self.collection, points_selector=q.FilterSelector(filter=scope), wait=True)
            await self._client.upsert(
                self.collection,
                points=[
                    q.PointStruct(
                        id=point_id(org_id, record_type, record_id, -1),
                        vector={DENSE: [1.0] + [0.0] * (self._dim - 1)},
                        payload={
                            "org_id": org_id,
                            "record_type": record_type,
                            "record_id": record_id,
                            "chunk_idx": -1,
                            "version": newest,
                            "tombstone": True,
                        },
                    )
                ],
                wait=True,
            )

    async def count(self, org_id: str) -> int:
        await self.ensure()
        res = await self._client.count(
            self.collection, count_filter=_without_tombstones(_org_filter(org_id)), exact=True
        )
        return res.count

    async def search(self, *, org_id: str, dense: list[float], sparse_text: str, limit: int) -> list[Hit]:
        """Hybrid search: dense and sparse legs, each filtered to the org, fused with reciprocal rank fusion by Qdrant.
        The one function every read goes through; `org_id` has no default and an empty one raises."""
        await self.ensure()
        scope = _without_tombstones(_org_filter(org_id))
        indices, values = sparse_vector(sparse_text)
        legs = [q.Prefetch(query=dense, using=DENSE, filter=scope, limit=limit)]
        if indices:
            legs.append(
                q.Prefetch(
                    query=q.SparseVector(indices=indices, values=values), using=SPARSE, filter=scope, limit=limit
                )
            )
        res = await self._client.query_points(
            self.collection,
            prefetch=legs,
            query=q.FusionQuery(fusion=q.Fusion.RRF),
            query_filter=scope,
            limit=limit,
            with_payload=True,
        )
        hits = []
        for rank, point in enumerate(res.points):
            p = point.payload or {}
            if p.get("org_id") != org_id:  # belt and braces: a mismatch is dropped, never returned
                continue
            hits.append(Hit(p["record_type"], p["record_id"], p["chunk_idx"], p["title"], p["text"], rank))
        return hits
