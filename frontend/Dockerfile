# frontend/Dockerfile
#   docker compose uses the `dev` target; a plain `docker build` gives the production image.

# ── Dependencies ───────────────────────────────────────────────────────────────
FROM node:26-alpine AS deps
WORKDIR /app
# Cached unless package.json changes.
COPY package*.json ./
RUN npm ci

# ── Dev server with hot reload (docker compose) ────────────────────────────────
FROM deps AS dev
COPY . .
EXPOSE 5173
CMD ["npm", "run", "dev"]

# ── Production build ───────────────────────────────────────────────────────────
FROM deps AS builder
# Baked into the bundle at build time. Override with --build-arg VITE_API_URL=https://…
ARG VITE_API_URL=http://localhost
ENV VITE_API_URL=${VITE_API_URL}
COPY . .
RUN npm run build

# ── Production image: static files behind Nginx, no Node.js at runtime ─────────
FROM nginx:stable-alpine AS runtime
RUN apk upgrade --no-cache
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=builder /app/dist /usr/share/nginx/html
EXPOSE 80
CMD ["nginx", "-g", "daemon off;"]
