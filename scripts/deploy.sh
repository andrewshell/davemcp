#!/bin/sh
# Release to web01 without interrupting searches: build the image, ship it over SSH, start the idle copy
# of the server on it, and remove the old copy's container once the new one is healthy (Dockge shows a stack
# with any stopped container as exited). See deploy/compose.yaml.
# Usage: scripts/deploy.sh [--db] [tag]
#   --db  also ship the local scripting-news.db as the new copy's index (needed after a schema change or
#         when a source is added). Otherwise it starts from a snapshot of the running copy's index.
# Roll back: on web01, in the stack folder, `docker compose up -d --no-deps` the idle service, wait until it is
# healthy, then `docker compose rm -sf` the other. The idle service's image and index are kept for this.
set -eu
host=wompland01web
stack=/opt/stacks/davemcp
db=false
if [ "${1:-}" = "--db" ]; then db=true; shift; fi
tag=${1:-$(date -u +%Y%m%d-%H%M)}
remote() { ssh "$host" "cd $stack && $1"; }

# Which copy is live, and what it runs.
live=$(remote 'docker compose ps --services --status running')
case "$live" in
  davemcp) next=davemcp-b port=8792 state=state-b old_state=state ;;
  davemcp-b) next=davemcp port=8790 state=state old_state=state-b ;;
  *) echo "expected exactly one running copy, found: ${live:-none}" >&2; exit 1 ;;
esac
live_tag=$(remote "docker inspect --format '{{.Config.Image}}' \$(docker compose ps -q $live)")
live_tag=${live_tag#davemcp:}
if ! ssh "$host" "grep -q 'reverse_proxy.*127.0.0.1:8790.*127.0.0.1:8792' /etc/caddy/Caddyfile"; then
  echo "Caddy on $host only proxies one copy; install deploy/Caddyfile first" >&2; exit 1
fi
if [ "$db" = true ] && [ ! -f scripting-news.db ]; then echo "run npm run ingest first" >&2; exit 1; fi

docker build --platform linux/amd64 -t "davemcp:$tag" .
docker save "davemcp:$tag" | gzip | ssh "$host" 'gunzip | docker load'
docker rmi "davemcp:$tag" >/dev/null

# The idle copy's old container goes first, so nothing holds the index being replaced.
if [ "$next" = davemcp ]; then a=$tag b=$live_tag; else a=$live_tag b=$tag; fi
remote "docker compose rm -sf $next >/dev/null 2>&1 || true; mkdir -p $state && rm -f $state/scripting-news.db*"
sed -e "s|davemcp:unset-davemcp|davemcp:$a|" -e "s|davemcp:unset-b|davemcp:$b|" deploy/compose.yaml | ssh "$host" "cat > $stack/compose.yaml"

if [ "$db" = true ]; then
  tmp=$(mktemp -d)
  sqlite3 scripting-news.db "vacuum into '$tmp/scripting-news.db'"
  gzip -1 <"$tmp/scripting-news.db" | ssh "$host" "gunzip > $stack/$state/scripting-news.db"
  rm -r "$tmp"
  echo "uploaded index"
else
  # A consistent copy, taken while the live server keeps using it.
  remote "docker compose exec -T $live node -e \"new (require('node:sqlite').DatabaseSync)('/app/state/scripting-news.db').exec(\\\"vacuum into '/app/state/snapshot.db'\\\")\" && mv $old_state/snapshot.db $state/scripting-news.db"
  echo "copied the live index"
fi

remote "docker compose up -d --no-deps $next"
for i in $(seq 1 60); do
  if ssh "$host" "curl -sf http://127.0.0.1:$port/health" >/dev/null; then
    sleep 5 # let Caddy's health check see it too
    remote "docker compose rm -sf $live"
    # Keep this release and the previous one; remove older images.
    ssh "$host" "docker images --format '{{.Repository}}:{{.Tag}}' | grep '^davemcp:' | grep -vxF -e 'davemcp:$tag' -e 'davemcp:$live_tag' | xargs -r docker rmi" >/dev/null 2>&1 || true
    echo "davemcp:$tag is live in $next; $live ($live_tag) is idle, its image and index kept for rollback"
    exit 0
  fi
  sleep 2
done
remote "docker compose logs --tail 30 $next; docker compose rm -sf $next" >&2
echo "$next never became healthy; $live is still serving" >&2
exit 1
