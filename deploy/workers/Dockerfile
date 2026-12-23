FROM node:24-bookworm-slim
LABEL com.zengineering.app=imt-workers
WORKDIR /app
COPY deploy/workers/server.mjs ./
CMD ["node", "server.mjs"]
