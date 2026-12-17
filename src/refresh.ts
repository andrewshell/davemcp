// What the server does on its own each day to keep the index current.
import type { DatabaseSync } from 'node:sqlite';
import { getMeta, setMeta } from './db.ts';
import type { Embedder } from './embed.ts';
import { fetchLive } from './live.ts';
import { sync, type Batch } from './sync.ts';
import { crawl, parseDoc, pathOf } from './thishow.ts';

// Most of this.how never changes, so the full crawl that catches edits and removals is rare. 0 turns it off.
const FULL_CRAWL_DAYS = Number(process.env.THISHOW_FULL_DAYS ?? 30);

// The git archive gains a month only after it ends; the live outline has the current one.
export async function refreshBlog(db: DatabaseSync, embedder: Embedder): Promise<string> {
  const { months } = await fetchLive();
  const indexed = db.prepare("select count(*) n from posts where source = 'scripting-news' and date like ?");
  // An empty month that's already indexed is more likely a bad fetch than Dave deleting everything.
  const batches = months
    .filter((m) => m.posts.length > 0 || (indexed.get(`${m.month}-%`) as { n: number }).n === 0)
    .map((m) => ({ scope: { source: 'scripting-news' as const, month: m.month }, modified: m.modified, posts: m.posts }));
  const r = await sync(db, embedder, batches);
  return `blog: ${months.map((m) => `${m.month}=${m.posts.length}`).join(' ')} ${JSON.stringify(r)}`;
}

// this.how sends no ETag or Last-Modified, so the cheap daily check is the index outline: fetch it and
// any page it leads to that we haven't seen. Every FULL_CRAWL_DAYS a full crawl catches edits and removals.
export async function refreshThisHow(db: DatabaseSync, embedder: Embedder, now = Date.now()): Promise<string> {
  const lastFull = Date.parse(getMeta(db, 'thishow:full_at') ?? '') || 0;
  const full = FULL_CRAWL_DAYS > 0 && now - lastFull >= FULL_CRAWL_DAYS * 24 * 3_600_000;
  const indexed = (db.prepare("select url from posts where source = 'this.how'").all() as { url: string }[]).map((r) => pathOf(r.url));
  const ignored: string[] = JSON.parse(getMeta(db, 'thishow:ignored') ?? '[]');

  const { pages, failed } = await crawl({ skip: full ? new Set() : new Set([...indexed, ...ignored]) });
  if (!pages.some((p) => p.path === 'index.opml')) throw new Error('this.how index outline unavailable');
  const parsed = pages.map((p) => ({ path: p.path, post: parseDoc(p.opml, p.path) }));
  const posts = parsed.flatMap((x) => (x.post ? [x.post] : []));
  const left = [...failed, ...parsed.filter((x) => !x.post).map((x) => x.path)];

  let batches: Batch[];
  if (full) {
    if (posts.length < indexed.length * 0.8) {
      throw new Error(`this.how full crawl found ${posts.length} pages but ${indexed.length} are indexed; not replacing`);
    }
    batches = [{ scope: { source: 'this.how' }, posts }];
  } else {
    batches = posts.map((p) => ({ scope: { source: 'this.how', url: p.url }, posts: [p] }));
  }
  const r = await sync(db, embedder, batches);
  setMeta(db, 'thishow:ignored', JSON.stringify(full ? left : [...new Set([...ignored, ...left])]));
  if (full) setMeta(db, 'thishow:full_at', new Date(now).toISOString());
  return `this.how ${full ? 'full crawl' : 'new pages'}: fetched ${pages.length}, indexed ${posts.length} ${JSON.stringify(r)}`;
}
