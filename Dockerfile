# syntax=docker/dockerfile:1

FROM node:20-alpine AS build
WORKDIR /app

COPY package.json ./
COPY server/package.json ./server/package.json
COPY web/package.json ./web/package.json

RUN npm install

COPY web ./web
RUN npm -w web run build

COPY server ./server
RUN npm -w server run build

FROM node:20-alpine AS runtime
WORKDIR /app/server
ENV NODE_ENV=production
ENV PORT=8080

COPY server/package.json ./package.json
RUN npm install --omit=dev

COPY --from=build /app/web/dist ./public
COPY --from=build /app/server/dist ./dist
COPY --from=build /app/server/data ./data

EXPOSE 8080
CMD ["node", "dist/index.js"]
