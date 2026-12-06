# The data pipeline: fetch, load, train, score. Used by docker compose and CI.
FROM python:3.12-slim
RUN apt-get update && apt-get install -y --no-install-recommends libgomp1 && rm -rf /var/lib/apt/lists/*
COPY --from=ghcr.io/astral-sh/uv:0.9 /uv /usr/local/bin/uv
WORKDIR /app/pipeline
COPY pipeline/pyproject.toml pipeline/uv.lock ./
RUN uv sync --frozen --no-dev --no-install-project
COPY pipeline/ ./
RUN uv sync --frozen --no-dev
ENV PATH="/app/pipeline/.venv/bin:$PATH"
ENTRYPOINT ["parcels"]
CMD ["all"]
