FROM python:3.13-slim
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY . .
# Patch the OS packages the pinned base has since had fixes for, and drop pip and setuptools: nothing installs at
# runtime, and their vendored copies (urllib3, msgpack) are what Trivy flags. Trivy fails the build on fixed HIGH/CRITICAL.
RUN apt-get update && apt-get upgrade -y && rm -rf /var/lib/apt/lists/* \n    && pip uninstall -y pip setuptools wheel
# Not root: a fixed uid so the check below (and `docker compose exec ai id -u`) is stable.
RUN useradd --system --uid 10001 --no-create-home app
USER app
EXPOSE 8000
HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=3 CMD ["python", "-c", "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/health')"]
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
