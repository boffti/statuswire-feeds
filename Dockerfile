# statuswire-feeds in Docker: src/node.ts runs src/worker.ts with a SQLite file and a folder in /data.
# Build: docker build -t statuswire-feeds .    Run: docs/run-your-own.md, "In Docker", or the dashboard repo's compose.yaml.
FROM node:24.23.0-alpine3.23 AS deps
WORKDIR /app
# The same pnpm as CI (.github/workflows/ci.yml). Production dependencies only, exactly as pnpm-lock.yaml has them.
RUN npm install --global pnpm@12.4.2
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --prod --frozen-lockfile

FROM node:24.23.0-alpine3.23
ENV NODE_ENV=production PORT=8787 DATA_DIR=/data
WORKDIR /app
# Node runs the TypeScript as it is (type stripping): there is no build step. The code belongs to root and is only
# read; the server's user can write nowhere but /data.
COPY --from=deps /app/node_modules ./node_modules
# This repo's licence and notices. Each npm package in node_modules carries its own.
COPY package.json LICENSE THIRD_PARTY_NOTICES.md ./
COPY src ./src
COPY lib ./lib
COPY migrations ./migrations
COPY logos ./logos
RUN mkdir /data && chown node:node /data
VOLUME /data
USER node
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s \
  CMD wget -q -O /dev/null "http://127.0.0.1:${PORT}/v1/vendors.json" || exit 1
# SIGTERM (docker stop) lets a running pass finish for up to 25 seconds: give the container 30 (`stop_grace_period`).
STOPSIGNAL SIGTERM
CMD ["node", "--no-warnings", "src/node.ts"]
