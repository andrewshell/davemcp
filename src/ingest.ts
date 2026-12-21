// Usage: node src/ingest.ts   (after npm run fetch)
// Indexes the Scripting News archive (data/Scripting-News/blog/opml), the saved live outline
// (data/live/blog.opml), DaveNet (in the same repo) and this.how (data/this.how). Idempotent: only changed chunks get embedded.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { loadDaveNet } from './davenet.ts';
import { openDb, setMeta } from './db.ts';
import { loadEmbedder } from './embed.ts';
import { parseBlog } from './parse.ts';
import { sync, type Batch } from './sync.ts';
import { loadThisHow } from './thishow.ts';

const ARCHIVE = 'data/Scripting-News/blog/opml';
const LIVE = 'data/live/blog.opml';
const DAVENET = 'data/Scripting-News/blog/earlyScriptingNews/davenet';
const DAVENET_OPML = 'data/Scripting-News/blog/opmlOtherSources/DaveNet';
const THIS_HOW = 'data/this.how';

function blogFiles(): string[] {
  const files = readdirSync(ARCHIVE)
    .filter((y) => /^\d{4}$/.test(y))
    .sort()
    .flatMap((y) => readdirSync(join(ARCHIVE, y)).filter((f) => /^\d{2}\.opml$/.test(f)).sort().map((f) => join(ARCHIVE, y, f)));
  return existsSync(LIVE) ? [...files, LIVE] : files;
}

// When a month is in both the archive and the live outline, sync keeps the more recently modified copy.
const batches: Batch[] = blogFiles()
  .flatMap((f) => parseBlog(readFileSync(f, 'utf8')))
  .map((m) => ({ scope: { source: 'scripting-news' as const, month: m.month }, modified: m.modified, posts: m.posts }));
batches.push({ scope: { source: 'davenet' }, posts: loadDaveNet(DAVENET, DAVENET_OPML) });
const thisHow = loadThisHow(THIS_HOW);
batches.push({ scope: { source: 'this.how' }, posts: thisHow.posts });

const db = openDb(undefined, { rebuildOnSchemaChange: true });
const result = await sync(db, await loadEmbedder(), batches);
// data/this.how is a full crawl, so the server's daily check only needs to look for pages added since.
setMeta(db, 'thishow:full_at', statSync(THIS_HOW).mtime.toISOString());
setMeta(db, 'thishow:ignored', JSON.stringify(thisHow.ignored));
const counts = db.prepare('select source, count(*) n from posts group by source').all() as { source: string; n: number }[];
console.log(`index: ${counts.map((c) => `${c.source} ${c.n}`).join(', ')}`, result);
db.close();
