FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY web ./web
COPY src ./src
COPY scripts/build.ts ./scripts/
RUN npm run build && npm prune --omit=dev --ignore-scripts --offline --no-audit

FROM node:24-alpine
WORKDIR /app
ENV HOST=0.0.0.0
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/src ./src
COPY --from=build /app/dist ./dist
COPY data/mainnet.json.gz ./data/
USER node
EXPOSE 4663
CMD ["node", "src/server.ts"]
