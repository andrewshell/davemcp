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

const BLOCK = /<\/?(?:p|h[1-6]|ul|ol|dl|dt|dd|blockquote|center|pre|table|tr|td)\b[^>]*>|<\/li>/gi;

function resolveHref(href: string, base: string): string {
  return /^[a-z]+:/i.test(href) || !URL.canParse(href, base) ? href : new URL(href, base).href;
}

// Turns a page's HTML into plain paragraphs, with links made absolute.
export function htmlToParagraphs(html: string, url: string): string {
  return html
    .replace(/<rules>.*?<\/rules>/gis, '') // outliner formatting that leaked into the page
    .replace(/<a name="[^"]*"><\/a>/gi, '')
    .replace(/<a href="#\d+"><img [^>]*><\/a>/gi, '') // the permalink arrow beside each heading
    .replace(/<(https?:\/\/[^\s<>]+|[^\s<>@]+@[^\s<>]+)>/gi, '$1') // <http://...> and <name@host> are text, not tags
    .replace(/(<a\s[^>]*?href\s*=\s*")([^"]+)"/gi, (_, before: string, href: string) => `${before}${resolveHref(href, url)}"`)
    .replace(/\s+/g, ' ')
    .replace(/<li\b[^>]*>/gi, '<p>- ')
    .split(BLOCK)
    .map(htmlToText)
    .filter(Boolean)
    .join('\n\n');
}

// The older files say ISO-8859-1 but hold Windows-1252 text, while others are UTF-8 whatever they say.
export function decodeText(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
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
  return outlineMonths(opml, dayPosts);
}

export function outlineMonths(opml: string, readDay: (date: string, nodes: Node[]) => Post[]): BlogMonth[] {
  const doc = xml.parse(opml).opml;
  const modified = new Date(str(doc.head ?? {}, 'dateModified') ?? 0).toISOString();
  const months: BlogMonth[] = [];
  for (const monthNode of (doc.body as Node).outline ?? []) {
    const m = /^\s*([a-z]+)\s+(\d{4})\s*$/i.exec(str(monthNode, 'text') ?? '');
    const monthIndex = m ? MONTHS.indexOf(m[1].toLowerCase()) : -1;
    if (!m || monthIndex < 0) continue;
    const month = `${m[2]}-${String(monthIndex + 1).padStart(2, '0')}`;
    months.push({ month, modified, posts: mergeByUrl(days(monthNode, month).flatMap((d) => readDay(d.date, d.nodes))) });
  }
  return months;
}

function days(monthNode: Node, month: string): { date: string; nodes: Node[] }[] {
  return (monthNode.outline ?? []).flatMap((day) => {
    const dayNum = Number(/(\d+)\s*$/.exec(str(day, 'text') ?? '')?.[1]);
    return dayNum ? [{ date: `${month}-${String(dayNum).padStart(2, '0')}`, nodes: day.outline ?? [] }] : [];
  });
}

// Two posts can share a permalink, such as those created in the same second; keep both texts under it.
export function mergeByUrl(posts: Post[]): Post[] {
  const byUrl = new Map<string, Post>();
  for (const post of posts) {
    const prior = byUrl.get(post.url);
    if (prior) prior.body += '\n\n' + post.body;
    else byUrl.set(post.url, post);
  }
  return [...byUrl.values()];
}

function dayPosts(date: string, nodes: Node[]): Post[] {
  const posts: Post[] = [];
  for (const node of nodes) {
    const createdRaw = str(node, 'created');
    const created = createdRaw ? new Date(createdRaw) : null;
    if (!created || Number.isNaN(created.getTime())) continue;
    const head = htmlToText(str(node, 'text') ?? '');
    const kids = node.outline ?? [];
    const titled = kids.length > 0;
    const title = titled ? head || null : null;
    const lines: string[] = [];
    if (titled) paragraphs(kids, 0, lines);
    if (lines.length === 0 && head) lines.push(head); // image-only posts: the title is all the text there is
    if (lines.length === 0) continue;
    const url = permalink(date, created, titled);
    posts.push({ source: 'scripting-news', url, date, created: created.toISOString(), title, body: lines.join('\n\n') });
  }
  return posts;
}
