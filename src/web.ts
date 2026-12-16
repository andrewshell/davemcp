// The homepage search box: the same search the MCP tool runs, rendered as HTML.
import type { Hit } from './search.ts';
import { SOURCES, type Source } from './parse.ts';

const LABEL: Record<Source, string> = { 'scripting-news': 'Scripting News', 'this.how': 'this.how' };
const EXCERPT = 600;

const plain = (s: string) => s.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1');
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, s.lastIndexOf(' ', n)) + ' …' : s);

// Untitled posts are headed by their opening words.
function heading(h: Hit): string {
  return h.title ?? clip(plain(h.text.split('\n')[0]), 90);
}

// Chunks of long posts start with the title, which the heading already shows.
function excerpt(h: Hit): string {
  return h.title && h.text.startsWith(`${h.title}\n\n`) ? h.text.slice(h.title.length + 2) : h.text;
}

const escape = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

// Text is stored with Markdown links; show them as links, everything else as escaped text.
function renderText(text: string): string {
  return clip(text, EXCERPT)
    .split('\n\n')
    .map((para) => {
      const html = escape(para).replace(/\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)/g, (_, label, href) =>
        label ? `<a href="${href}">${label}</a>` : `<a href="${href}">${href}</a>`,
      );
      return `<p>${html}</p>`;
    })
    .join('\n');
}

export function parseQuery(params: URLSearchParams): { q: string; source?: Source } {
  const source = params.get('source');
  return {
    q: (params.get('q') ?? '').trim().slice(0, 300),
    source: (SOURCES as readonly string[]).includes(source ?? '') ? (source as Source) : undefined,
  };
}

export function searchForm(q: string, source?: Source): string {
  const option = (value: string, label: string) =>
    `<option value="${value}"${(source ?? '') === value ? ' selected' : ''}>${label}</option>`;
  return `<form class="search" action="/" method="get" role="search">
  <label for="q" class="visually-hidden">Search Dave's writing</label>
  <input id="q" name="q" type="search" value="${escape(q)}" placeholder="Try: why outliners?" required>
  <select name="source" aria-label="Source">
    ${option('', 'Everything')}${SOURCES.map((s) => option(s, LABEL[s])).join('')}
  </select>
  <button type="submit">Search</button>
</form>`;
}

export function renderResults(q: string, hits: Hit[]): string {
  if (!q) return '';
  if (hits.length === 0) return `<section class="results"><p>No matches for “${escape(q)}”.</p></section>`;
  const items = hits
    .map(
      (h) => `<article>
  <h3><a href="${escape(h.url)}">${escape(heading(h))}</a></h3>
  <p class="meta">${LABEL[h.source]} · ${h.date}</p>
  ${renderText(excerpt(h))}
</article>`,
    )
    .join('\n');
  return `<section class="results" aria-label="Search results">
<p class="meta">${hits.length} results for “${escape(q)}”</p>
${items}
</section>`;
}
