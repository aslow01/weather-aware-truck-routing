FROM node:24-slim AS web
WORKDIR /app/frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/ ./
# Usage-metrics endpoint, baked into the bundle at build time (docs/DECISIONS.md). Render passes service env vars
# (render.yaml) to Docker builds as build args; the default keeps the value if it does not. Local builds can turn it
# off with --build-arg VITE_METRICS_URL=
ARG VITE_METRICS_URL=https://metricas.matiasormeno.com.ar/e
ENV VITE_METRICS_URL=$VITE_METRICS_URL
RUN npm run build

FROM python:3.11-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy
COPY --from=ghcr.io/astral-sh/uv:0.12.13 /uv /usr/local/bin/uv
WORKDIR /app/backend
COPY backend/pyproject.toml backend/uv.lock backend/.python-version ./
RUN uv sync --frozen --no-dev --no-install-project
COPY backend/ ./
COPY --from=web /app/frontend/dist /app/frontend/dist
# Serve the scripts, styles and the places list gzipped (WhiteNoise sends the .gz file to a browser that accepts it):
# the entry script is about 600 KB plain and about 180 KB gzipped.
RUN /app/backend/.venv/bin/python -m whitenoise.compress /app/frontend/dist
RUN useradd --create-home app
USER app
ENV PATH="/app/backend/.venv/bin:$PATH" DJANGO_DEBUG=0 WTR_FRONTEND_DIST=/app/frontend/dist PORT=8000
EXPOSE 8000
CMD ["sh", "-c", "exec gunicorn config.wsgi:application --bind 0.0.0.0:${PORT} --workers 1 --threads 8 --timeout 90 --access-logfile - --access-logformat '%(h)s %(t)s %(m)s %(U)s %(s)s %(B)s %(M)sms'"]
# Access log format omits the query string (%(q)s): origin and destination text never reaches the logs.
