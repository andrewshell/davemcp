// Scripting News before the monthly archive in blog/opml starts, from blog/opmlOtherSources:
// - 1997-2010: monthly outlines (month > day > post), converted from Dave's older blogging tools.
// - 2016-2017: the log of 1999.io, the tool he blogged with from August 2016 to May 2017.
import { htmlToParagraphs, htmlToText, mergeByUrl, outlineMonths, paragraphs, str, type BlogMonth, type Node, type Post } from './parse.ts';

const SITE = 'http://scripting.com';

// Before this, the live day pages have no dependable link to a post, so a day is indexed as one entry.
const POST_LINKS_FROM = '2002-06-01';
// From here on each story has its own page, named by its title cut to 26 characters.
const STORY_PAGES_FROM = '2007-03-25';
const STORY_NAME_MAX = 26;

// Untitled posts are anchored by local time, such as #When:5:59:03PM, in the time zone the server was set to.
// Measured against every live day page from June 2002 to June 2010: 98% of posts have exactly the
// anchor computed here. For the rest the link still opens the right day.
const ZONES: { before: string; zone: string }[] = [
  { before: '2003-11-10', zone: 'America/Los_Angeles' },
  { before: '2003-11-11', zone: 'America/Chicago' },
  { before: '2004-09-22', zone: 'America/New_York' },
  { before: '2005-01-11', zone: 'America/Los_Angeles' },
  { before: '2006-08-11', zone: 'America/New_York' },
  { before: '9999-12-31', zone: 'America/Los_Angeles' },
];

const clocks = new Map(
  [...new Set(ZONES.map((z) => z.zone))].map((timeZone) => [
    timeZone,
    new Intl.DateTimeFormat('en-US', { timeZone, hour12: true, hour: 'numeric', minute: '2-digit', second: '2-digit' }),
  ]),
);

function whenAnchor(date: string, created: Date): string {
  const { zone } = ZONES.find((z) => date < z.before)!;
  return `When:${clocks.get(zone)!.format(created).replace(/\s/g, '')}`;
}

// "Alan Greenspan, Dale Bumpers" becomes alanGreenspanDaleBumpers.
function camelName(title: string): string {
  const words = title.replace(/<[^>]*>|&\w+;|[^A-Za-z0-9\s]/g, '').toLowerCase().split(/\s+/).filter(Boolean);
  return words.map((w, i) => (i ? w[0].toUpperCase() + w.slice(1) : w)).join('');
}

export function earlyPermalink(date: string, created: Date, title: string | null): string {
  const day = date.replaceAll('-', '/');
  const name = title && camelName(title);
  if (name && date >= STORY_PAGES_FROM) return `${SITE}/stories/${day}/${name.slice(0, STORY_NAME_MAX)}.html`;
  return `${SITE}/${day}.html#${name || whenAnchor(date, created)}`;
}

// Outliner formatting settings that sit among the posts, in various states of being split across nodes.
const isRules = (n: Node) => /^\s*<\/?rules?>/i.test(str(n, 'text') ?? '');

const flatten = (nodes: Node[]): Node[] => nodes.flatMap((n) => [{ ...n, outline: undefined }, ...flatten(n.outline ?? [])]);

function earlyDay(date: string, nodes: Node[]): Post[] {
  const items = nodes.filter((n) => !isRules(n));
  const createdOf = (n: Node) => new Date(str(n, 'created') ?? `${date}T12:00:00Z`);
  if (date < POST_LINKS_FROM) {
    const lines: string[] = [];
    // Nesting in these years is mostly HTML source split across lines, not lists.
    paragraphs(flatten(items), 0, lines);
    if (lines.length === 0) return [];
    const url = `${SITE}/${date.replaceAll('-', '/')}.html`;
    return [{ source: 'scripting-news', url, date, created: createdOf(items[0]).toISOString(), title: null, body: lines.join('\n\n') }];
  }
  return items.flatMap((n) => {
    const head = htmlToText(str(n, 'text') ?? '');
    const title = n.outline ? head || null : null;
    const lines: string[] = [];
    if (n.outline) paragraphs(n.outline, 0, lines);
    if (lines.length === 0 && head) lines.push(head);
    if (lines.length === 0) return [];
    const created = createdOf(n);
    const url = earlyPermalink(date, created, title && str(n, 'text')!);
    return [{ source: 'scripting-news' as const, url, date, created: created.toISOString(), title, body: lines.join('\n\n') }];
  });
}

export function parseEarly(opml: string): BlogMonth[] {
  return outlineMonths(opml, earlyDay);
}

type ChatItem = {
  text: string; // HTML
  when: string;
  payload: { title?: string; urlRendering: string; flPublished?: boolean; flDeleted?: boolean };
};

// 1999.io published each post at the same path on scripting.com that it had on Dave's own server.
export function parseChatLog(json: string): BlogMonth[] {
  const months = new Map<string, BlogMonth>();
  for (const { text, when, payload } of (JSON.parse(json) as { chatLog: ChatItem[] }).chatLog) {
    if (!payload.flPublished || payload.flDeleted) continue;
    const path = /\/(\d{4}\/\d{2}\/\d{2})\/[^/]+\.html$/.exec(payload.urlRendering);
    if (!path) throw new Error(`1999.io: unexpected address ${payload.urlRendering}`);
    const url = `${SITE}${path[0]}`;
    const date = path[1].replaceAll('/', '-');
    const month = date.slice(0, 7);
    const title = htmlToText(payload.title ?? '') || null;
    const body = htmlToParagraphs(text, url) || title;
    if (!body) continue;
    const m = months.get(month) ?? { month, modified: '', posts: [] };
    months.set(month, m);
    const created = new Date(when).toISOString();
    m.posts.push({ source: 'scripting-news', url, date, created, title, body });
    if (created > m.modified) m.modified = created;
  }
  return [...months.values()].map((m) => ({ ...m, posts: mergeByUrl(m.posts) }));
}
