FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates python3 make g++ age
WORKDIR /app
COPY . .
RUN npm ci && npm run build --workspace @nook/api
LABEL org.opencontainers.image.revision="__REVISION__"
CMD ["node","--import","tsx","scripts/ops/photo-backup.ts","backup"]
