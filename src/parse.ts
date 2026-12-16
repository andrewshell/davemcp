// Parses Scripting News monthly OPML archives (blog/opml/YYYY/MM.opml).
// Shape: body > month > day > post. A post is either one paragraph, or a
// titled node whose children are its paragraphs (nested for bullets).
import { XMLParser } from 'fast-xml-parser';

export type Post = {
  url: string; // scripting.com permalink, also the primary key
  date: string; // YYYY-MM-DD, from the day node
  created: string; // ISO timestamp of the post node
  title: string | null;
  body: string; // plain text, paragraphs separated by blank lines
};

type Node = { [attr: string]: string | Node[] | undefined; outline?: Node[] };

const xml = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '',
  isArray: (name) => name === 'outline',
});

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };

// Links become Markdown so short link posts keep their target.
export function htmlToText(html: string): string {
  return html
    .replace(/<a\s[^>]*?href\s*=\s*["']([^"']+)["'][^>]*>(.*?)<\/a>/gis, (_, href: string, label: string) => `[${label}](${href})`)
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&(#x?[0-9a-f]+|\w+);/gi, (m, e: string) => {
      if (e[0] === '#') {
        const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return Number.isFinite(code) ? String.fromCodePoint(code) : m;
      }
      return ENTITIES[e.toLowerCase()] ?? m;
    })
    .replace(/[ \t]+/g, ' ')
    .trim();
}

function str(n: Node, key: string): string | undefined {
  const v = n[key];
  return typeof v === 'string' ? v : undefined;
}

function paragraphs(nodes: Node[], depth: number, out: string[]): void {
  for (const n of nodes) {
    if (str(n, 'isComment') === 'true') continue;
    const text = htmlToText(str(n, 'text') ?? '');
    if (text) out.push(depth > 0 ? `${'  '.repeat(depth - 1)}- ${text}` : text);
    if (n.outline) paragraphs(n.outline, depth + 1, out);
  }
}

function hhmmss(d: Date): string {
  return d.toISOString().slice(11, 19).replaceAll(':', '');
}

export function parseMonth(opml: string, year: number, month: number): Post[] {
  const body: Node = xml.parse(opml).opml.body;
  const mm = String(month).padStart(2, '0');
  const posts: Post[] = [];
  for (const monthNode of body.outline ?? []) {
    for (const day of monthNode.outline ?? []) {
      const dayNum = Number(/(\d+)\s*$/.exec(str(day, 'text') ?? '')?.[1]);
      if (!dayNum) continue;
      const dd = String(dayNum).padStart(2, '0');
      const date = `${year}-${mm}-${dd}`;
      for (const node of day.outline ?? []) {
        const createdRaw = str(node, 'created');
        const created = createdRaw ? new Date(createdRaw) : null;
        if (!created || Number.isNaN(created.getTime())) continue;
        const stamp = hhmmss(created);
        const head = htmlToText(str(node, 'text') ?? '');
        const kids = node.outline ?? [];
        let title: string | null;
        let url: string;
        const lines: string[] = [];
        if (kids.length > 0) {
          title = head || null;
          url = `http://scripting.com/${year}/${mm}/${dd}/${stamp}.html`;
          paragraphs(kids, 0, lines);
        } else {
          title = null;
          url = `http://scripting.com/${year}/${mm}/${dd}.html#a${stamp}`;
          if (head) lines.push(head);
        }
        if (lines.length === 0) continue;
        posts.push({ url, date, created: created.toISOString(), title, body: lines.join('\n\n') });
      }
    }
  }
  return posts;
}
