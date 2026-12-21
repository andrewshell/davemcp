// Parses Scripting News monthly OPML archives (blog/opml/YYYY/MM.opml).
// Shape: body > month > day > post. A post is either one paragraph, or a
// titled node whose children are its paragraphs (nested for bullets).
import { XMLParser } from 'fast-xml-parser';

export const SOURCES = ['scripting-news', 'davenet', 'this.how'] as const;
export type Source = (typeof SOURCES)[number];
export const SOURCE_LABEL: Record<Source, string> = { 'scripting-news': 'Scripting News', davenet: 'DaveNet', 'this.how': 'this.how' };

export type Post = {
  source: Source;
  url: string; // permalink, also the primary key
  date: string; // YYYY-MM-DD: the day node for posts, the path for DaveNet, dateCreated for this.how documents
  created: string; // ISO timestamp of the post node
  title: string | null;
  body: string; // plain text, paragraphs separated by blank lines
};

export type Node = { [attr: string]: string | Node[] | undefined; outline?: Node[] };

export const xml = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '',
  isArray: (name) => name === 'outline',
});

const ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'",
  aacute: 'á', eacute: 'é', iacute: 'í', oacute: 'ó', ntilde: 'ñ', igrave: 'ì', icirc: 'î', uuml: 'ü', Ouml: 'Ö', copy: '©',
};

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
      return ENTITIES[e] ?? ENTITIES[e.toLowerCase()] ?? m;
    })
    .replace(/[ \t]+/g, ' ')
    .trim();
}

export function str(n: Node, key: string): string | undefined {
  const v = n[key];
  return typeof v === 'string' ? v : undefined;
}

// Outliner CMS settings such as #title "..." or #glossary, not prose. Hashtags followed by text are kept.
const DIRECTIVE = /^#[a-zA-Z]+(\s+(".*"|true|false|\d+))?\s*$/;

export function paragraphs(nodes: Node[], depth: number, out: string[]): void {
  for (const n of nodes) {
    if (str(n, 'isComment') === 'true') continue;
    const raw = str(n, 'text') ?? '';
    if (DIRECTIVE.test(raw)) continue;
    const url = str(n, 'type') === 'link' ? str(n, 'url') : undefined;
    const label = htmlToText(raw);
    const text = url && label && !label.includes('](') ? `[${label}](${url})` : label;
    if (text) out.push(depth > 0 ? `${'  '.repeat(depth - 1)}- ${text}` : text);
    if (n.outline) paragraphs(n.outline, depth + 1, out);
  }
}

function hhmmss(d: Date): string {
  return d.toISOString().slice(11, 19).replaceAll(':', '');
}

// scripting.com's permalink format changed during 2017-18; the live pages kept whichever was current.
// Cutovers measured against the live day pages, May 2017 to Mar 2018, by post creation time.
type AnchorStyle = 'utc24' | 'eastern12' | 'eastern12Month';
const ERAS: { before: string; anchor: AnchorStyle; storyPages: boolean }[] = [
  { before: '2017-07-09T17:00:00Z', anchor: 'eastern12Month', storyPages: false }, // month where the minutes belong
  { before: '2017-11-13T03:50:00Z', anchor: 'eastern12', storyPages: false },
  { before: '2018-02-03T05:00:00Z', anchor: 'utc24', storyPages: true },
  { before: '2018-02-20T05:00:00Z', anchor: 'eastern12', storyPages: true },
  { before: '9999-12-31T00:00:00Z', anchor: 'utc24', storyPages: true },
];

const eastern = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  hour12: true,
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  month: '2-digit',
});

function anchor(d: Date, style: AnchorStyle): string {
  if (style === 'utc24') return hhmmss(d);
  const part = Object.fromEntries(eastern.formatToParts(d).map((p) => [p.type, p.value]));
  return part.hour + (style === 'eastern12' ? part.minute : part.month) + part.second;
}

export function permalink(date: string, created: Date, titled: boolean): string {
  const era = ERAS.find((e) => created.toISOString() < e.before)!;
  const day = date.replaceAll('-', '/');
  if (titled && era.storyPages) return `http://scripting.com/${day}/${hhmmss(created)}.html`;
  return `http://scripting.com/${day}.html#a${anchor(created, era.anchor)}`;
}

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

// A month of the blog: the unit the index is updated by.
export type BlogMonth = { month: string; modified: string; posts: Post[] }; // month: YYYY-MM

// Reads a blog outline: a monthly archive file, or the live blog.opml, which can hold more than one month.
// The year and month come from each month node's text, such as "December 2026".
export function parseBlog(opml: string): BlogMonth[] {
  const doc = xml.parse(opml).opml;
  const modified = new Date(str(doc.head ?? {}, 'dateModified') ?? 0).toISOString();
  const months: BlogMonth[] = [];
  for (const monthNode of (doc.body as Node).outline ?? []) {
    const m = /^\s*([a-z]+)\s+(\d{4})\s*$/i.exec(str(monthNode, 'text') ?? '');
    const monthIndex = m ? MONTHS.indexOf(m[1].toLowerCase()) : -1;
    if (!m || monthIndex < 0) continue;
    const month = `${m[2]}-${String(monthIndex + 1).padStart(2, '0')}`;
    months.push({ month, modified, posts: monthPosts(monthNode, month) });
  }
  return months;
}

function monthPosts(monthNode: Node, month: string): Post[] {
  const byUrl = new Map<string, Post>();
  for (const day of monthNode.outline ?? []) {
    const dayNum = Number(/(\d+)\s*$/.exec(str(day, 'text') ?? '')?.[1]);
    if (!dayNum) continue;
    const date = `${month}-${String(dayNum).padStart(2, '0')}`;
    for (const node of day.outline ?? []) {
      const createdRaw = str(node, 'created');
      const created = createdRaw ? new Date(createdRaw) : null;
      if (!created || Number.isNaN(created.getTime())) continue;
      const head = htmlToText(str(node, 'text') ?? '');
      const kids = node.outline ?? [];
      let title: string | null;
      let url: string;
      const lines: string[] = [];
      if (kids.length > 0) {
        title = head || null;
        url = permalink(date, created, true);
        paragraphs(kids, 0, lines);
        if (lines.length === 0 && title) lines.push(title); // image-only posts: the title is all the text there is
      } else {
        title = null;
        url = permalink(date, created, false);
        if (head) lines.push(head);
      }
      if (lines.length === 0) continue;
      const post: Post = { source: 'scripting-news', url, date, created: created.toISOString(), title, body: lines.join('\n\n') };
      const prior = byUrl.get(url);
      // Two posts created in the same second share a permalink; keep both texts under it.
      if (prior) prior.body += '\n\n' + post.body;
      else byUrl.set(url, post);
    }
  }
  return [...byUrl.values()];
}
