FROM python:3.13-slim@sha256:608ead88b4be5e5f73e861b3fc7cc07076c9565a907051140a252e4d7be36534
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY . .
# The local models (ADR 0033) are downloaded here, at build time, into the image: the running container never needs the
# network for them and HF_HUB_OFFLINE=1 makes that a guarantee. Their sources are fixed by the pinned fastembed release
# (fastembed==0.10.0 in requirements.txt), so a rebuild fetches the same files. Sizes: docs/evidence/ai/image-size.txt.
ENV FASTEMBED_CACHE_PATH=/opt/models
RUN python -c "from fastembed import TextEmbedding; from fastembed.rerank.cross_encoder import TextCrossEncoder; \
TextEmbedding(model_name='BAAI/bge-small-en-v1.5'); TextCrossEncoder(model_name='Xenova/ms-marco-MiniLM-L-6-v2')" \
    && chmod -R a+rX /opt/models
ENV HF_HUB_OFFLINE=1
# Patch the OS packages the pinned base has since had fixes for, and drop pip and setuptools: nothing installs at
# runtime, and their vendored copies (urllib3, msgpack) are what Trivy flags. Trivy fails the build on fixed HIGH/CRITICAL.
RUN apt-get update && apt-get upgrade -y && rm -rf /var/lib/apt/lists/* \
    && pip uninstall -y pip setuptools wheel
# Not root: a fixed uid so the check below (and `docker compose exec ai id -u`) is stable.
RUN useradd --system --uid 10001 --no-create-home app
USER app
EXPOSE 8000
HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=3 CMD ["python", "-c", "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/health')"]
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
