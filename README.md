# davemcp

An MCP server that searches Dave Winer's blog, [Scripting News](http://scripting.com), so Claude can bring in what Dave wrote, with permalinks.

The source is the monthly OPML archive Dave keeps in [scripting/Scripting-News](https://github.com/scripting/Scripting-News/tree/master/blog/opml), May 2017 to the last full month. Earlier years are not in that archive.

## How it works

- `src/parse.ts` reads each month's outline (month, day, post) into posts with a scripting.com permalink derived from the post's `created` time.
- `src/ingest.ts` splits long posts into chunks of about 1,500 characters, and stores posts, an FTS5 keyword index, and sqlite-vec embeddings in one SQLite file. A rerun only embeds new or changed chunks.
- Embeddings come from `Xenova/bge-small-en-v1.5` (384 dimensions), run on the CPU inside Node with transformers.js. No GPU, API key, or sidecar service is needed. Set `EMBED_MODEL` to try another model; ingest re-embeds when the model changes.
- `src/search.ts` runs vector and BM25 search, merges them with reciprocal rank fusion, and returns one hit per post.
- `src/server.ts` is a stateless MCP server on Streamable HTTP at `POST /mcp`, with no sessions and no auth. Tools: `search_scripting_news`, `get_post`, `get_day`.

## Run locally

Requires Node 24 or later.

```sh
npm install
npm run fetch          # sparse clone of the OPML archive into data/
npm run ingest         # builds scripting-news.db (about 9 minutes on an M4 the first time)
npm run search -- "why I write in an outliner"
npm start              # http://localhost:3000/mcp
```

Add it to Claude Code:

```sh
claude mcp add --transport http scripting-news http://localhost:3000/mcp
```

## Docker

The image contains the database and model built on the host, so the container only embeds queries.

```sh
docker build --platform linux/amd64 -t davemcp .
docker run -p 3000:3000 davemcp
```

## Deployment

A public instance runs at `https://davemcp.geekity.com/mcp`. The landing page at https://davemcp.geekity.com/ (`src/home.html`) has step-by-step setup for claude.ai, Claude Desktop and Claude Code. In Claude Code:

```sh
claude mcp add --transport http scripting-news https://davemcp.geekity.com/mcp
```

`scripts/deploy.sh` builds the image, loads it on web01 over SSH (`docker save | docker load`, no registry), and restarts the Dockge stack in `/opt/stacks/davemcp` from `deploy/compose.yaml`. Caddy proxies `davemcp.geekity.com` to `127.0.0.1:8790`.

## Update

```sh
npm run fetch && npm run ingest
```

Then run `scripts/deploy.sh`.
