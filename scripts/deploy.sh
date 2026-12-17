#!/bin/sh
# Build the image, ship it to web01 over SSH, and restart the stack.
# Usage: scripts/deploy.sh [--db] [tag]
#   --db  also replace the server's index with the local scripting-news.db (needed after a schema
#         change; done automatically on first deploy). Otherwise the server keeps its own index,
#         which it refreshes daily.
set -eu
host=wompland01web
stack=/opt/stacks/davemcp
db=false
if [ "${1:-}" = "--db" ]; then db=true; shift; fi
tag=${1:-$(date -u +%Y%m%d-%H%M)}

docker build --platform linux/amd64 -t "davemcp:$tag" .
docker save "davemcp:$tag" | gzip | ssh "$host" 'gunzip | docker load'
docker rmi "davemcp:$tag" >/dev/null
ssh "$host" "mkdir -p $stack/state"
scp -q deploy/compose.yaml "$host:$stack/compose.yaml"
ssh "$host" "sed -i 's|image: davemcp:.*|image: davemcp:$tag|' $stack/compose.yaml"

if [ "$db" = false ] && ! ssh "$host" "test -f $stack/state/scripting-news.db"; then db=true; fi
if [ "$db" = true ]; then
  test -f scripting-news.db || { echo "run npm run ingest first" >&2; exit 1; }
  sqlite3 scripting-news.db 'pragma wal_checkpoint(truncate);' >/dev/null
  scp -q scripting-news.db "$host:$stack/state/scripting-news.db.new"
  ssh "$host" "cd $stack && docker compose stop 2>/dev/null; mv state/scripting-news.db.new state/scripting-news.db && rm -f state/scripting-news.db-wal state/scripting-news.db-shm"
  echo "uploaded index"
fi

ssh "$host" "cd $stack && docker compose up -d"
for i in $(seq 1 30); do
  if ssh "$host" 'curl -sf http://127.0.0.1:8790/health' >/dev/null; then
    ssh "$host" "docker images --format '{{.Repository}}:{{.Tag}}' | grep '^davemcp:' | grep -v ':$tag\$' | xargs -r docker rmi" >/dev/null 2>&1 || true
    echo "davemcp:$tag is up"
    exit 0
  fi
  sleep 2
done
echo "health check failed" >&2
exit 1
