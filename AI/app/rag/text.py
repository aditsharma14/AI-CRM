"""Tokenizing, chunking and the term-frequency sparse vector: shared by the index and the query so they agree."""

import re
import zlib
from collections import Counter

STOPWORDS = frozenset(
    [
        "a",
        "an",
        "the",
        "and",
        "or",
        "of",
        "to",
        "in",
        "on",
        "at",
        "for",
        "with",
        "by",
        "from",
        "is",
        "are",
        "was",
        "were",
        "be",
        "been",
        "it",
        "its",
        "this",
        "that",
        "these",
        "those",
        "as",
        "about",
        "what",
        "which",
        "who",
        "whom",
        "how",
        "when",
        "where",
        "why",
        "do",
        "does",
        "did",
        "i",
        "we",
        "you",
        "they",
        "he",
        "she",
        "me",
        "my",
        "our",
        "your",
        "their",
        "can",
        "could",
        "should",
        "would",
        "will",
        "not",
        "no",
        "yes",
        "any",
        "all",
        "have",
        "has",
        "had",
        "many",
        "much",
        "might",
        "because",
        "there",
        "then",
        "than",
        "so",
        "if",
        "but",
    ]
)
SPARSE_SPACE = 1 << 20
_WORD = re.compile(r"[a-z0-9ऀ-ॿ]+")


def stem(token: str) -> str:
    # Plurals only: enough that "deals" finds "deal" without a language model.
    return token[:-1] if len(token) > 3 and token.endswith("s") and not token.endswith("ss") else token


def tokens(text: str, *, keep_stopwords: bool = False) -> list[str]:
    found = [stem(t) for t in _WORD.findall(text.lower())]
    return found if keep_stopwords else [t for t in found if t not in STOPWORDS]


def sparse_vector(text: str) -> tuple[list[int], list[float]]:
    """Term frequencies on a hashed vocabulary. Qdrant's IDF modifier weights them at query time."""
    counts = Counter(zlib.crc32(t.encode()) % SPARSE_SPACE for t in tokens(text))
    indices = sorted(counts)
    return indices, [float(counts[i]) for i in indices]


def chunk(text: str, size: int = 600, overlap: int = 100) -> list[str]:
    """Greedy word windows of about `size` characters, each starting `overlap` characters before the last one ended."""
    words = text.split()
    chunks: list[str] = []
    current: list[str] = []
    length = 0
    for word in words:
        if current and length + len(word) + 1 > size:
            chunks.append(" ".join(current))
            tail: list[str] = []
            tail_len = 0
            for w in reversed(current):
                if tail_len + len(w) + 1 > overlap:
                    break
                tail.insert(0, w)
                tail_len += len(w) + 1
            current, length = tail, tail_len
        current.append(word)
        length += len(word) + 1
    if current:
        chunks.append(" ".join(current))
    return chunks
