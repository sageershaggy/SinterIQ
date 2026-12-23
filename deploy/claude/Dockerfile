FROM node:24-bookworm-slim
LABEL com.zengineering.app=imt-claude
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates tini \
 && rm -rf /var/lib/apt/lists/* \
 && groupadd -g 10001 claude && useradd -m -u 10001 -g claude claude \
 && npm install -g @anthropic-ai/claude-code@2.1.356 \
 && claude --version | grep -F '2.1.356'
ENV DISABLE_AUTOUPDATER=1 CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1
WORKDIR /app
COPY scripts/claude-ask.mjs ./scripts/
COPY deploy/claude/server.mjs ./deploy/claude/
USER claude
ENTRYPOINT ["/usr/bin/tini", "-g", "--", "node", "deploy/claude/server.mjs"]
