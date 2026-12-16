// Usage: node src/check-permalinks.ts 2017/05 2017/06 ...
// Fetches each day page and story page and reports permalinks that don't resolve on scripting.com.
import { readFileSync } from 'node:fs';
import { parseMonth } from './parse.ts';

const root = 'data/Scripting-News/blog/opml';
const anchorsByPage = new Map<string, Set<string>>();

async function resolves(url: string): Promise<boolean> {
  const [page, anchor] = url.split('#');
  if (!anchor) return (await fetch(page, { method: 'HEAD' })).ok;
  if (!anchorsByPage.has(page)) {
    const html = await (await fetch(page)).text();
    anchorsByPage.set(page, new Set([...html.matchAll(/name="(a\d{6})"/g)].map((m) => m[1])));
  }
  return anchorsByPage.get(page)!.has(anchor);
}

for (const month of process.argv.slice(2)) {
  const [y, m] = month.split('/').map(Number);
  const posts = parseMonth(readFileSync(`${root}/${month}.opml`, 'utf8'), y, m);
  const broken = [];
  for (const p of posts) if (!(await resolves(p.url))) broken.push(p.url);
  console.log(`${month}: ${posts.length - broken.length}/${posts.length} resolve`);
  for (const u of broken) console.log(`  ${u}`);
}
