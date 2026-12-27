# backend/Dockerfile

# ── Stage 1: Dependency installer ──────────────────────────────────────────────
# Separate stage so requirements are cached independently of app code changes.
# Alpine rather than Debian: far fewer system packages, so far fewer holes to patch.
FROM python:3.11-alpine AS builder

WORKDIR /build

COPY requirements.txt .
# --only-binary: every package has a ready-made build for Alpine, so no compiler is needed.
RUN pip install --no-cache-dir --only-binary :all: --prefix=/install -r requirements.txt


# ── Stage 2: Runtime image ─────────────────────────────────────────────────────
FROM python:3.11-alpine AS runtime

# Security updates first, then libmagic, which recognises PDFs by their contents
RUN apk upgrade --no-cache && apk add --no-cache libmagic

# Copy installed Python packages from builder stage
COPY --from=builder /install /usr/local
# Nothing is installed at runtime, and an installer is only useful to an intruder.
RUN pip uninstall -y pip setuptools wheel

WORKDIR /code

# ── Non-root user for security ─────────────────────────────────────────────────
RUN addgroup -S appgroup && adduser -S -G appgroup appuser

# Copy application code
COPY --chown=appuser:appgroup . .

# Copy and make entrypoint executable
COPY --chown=appuser:appgroup entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh

USER appuser

EXPOSE 8000

CMD ["/entrypoint.sh"]
