# Debian/glibc supports Remotion's compositor and Chromium; Alpine/musl does not.
FROM node:22-bookworm-slim AS builder
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY src/backend/package.json src/backend/package-lock.json ./
RUN npm ci
COPY src/backend/ ./
RUN npm run build && npm prune --omit=dev

FROM node:22-bookworm-slim AS remotion
WORKDIR /video-remotion
COPY src/video-remotion/package.json src/video-remotion/package-lock.json ./
# tsc and React types are required by runtime generated-composition validation.
RUN npm ci --include=dev
COPY src/video-remotion/ ./

FROM node:22-bookworm-slim AS production
RUN apt-get update && apt-get install -y --no-install-recommends \
    chromium fonts-noto-cjk fonts-noto-color-emoji wget ca-certificates \
    && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production \
    CHROME_PATH=/usr/bin/chromium \
    POETRY_DB_PATH=/app/data/poetry.db
WORKDIR /app
COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/dist ./dist
COPY --from=remotion --chown=node:node /video-remotion /video-remotion
RUN mkdir -p /opt/seed/vector \
    && if [ -f /video-remotion/public/assets/vector/manifest.json ]; then \
         cp -a /video-remotion/public/assets/vector/. /opt/seed/vector/; \
       fi
COPY src/content /content
COPY src/backend/scripts/docker-entrypoint.sh /usr/local/bin/lingxi-entrypoint
RUN chmod 755 /usr/local/bin/lingxi-entrypoint \
    && mkdir -p /app/data /app/public /app/storage /video-remotion/public/.generated /video-remotion/public/assets/vector \
    && chown -R node:node /app/data /app/public /app/storage /video-remotion/public/.generated /video-remotion/public/assets/vector /opt/seed
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget --no-verbose --tries=1 --spider http://localhost:3000/api/contents || exit 1
ENTRYPOINT ["/usr/local/bin/lingxi-entrypoint"]
CMD ["node", "dist/main.js"]
