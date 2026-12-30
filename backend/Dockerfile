FROM node:20-alpine
WORKDIR /app
COPY package.json package-lock.json ./
COPY protocol/package.json protocol/
COPY backend/package.json backend/
RUN apk add --no-cache --virtual .build-deps python3 make g++ \
    && npm ci --omit=dev --workspace backend --workspace protocol \
    && apk del .build-deps
COPY protocol protocol
COPY backend backend
WORKDIR /app/backend
EXPOSE 4000
CMD ["npx", "tsx", "src/index.ts"]
