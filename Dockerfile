# Epistemy M3 — single image, two entrypoints (serve / worker).
FROM public.ecr.aws/docker/library/python:3.11-slim

ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1
WORKDIR /app

# System libs needed by psycopg2 and python-pptx (lxml); antiword reads .doc.
RUN apt-get update && apt-get install -y --no-install-recommends \
    libpq5 libxml2 libxslt1.1 antiword && rm -rf /var/lib/apt/lists/*

COPY requirements-runtime.txt ./
RUN pip install --no-cache-dir -r requirements-runtime.txt

COPY backend ./backend
# Epistemy+ pilot package: create_app() imports epistemy_plus.api at startup and
# migrate() applies epistemy_plus/db/*.sql, so the package must be in the image.
COPY epistemy_plus ./epistemy_plus

EXPOSE 8080
ENTRYPOINT ["python", "-m", "backend.app.main"]
CMD ["serve"]
