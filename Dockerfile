FROM node:26-slim
WORKDIR /app
ENV NODE_ENV=production PORT=3000 DB_PATH=/app/state/scripting-news.db MODEL_CACHE=/app/models
COPY package.json package-lock.json ./
# Skip install scripts: onnxruntime-node's only downloads CUDA libraries; the CPU binaries ship in the package,
# for every platform, so drop the macOS and Windows ones.
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force \
 && rm -rf node_modules/onnxruntime-node/bin/*/darwin node_modules/onnxruntime-node/bin/*/win32
COPY src ./src
# The model is cached on the host by `npm run ingest`. The database lives in the /app/state volume,
# seeded by scripts/deploy.sh and refreshed daily by the server from Dave's live outline.
COPY models ./models
EXPOSE 3000
HEALTHCHECK CMD node -e "fetch('http://localhost:3000/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "src/server.ts"]
