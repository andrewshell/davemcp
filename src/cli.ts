// Usage: node src/cli.ts "query" [after] [before]  — prints what the MCP search tool would return.
import { openDb } from './db.ts';
import { loadEmbedder } from './embed.ts';
import { search } from './search.ts';

const [query, after, before] = process.argv.slice(2);
const hits = await search(openDb(), await loadEmbedder(), { query, limit: 6, after, before });
for (const h of hits) console.log(`${h.date} ${h.title ?? ''}\n  ${h.url}\n  ${h.text.slice(0, 220).replaceAll('\n', ' ')}\n`);
