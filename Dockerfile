FROM node:24-alpine AS build
WORKDIR /app
COPY package*.json tsconfig.json ./
RUN npm ci --ignore-scripts
COPY src ./src
RUN npx tsc

FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production QUERYSAFE_HOST=0.0.0.0 QUERYSAFE_PORT=3333
COPY package*.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY --from=build /app/dist ./dist
USER node
EXPOSE 3333
ENTRYPOINT ["node", "dist/index.js", "--http"]
