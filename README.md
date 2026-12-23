# davemcp

An MCP server that searches Dave Winer's writing, so Claude can bring in what Dave wrote, with permalinks.

Three sources:

- [Scripting News](http://scripting.com), his blog, from [scripting/Scripting-News](https://github.com/scripting/Scripting-News/tree/master/blog):
  - May 2017 on: the monthly OPML archive in `blog/opml`, plus his [live outline](https://drummer.land/dave.winer@gmail.com/scripting/blog.opml) for the current month.
  - August 2016 to May 2017: the 1999.io log in `blog/opmlOtherSources/2016-2017`.
  - April 1997 to June 2010: the converted outlines in `blog/opmlOtherSources/1997-2010`.
  - July 2010 to July 2016 is not in the repo.
- [DaveNet](http://scripting.com/davenet/), the essays he sent by email from 1994 to 2004, from the [HTML pages](https://github.com/scripting/Scripting-News/tree/master/blog/earlyScriptingNews/davenet) in the same repo.
- [this.how](http://this.how/), his site of docs and histories. It isn't in git, so `src/thishow.ts` crawls it from the index outline, fetching raw OPML with `?format=opml`.

## How it works

- `src/parse.ts` reads each month's outline (month, day, post) into posts with a scripting.com permalink derived from the post's `created` time. The permalink format changed several times in 2017-18; the `ERAS` table records the cutovers, and `node src/check-permalinks.ts 2017/07 ...` checks generated links against the live site.
- `src/early.ts` reads the years before May 2017. Up to May 2002 the live pages have no dependable link to a post, so each day is one entry. After that, 98% of posts get their exact scripting.com link and the rest open the right day. Posts that 1999.io's log marks as deleted or doesn't mark as published are left out.
- `src/davenet.ts` reads the DaveNet pages. Their paths match the scripting.com permalinks. One essay ("For Emma") comes from `blog/opmlOtherSources/DaveNet` because its page lost its text; one broken page and exact duplicates are skipped. The essays are finished, so the daily refresh doesn't touch them.
- `src/thishow.ts` crawls this.how and parses each document. Link directories and test outlines are skipped.
- `src/sync.ts` updates the index one scope at a time (a month of the blog, or all of DaveNet or this.how). It splits text into chunks of about 1,500 characters, and stores posts, an FTS5 keyword index, and sqlite-vec embeddings in one SQLite file. Only new or changed chunks are embedded. When two copies of a month disagree, the one with the later `dateModified` wins. `src/ingest.ts` runs it over everything in `data/`.
- The server refreshes the index at startup and every 24 hours (`REFRESH_HOURS`, 0 turns it off), in `src/refresh.ts`:
  - The blog, from the live outline, so new posts are searchable within a day.
  - this.how, which sends no ETag or Last-Modified: it fetches the index outline and only the pages it hasn't seen. Every 30 days (`THISHOW_FULL_DAYS`, 0 turns it off) it crawls everything, to catch edits and removed pages.
- Embeddings come from `Xenova/bge-small-en-v1.5` (384 dimensions), run on the CPU inside Node with transformers.js. No GPU, API key, or sidecar service is needed. Set `EMBED_MODEL` to try another model; ingest re-embeds when the model changes.
- `src/search.ts` runs vector and BM25 search, merges them with reciprocal rank fusion, and returns one hit per post.
- `src/server.ts` is a stateless MCP server on Streamable HTTP at `POST /mcp`, with no sessions and no auth. Tools: `search_dave_winer` (optional `source`: `scripting-news`, `davenet` or `this.how`), `get_post`, `get_day`.

## Run locally

Requires Node 24 or later.

```sh
npm install
npm run fetch          # sparse clone of the blog archive and DaveNet, and a crawl of this.how into data/
npm run ingest         # builds scripting-news.db (a few minutes on an M4 the first time)
npm run search -- "why I write in an outliner"
npm start              # http://localhost:3000/mcp
```

Add it to Claude Code:

```sh
claude mcp add --transport http dave-winer http://localhost:3000/mcp
```

## Docker

The image contains the embedding model. The index lives in a volume, `./state`, which the server keeps current.

```sh
docker build --platform linux/amd64 -t davemcp .
docker run -p 3000:3000 davemcp
```

## Deployment

A public instance runs at `https://davemcp.geekity.com/mcp`. The landing page at https://davemcp.geekity.com/ (`src/home.html`) has step-by-step setup for claude.ai, Claude Desktop and Claude Code. In Claude Code:

```sh
claude mcp add --transport http dave-winer https://davemcp.geekity.com/mcp
```

`scripts/deploy.sh` releases without interrupting searches. The Dockge stack in `/opt/stacks/davemcp` (`deploy/compose.yaml`) has two copies of the server, each with its own index, and normally one runs. The script:

1. Builds the image and loads it on web01 over SSH (`docker save | docker load`, no registry).
2. Gives the idle copy an index: a snapshot of the live one, or with `--db` the local `scripting-news.db`. Use `--db` after a schema change or when a source is added.
3. Starts the idle copy, waits until it is healthy, then removes the old one's container. Its image and index stay for rollback (see the top of the script).

Indexing happens on your machine, never on the server. Caddy (`deploy/Caddyfile`) checks both ports, 8790 and 8792, and proxies `davemcp.geekity.com` to whichever copy is healthy.

## Update

```sh
npm run fetch && npm run ingest
```

Then run `scripts/deploy.sh --db`. New blog posts don't need this; the server picks them up daily.
