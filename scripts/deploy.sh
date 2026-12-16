#!/bin/sh
# Build the image from the local database and model, ship it to web01 over SSH, and restart the stack.
# Usage: scripts/deploy.sh [tag]   (default: UTC timestamp)
set -eu
host=wompland01web
stack=/opt/stacks/davemcp
tag=${1:-$(date -u +%Y%m%d-%H%M)}

test -f scripting-news.db || { echo "run npm run ingest first" >&2; exit 1; }
docker build --platform linux/amd64 -t "davemcp:$tag" .
docker save "davemcp:$tag" | gzip | ssh "$host" 'gunzip | docker load'
ssh "$host" "mkdir -p $stack && test -f $stack/compose.yaml" || scp deploy/compose.yaml "$host:$stack/compose.yaml"
ssh "$host" "cd $stack && sed -i 's|image: davemcp:.*|image: davemcp:$tag|' compose.yaml && docker compose up -d"
for i in $(seq 1 30); do
  ssh "$host" 'curl -sf http://127.0.0.1:8790/health' >/dev/null && { echo "davemcp:$tag is up"; exit 0; }
  sleep 2
done
echo "health check failed" >&2
exit 1
