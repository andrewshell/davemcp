// DaveNet, the essays Dave Winer sent by email from 1994 to 2004. The archive has one HTML page per
// essay at YYYY/MM/DD/name.html, the same path scripting.com serves it from. It's finished, so only
// ingest reads it; the server's daily refresh leaves it alone.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { htmlToText, paragraphs, str, xml, type Node, type Post } from './parse.ts';

const ORIGIN = 'http://scripting.com/davenet';

// A misdated copy of 1998/01/05/macWeekAndFrontier.html that lost most of its text.
const SKIP = new Set(['1999/01/05/macWeekAndFrontier.html']);
// The HTML kept only the section headings; the yearly OPML has the whole essay. Value: its title there.
const FROM_OPML = new Map([['1996/02/20/foremma.html', 'For Emma']]);

const PAGE = /<h2>(.*?)<\/h2>\s*<p><i>[^<]* by Dave Winer\.<\/i><\/p>(.*?)<\/td>\s*<\/tr>\s*<\/table>\s*<br><hr>/s;
const BLOCK = /<\/?(?:p|h4|ul|ol|dl|dt|dd|blockquote|center|pre|table|tr|td)\b[^>]*>|<\/li>/gi;

function resolveHref(href: string, base: string): string {
  return /^[a-z]+:/i.test(href) || !URL.canParse(href, base) ? href : new URL(href, base).href;
}

function bodyText(html: string, url: string): string {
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

function opmlBody(opml: string, title: string): string {
  const essays: Node[] = xml.parse(opml).opml.body.outline;
  const essay = essays.find((n) => str(n, 'text') === title);
  if (!essay) throw new Error(`DaveNet: no "${title}" in the OPML`);
  // Section headings, marked ***, hold their paragraphs as children.
  const flat = (essay.outline ?? []).flatMap((n) => [{ text: str(n, 'text')?.replace(/^\*{3}/, '') }, ...(n.outline ?? [])]);
  const lines: string[] = [];
  paragraphs(flat, 0, lines);
  return lines.join('\n\n');
}

export function loadDaveNet(htmlRoot: string, opmlRoot: string): Post[] {
  const paths = (readdirSync(htmlRoot, { recursive: true }) as string[])
    .filter((p) => /^\d{4}\/\d{2}\/\d{2}\/[^/]+\.html$/.test(p) && !SKIP.has(p))
    .sort();
  const byBody = new Map<string, Post>(); // a few essays were published twice, word for word; keep the first
  for (const path of paths) {
    const page = PAGE.exec(readFileSync(join(htmlRoot, path), 'utf8'));
    if (!page) throw new Error(`DaveNet: unexpected page layout in ${path}`);
    const url = `${ORIGIN}/${path}`;
    const opmlTitle = FROM_OPML.get(path);
    const body = opmlTitle ? opmlBody(readFileSync(join(opmlRoot, `${path.slice(0, 4)}.opml`), 'utf8'), opmlTitle) : bodyText(page[2], url);
    const date = path.slice(0, 10).replaceAll('/', '-');
    if (body && !byBody.has(body)) {
      byBody.set(body, { source: 'davenet', url, date, created: `${date}T00:00:00.000Z`, title: htmlToText(page[1]), body });
    }
  }
  return [...byBody.values()];
}
