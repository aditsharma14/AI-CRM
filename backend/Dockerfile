FROM node:25-alpine@sha256:bdf2cca6fe3dabd014ea60163eca3f0f7015fbd5c7ee1b0e9ccb4ced6eb02ef4
# Patch what the pinned base has since had fixes for (Trivy fails the build on fixed HIGH/CRITICAL findings, e.g. busybox).
RUN apk upgrade --no-cache
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY . .
# The runtime never runs npm or corepack, and the base image's copy of npm bundles its own `tar` (Trivy flags it
# every few weeks, none of it ours): remove them, which also leaves nothing to fetch or install packages with.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack     /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack
ENV NODE_ENV=production
# Not root: the node image ships an unprivileged `node` user (uid 1000). The app only reads /app and writes /tmp.
USER node
EXPOSE 5000
# The worker (same image) overrides this in docker-compose.yml: it has no port to probe.
HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=3 CMD wget -q -O /dev/null http://127.0.0.1:5000/health || exit 1
CMD ["node", "--import", "./src/telemetry/register.js", "src/server.js"]
