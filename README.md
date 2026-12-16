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

To use it from claude.ai or Claude Desktop, deploy the container behind HTTPS and add the `https://…/mcp` URL as a custom connector with no authentication.

## Update

```sh
npm run fetch && npm run ingest
```

Then rebuild the image.
