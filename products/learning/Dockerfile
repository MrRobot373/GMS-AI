# Learning AI: one small image, the app and nothing else. Node 22.13+ carries the SQLite database built in.
FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build

FROM node:22-bookworm-slim
ENV NODE_ENV=production \
    HOSTNAME=0.0.0.0 \
    PORT=3100 \
    LEARNING_DATA_DIR=/data
WORKDIR /app
# The standalone server and its static files; courses and the encrypted keys live in /data.
COPY --from=build /app/.next/standalone ./
COPY --from=build /app/.next/static ./.next/static
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME ["/data"]
EXPOSE 3100
CMD ["node", "--disable-warning=ExperimentalWarning", "server.js"]
