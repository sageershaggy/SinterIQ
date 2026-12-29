FROM mcr.microsoft.com/playwright:v1.63.0-noble
LABEL com.zengineering.app=imt-page-reader
WORKDIR /app
RUN npm init -y >/dev/null && npm pkg set type=module && npm install --omit=dev --no-audit --no-fund playwright@1.63.0 ipaddr.js@2.5.0
COPY shared/public-url.ts shared/robots.ts ./shared/
COPY services/page-reader/ ./services/page-reader/
ENV HOME=/tmp
USER pwuser
ENTRYPOINT ["node", "services/page-reader/server.mjs"]
