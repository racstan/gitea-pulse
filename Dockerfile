# gitea-pulse as a container. The default command is the dashboard (`serve`); `sync`, `report` and
# `mcp` work as arguments. It listens on every address inside the container, so publish it on your own
# computer only (-p 127.0.0.1:41873:41873) and open http://localhost:41873; it has no login, and with
# GITEA_PULSE_LOCAL_ONLY=1 (set below) it still answers only requests that name localhost.
# The history lives in /data/gitea-pulse.sqlite; mount a volume on /data to keep it.
# Build: docker buildx build --build-arg VERSION=0.1.0 -t rachitasthana/gitea-pulse:0.1.0 .

FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

FROM node:22-alpine
# tini passes signals on, so Ctrl+C and `docker stop` end the dashboard at once.
RUN apk add --no-cache tini && mkdir -p /data && chown node:node /data
WORKDIR /data
COPY --from=build /app/package.json /app/package.json
COPY --from=build /app/node_modules /app/node_modules
COPY --from=build /app/dist /app/dist
COPY dashboard /app/dashboard
COPY LICENSE.md README.md /app/

ARG VERSION=dev
LABEL org.opencontainers.image.title="gitea-pulse" \
      org.opencontainers.image.description="Insights into Gitea Actions CI: flaky jobs, slow steps, failure causes, pass rates and runner load." \
      org.opencontainers.image.source="https://github.com/racstan/gitea-pulse" \
      org.opencontainers.image.url="https://github.com/racstan/gitea-pulse#readme" \
      org.opencontainers.image.licenses="PolyForm-Noncommercial-1.0.0" \
      org.opencontainers.image.authors="Rachit Asthana" \
      org.opencontainers.image.version="${VERSION}"

ENV NODE_ENV=production \
    GITEA_PULSE_LOCAL_ONLY=1
VOLUME /data
EXPOSE 41873
USER node
ENTRYPOINT ["/sbin/tini", "--", "node", "/app/dist/cli.js"]
CMD ["serve", "--host", "0.0.0.0", "--db", "/data/gitea-pulse.sqlite"]
