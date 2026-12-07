FROM node:22-bookworm-slim

RUN apt-get update \
    && apt-get install --no-install-recommends -y \
        ca-certificates \
        clamav \
        clamav-freshclam \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY --chown=clamav:clamav . .

RUN mkdir -p uploads storage \
    && chown -R clamav:clamav uploads storage /var/lib/clamav /var/log/clamav /var/run/clamav \
    && chmod +x scripts/docker-entrypoint.sh

ENV NODE_ENV=production \
    CLAMAV_COMMAND=/usr/bin/clamscan \
    UPLOAD_VIRUS_SCAN_MODE=required

USER clamav

EXPOSE 8080

ENTRYPOINT ["./scripts/docker-entrypoint.sh"]
CMD ["node", "src/server.js"]
