# The root .dockerignore excludes deploy/codex. For the classic builder use this
# minimal context from the repository root (BuildKit uses Dockerfile.dockerignore).
# tar --exclude='*.test.ts' -cf - deploy/codex/Dockerfile deploy/codex/entrypoint.sh shared/ai-service-log.ts services/agy-bridge/*.ts | DOCKER_BUILDKIT=0 docker build -f deploy/codex/Dockerfile -t imt-codex-imt-codex -
FROM node:24-bookworm-slim
LABEL com.zengineering.app=imt-codex
ENV BRIDGE_ENGINE=codex
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates tini util-linux \
 && rm -rf /var/lib/apt/lists/* \
 && groupadd -g 10001 codex && useradd -m -u 10001 -g codex codex \
 && npm install -g @openai/codex@0.178.0 \
 && codex --version | grep -Fw '0.178.0' \
 && mv /usr/local/bin/codex /usr/local/bin/codex-real

COPY deploy/codex/entrypoint.sh /opt/codex/entrypoint.sh
RUN chmod 755 /opt/codex/entrypoint.sh \
 && ln -s /opt/codex/entrypoint.sh /usr/local/bin/codex
WORKDIR /app
COPY shared/ai-service-log.ts /shared/ai-service-log.ts
COPY services/agy-bridge/*.ts ./
ENTRYPOINT ["/usr/bin/tini", "--", "/opt/codex/entrypoint.sh"]
