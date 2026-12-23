FROM python:3.11-alpine3.24@sha256:7fbad8e4652eae0186429a6f26cf5b23e27e8c6fd7ac4d0cfd7a6988cdeea1e1

# Set environment variables
ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1

# Set working directory
WORKDIR /app

# Stay on the pinned supported Alpine minor release; apply the vendor's
# signed security updates and install the existing health-check tool.
RUN apk upgrade --no-cache && apk add --no-cache curl

# Install uv
COPY --from=ghcr.io/astral-sh/uv:0.12.24@sha256:3af4716e991d6956a41e573eab705d0ee08500cd829ed30293eb8472f372c65a /uv /uvx /usr/local/bin/

# Copy dependency files
COPY pyproject.toml uv.lock ./

# Install locked runtime dependencies (no project install yet: app code is copied below)
# The base has a global setuptools unrelated to the locked runtime venv;
# its vendored jaraco.context and wheel are vulnerable and unused at runtime.
RUN uv sync --locked --no-dev --no-install-project --no-build \
    && python -m pip uninstall -y setuptools
# The app runs from source; stop `uv run` from trying to build/install the project
ENV UV_NO_SYNC=1

# Copy application code
COPY app/ ./app/
COPY alembic/ ./alembic/
COPY alembic.ini ./

RUN addgroup -S -g 10001 quantara \
    && adduser -S -u 10001 -G quantara -h /home/quantara quantara
USER 10001:10001

# Expose port
EXPOSE 8000

# Run migrations and start application
CMD ["sh", "-c", "uv run alembic upgrade head && uv run uvicorn app.main:app --host 0.0.0.0 --port 8000"]
