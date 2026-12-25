FROM node:24-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

FROM alpine:3.23
RUN apk add --no-cache nodejs
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json server.js db.js backup.js ./
COPY public ./public
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000 DB_PATH=/data/duck.db
VOLUME /data
EXPOSE 3000
CMD ["node", "server.js"]
