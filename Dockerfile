FROM node:26-slim
WORKDIR /app
ENV NODE_ENV=production PORT=3000 DB_PATH=/app/scripting-news.db MODEL_CACHE=/app/models
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY src ./src
# Built on the host by `npm run ingest`; the image only embeds queries.
COPY models ./models
COPY scripting-news.db ./
EXPOSE 3000
HEALTHCHECK CMD node -e "fetch('http://localhost:3000/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "src/server.ts"]
