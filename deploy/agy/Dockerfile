FROM node:24-bookworm-slim
# Lets the deploy prune this app's dangling images only.
LABEL com.zengineering.app=imt-agy
ARG AGY_VERSION=1.6.1
ENV AGY_VERSION=${AGY_VERSION}
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates curl dbus gnome-keyring libsecret-1-0 tini util-linux \
 && rm -rf /var/lib/apt/lists/* \
 && groupadd -g 10001 agy && useradd -m -u 10001 -g agy agy \
 && mkdir -p /opt/agy/bin \
 && curl -fsSL https://antigravity.google/cli/install.sh -o /tmp/install.sh \
 && bash /tmp/install.sh --dir /opt/agy/bin \
 && rm /tmp/install.sh \
 && chmod 755 /opt/agy/bin /opt/agy/bin/agy \
 && /opt/agy/bin/agy --version | grep -Fw "$AGY_VERSION"

COPY deploy/agy/locked.json deploy/agy/imt-worker.md /opt/agy/
# Plain COPY + chmod: Jenkins builds with the classic builder (no COPY --chmod).
COPY deploy/agy/entrypoint.sh /opt/agy/entrypoint.sh
RUN chmod 755 /opt/agy/entrypoint.sh
# Use the same login and restricted environment for interactive docker exec agy commands.
RUN ln -s /opt/agy/entrypoint.sh /usr/local/bin/agy
WORKDIR /app
COPY shared/ai-service-log.ts /shared/ai-service-log.ts
COPY services/agy-bridge/*.ts ./
RUN rm -f /app/*.test.ts
ENTRYPOINT ["/usr/bin/tini", "--", "/opt/agy/entrypoint.sh"]
