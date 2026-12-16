// Dave Winer's this.how: a site of OPML documents (docs, histories, how-tos).
// It isn't in git, so we crawl it from the index outline, following this.how links only.
// `?format=opml` returns the raw outline instead of the rendered page.
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { htmlToText, paragraphs, str, xml, type Node, type Post } from './parse.ts';

const ORIGIN = 'http://this.how';

// Not prose: link directories and outliner test fixtures.
const SKIP = new Set(['radioWeblogsPages/index.opml', 'testing/atts.opml', 'states/states.opml', 'ai/outliner/states.opml']);
const MAX_LINK_SHARE = 0.6;

// Resolves a link against the page it appears on; returns the site path of an outline, or null.
function outlinePath(href: string, base: string): string | null {
  let u: URL;
  try {
    u = new URL(href, `${ORIGIN}/${base}`);
  } catch {
    return null;
  }
  if (u.hostname !== 'this.how' && u.hostname !== 'www.this.how') return null;
  let path = decodeURIComponent(u.pathname).replace(/^\/+/, '');
  if (path === '' || path.endsWith('/')) path += 'index.opml';
  else if (!path.split('/').pop()!.includes('.')) path += '/index.opml';
  return path.endsWith('.opml') ? path : null;
}

function* outlineNodes(nodes: Node[] | undefined): Generator<Node> {
  for (const n of nodes ?? []) {
    yield n;
    yield* outlineNodes(n.outline);
  }
}

export async function crawl(outDir: string): Promise<{ saved: number; failed: string[] }> {
  const queue = ['index.opml'];
  const seen = new Set<string>();
  const failed: string[] = [];
  rmSync(outDir, { recursive: true, force: true }); // pages removed from the site drop out of the index
  while (queue.length) {
    const path = queue.shift()!;
    if (seen.has(path)) continue;
    seen.add(path);
    const res = await fetch(`${ORIGIN}/${encodeURI(path)}?format=opml`, { headers: { 'user-agent': 'davemcp-indexer' } });
    const body = res.ok ? await res.text() : '';
    const doc = body.includes('<opml') ? xml.parse(body)?.opml : undefined;
    if (!doc?.body) {
      failed.push(`${path} (${res.status})`);
      continue;
    }
    const file = join(outDir, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, body);
    for (const n of outlineNodes(doc.body.outline)) {
      const hrefs = [str(n, 'url'), ...[...(str(n, 'text') ?? '').matchAll(/href="([^"]+)"/g)].map((m) => m[1])];
      for (const href of hrefs) {
        const next = href && outlinePath(href, path);
        if (next && !seen.has(next)) queue.push(next);
      }
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  return { saved: seen.size - failed.length, failed };
}

function isoDay(raw: string | undefined): { date: string; created: string } | null {
  const d = raw ? new Date(raw) : null;
  if (!d || Number.isNaN(d.getTime())) return null;
  return { date: d.toISOString().slice(0, 10), created: d.toISOString() };
}

export function parseDoc(opml: string, path: string): Post | null {
  if (SKIP.has(path)) return null;
  const doc = xml.parse(opml).opml;
  const head: Node = doc.head ?? {};
  const nodes = [...outlineNodes(doc.body?.outline)];
  if (nodes.length === 0) return null;
  const links = nodes.filter((n) => str(n, 'type') === 'link').length;
  if (links / nodes.length > MAX_LINK_SHARE) return null;
  const when = isoDay(str(head, 'dateCreated')) ?? isoDay(str(head, 'dateModified'));
  if (!when) return null;
  const lines: string[] = [];
  const description = htmlToText(str(head, 'description') ?? '');
  if (description) lines.push(description);
  paragraphs(doc.body.outline, 0, lines);
  if (lines.length === 0) return null;
  const title = htmlToText(str(head, 'longTitle') || str(head, 'title') || '') || path;
  const url = `${ORIGIN}/${path.replace(/(^|\/)index\.opml$/, '$1')}`;
  return { source: 'this.how', url, ...when, title, body: lines.join('\n\n') };
}

export function loadThisHow(root: string): Post[] {
  const posts: Post[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir).sort()) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (name.endsWith('.opml')) {
        const post = parseDoc(readFileSync(full, 'utf8'), relative(root, full));
        if (post) posts.push(post);
      }
    }
  };
  walk(root);
  return posts;
}

if (import.meta.main) {
  const out = process.argv[2] ?? 'data/this.how';
  const { saved, failed } = await crawl(out);
  console.log(`this.how: saved ${saved} outlines to ${out}`);
  if (failed.length) console.log(`not outlines or missing: ${failed.join(', ')}`);
}
