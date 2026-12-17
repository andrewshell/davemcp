// Dave's live blog outline. The git archive only gains a month after it ends, so this is how the
// index stays current. Usage: node src/live.ts [out file]  (default data/live/blog.opml)
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { parseBlog, type BlogMonth } from './parse.ts';

export const LIVE_URL = process.env.LIVE_OPML_URL ?? 'https://drummer.land/dave.winer@gmail.com/scripting/blog.opml';

export async function fetchLive(): Promise<{ opml: string; months: BlogMonth[] }> {
  const res = await fetch(LIVE_URL, { headers: { 'user-agent': 'davemcp-indexer' }, signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`live outline: HTTP ${res.status}`);
  const opml = await res.text();
  const months = opml.includes('<opml') ? parseBlog(opml) : [];
  if (months.length === 0) throw new Error('live outline: no months found');
  return { opml, months };
}

if (import.meta.main) {
  const out = process.argv[2] ?? 'data/live/blog.opml';
  const { opml, months } = await fetchLive();
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, opml);
  console.log(`live outline: ${months.map((m) => `${m.month} (${m.posts.length} posts)`).join(', ')} saved to ${out}`);
}
