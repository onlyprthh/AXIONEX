FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm install --omit=dev
COPY tsconfig.json ./
COPY src ./src
RUN npm install --no-save typescript@5.7.0 && npx tsc -p tsconfig.json && npm prune --omit=dev
EXPOSE 8787
CMD ["node", "dist/index.js"]
