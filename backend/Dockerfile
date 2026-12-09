FROM node:24-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY . .
ENV NODE_ENV=production
# Not root: the node image ships an unprivileged `node` user (uid 1000). The app only reads /app and writes /tmp.
USER node
EXPOSE 5000
# The worker (same image) overrides this in docker-compose.yml: it has no port to probe.
HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=3 CMD wget -q -O /dev/null http://127.0.0.1:5000/health || exit 1
CMD ["node", "src/server.js"]
