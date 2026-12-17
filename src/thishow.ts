// Dave Winer's this.how: a site of OPML documents (docs, histories, how-tos).
// It isn't in git, so we crawl it from the index outline, following this.how links only.
// `?format=opml` returns the raw outline instead of the rendered page.
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { htmlToText, paragraphs, str, xml, type Node, type Post } from './parse.ts';

const ORIGIN = 'http://this.how';
const INDEX = 'index.opml';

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

export type Page = { path: string; opml: string };

// Breadth-first from the index outline. Paths in `skip` aren't fetched or followed; the index always is,
// so a crawl that skips everything already indexed still discovers pages linked from it.
export async function crawl({ skip = new Set<string>() } = {}): Promise<{ pages: Page[]; failed: string[] }> {
  const queue = [INDEX];
  const seen = new Set<string>();
  const pages: Page[] = [];
  const failed: string[] = [];
  while (queue.length) {
    const path = queue.shift()!;
    if (seen.has(path)) continue;
    seen.add(path);
    if (path !== INDEX && skip.has(path)) continue;
    const res = await fetch(`${ORIGIN}/${encodeURI(path)}?format=opml`, {
      headers: { 'user-agent': 'davemcp-indexer' },
      signal: AbortSignal.timeout(30_000),
    });
    const opml = res.ok ? await res.text() : '';
    const doc = opml.includes('<opml') ? xml.parse(opml)?.opml : undefined;
    if (!doc?.body) {
      failed.push(path);
      continue;
    }
    pages.push({ path, opml });
    for (const n of outlineNodes(doc.body.outline)) {
      const hrefs = [str(n, 'url'), ...[...(str(n, 'text') ?? '').matchAll(/href="([^"]+)"/g)].map((m) => m[1])];
      for (const href of hrefs) {
        const next = href && outlinePath(href, path);
        if (next && !seen.has(next)) queue.push(next);
      }
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  return { pages, failed };
}

// The outline path behind an indexed this.how URL; the inverse of the url in parseDoc.
export function pathOf(url: string): string {
  const path = url.slice(ORIGIN.length + 1);
  return path === '' || path.endsWith('/') ? `${path}index.opml` : path;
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

// Every saved page, parsed: posts to index, and the paths deliberately left out.
export function loadThisHow(root: string): { posts: Post[]; ignored: string[] } {
  const posts: Post[] = [];
  const ignored: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir).sort()) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (name.endsWith('.opml')) {
        const path = relative(root, full);
        const post = parseDoc(readFileSync(full, 'utf8'), path);
        if (post) posts.push(post);
        else ignored.push(path);
      }
    }
  };
  walk(root);
  return { posts, ignored };
}

if (import.meta.main) {
  const out = process.argv[2] ?? 'data/this.how';
  const { pages, failed } = await crawl();
  if (pages.length === 0) throw new Error('this.how: nothing fetched; kept the saved copy');
  rmSync(out, { recursive: true, force: true }); // pages removed from the site drop out of the index
  for (const { path, opml } of pages) {
    mkdirSync(dirname(join(out, path)), { recursive: true });
    writeFileSync(join(out, path), opml);
  }
  console.log(`this.how: saved ${pages.length} outlines to ${out}`);
  if (failed.length) console.log(`not outlines or missing: ${failed.join(', ')}`);
}
