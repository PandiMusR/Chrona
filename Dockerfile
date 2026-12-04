FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM node:22-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production PORT=8080 CHRONA_DATA_DIR=/data
RUN install -d -m 0700 -o node -g node /data
COPY package*.json ./
RUN npm ci --omit=dev --omit=optional && npm cache clean --force
COPY --from=build /app/dist ./dist
COPY --from=build /app/server-build ./server-build
COPY LICENSE ./LICENSE
USER node
EXPOSE 8080
CMD ["node", "server-build/server/main.js"]
