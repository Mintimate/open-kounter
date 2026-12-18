# Build Vite natively once. Only static assets and pure JS production dependencies
# cross architectures. The runtime base below is resolved for each target.
FROM --platform=$BUILDPLATFORM node:22-bookworm-slim AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci --no-audit --no-fund
COPY index.html vite.config.js tailwind.config.js postcss.config.js ./
COPY src ./src
COPY public ./public
RUN npm run build -- --mode selfhost && npm prune --omit=dev --no-audit --no-fund

FROM --platform=$BUILDPLATFORM node:22-bookworm-slim AS drivers
WORKDIR /app/server
COPY server/package*.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund

FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/dist ./dist
COPY --from=build /app/node_modules ./node_modules
COPY --from=drivers /app/server/node_modules ./server/node_modules
COPY package.json ./
COPY server ./server
COPY cloud-functions/api ./cloud-functions/api
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s CMD ["node","-e","fetch('http://127.0.0.1:8080/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["node", "server/index.js"]
