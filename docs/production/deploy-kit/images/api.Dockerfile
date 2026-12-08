FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates python3 make g++
WORKDIR /app
COPY . .
RUN npm ci && npm run build --workspace @nook/api
LABEL org.opencontainers.image.revision="__REVISION__"
CMD ["sh","scripts/ops/start-api.sh"]
