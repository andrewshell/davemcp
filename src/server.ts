// Stateless MCP server over Streamable HTTP. No sessions and no auth: each POST /mcp
// gets a fresh McpServer + transport, sharing one read-only database and embedder.
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import { getMeta, openDb } from './db.ts';
import { loadEmbedder } from './embed.ts';
import { SOURCES, SOURCE_LABEL } from './parse.ts';
import { getDay, getPost, search, type Hit } from './search.ts';
import { parseQuery, renderResults, searchForm } from './web.ts';
import { refreshBlog, refreshThisHow } from './refresh.ts';

const PORT = Number(process.env.PORT ?? 3000);
const db = openDb();
const embedder = await loadEmbedder();
if (getMeta(db, 'model') !== embedder.model) {
  throw new Error(`database was embedded with ${getMeta(db, 'model')}, server loaded ${embedder.model}`);
}

const DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'YYYY-MM-DD');
const text = (s: string) => ({ content: [{ type: 'text' as const, text: s }] });

// Search results and get_post may hand back https, a ?title= suffix, or this.how's index.opml form.
function canonicalUrl(url: string): string {
  return url
    .replace(/^https:/, 'http:')
    .replace(/\?[^#]*/, '')
    .replace(/^http:\/\/www\./, 'http://')
    .replace(/^(http:\/\/this\.how\/.*?)index\.opml$/, '$1')
    .replace(/^(http:\/\/this\.how\/(?:[^#]*\/)?[^/#.]+)$/, '$1/');
}

function formatHit(h: Hit, i: number): string {
  const head = `[${i + 1}] ${h.title ?? '(untitled)'} — ${SOURCE_LABEL[h.source]}, ${h.date}\n${h.url}`;
  return `${head}\n${h.text}${h.truncated ? '\n[excerpt; call get_post for the full text]' : ''}`;
}

function buildServer(): McpServer {
  const server = new McpServer({
    name: 'davemcp',
    title: 'Dave Winer', // the display name clients may suggest for the connector
    version: '0.3.0',
    description: "Search Dave Winer's blog Scripting News, his DaveNet essays and his this.how site.",
    websiteUrl: 'https://davemcp.geekity.com/',
  });

  server.registerTool(
    'search_dave_winer',
    {
      title: "Search Dave Winer's writing",
      description:
        "Search Dave Winer's writing: his blog Scripting News (scripting.com, April 1997 to today, except July 2010 to July 2016), " +
        'DaveNet, the essays he sent by email from 1994 to 2004, and this.how, his site of docs, histories and how-tos about outliners, RSS, podcasting, blogging and his software. ' +
        'Until May 2002 each blog result is a whole day; after that, a single post. ' +
        'Hybrid semantic + keyword search. Returns posts and documents with source, date and permalink. Cite permalinks when using results.',
      inputSchema: {
        query: z.string().min(1).describe('What to look for, in natural language or keywords'),
        limit: z.number().int().min(1).max(25).default(8),
        after: DATE.optional().describe('Only posts on or after this date'),
        before: DATE.optional().describe('Only posts on or before this date'),
        source: z.enum(SOURCES).optional().describe('Limit to one source; omit to search all'),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (args) => {
      const hits = await search(db, embedder, args);
      return text(hits.length ? hits.map(formatHit).join('\n\n---\n\n') : 'No matching posts.');
    },
  );

  server.registerTool(
    'get_post',
    {
      title: 'Get a post or document',
      description: 'Full text of one Scripting News post, DaveNet essay or this.how document, by the permalink returned from search.',
      inputSchema: { url: z.string().url() },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ url }) => {
      const p = getPost(db, canonicalUrl(url));
      return text(p ? `${p.title ?? '(untitled)'} — ${SOURCE_LABEL[p.source]}, ${p.date}\n${p.url}\n\n${p.body}` : `No post at ${url}`);
    },
  );

  server.registerTool(
    'get_day',
    {
      title: 'Get a day of Scripting News',
      description: 'Every post Dave Winer published on Scripting News on one day, in order.',
      inputSchema: { date: DATE },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ date }) => {
      const posts = getDay(db, date);
      if (!posts.length) return text(`No posts on ${date}.`);
      return text(posts.map((p) => `${p.title ?? '(untitled)'}\n${p.url}\n${p.body}`).join('\n\n---\n\n'));
    },
  );

  return server;
}

const TEMPLATE = readFileSync(new URL('./home.html', import.meta.url), 'utf8');
const monthYear = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });

// Counts change with each refresh, so they're read per request; they're cheap.
function fillTemplate(): string {
  const blog = db
    .prepare("select count(*) n, min(date) first, max(date) last from posts where source = 'scripting-news'")
    .get() as { n: number; first: string; last: string };
  const count = db.prepare('select count(*) n from posts where source = ?');
  const essays = (count.get('davenet') as { n: number }).n;
  const docs = (count.get('this.how') as { n: number }).n;
  const synced = getMeta(db, 'synced_at');
  return TEMPLATE.replace('{{posts}}', blog.n.toLocaleString('en-US'))
    .replace('{{first}}', monthYear(blog.first))
    .replace('{{last}}', new Date(`${blog.last}T12:00:00Z`).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' }))
    .replace('{{essays}}', essays.toLocaleString('en-US'))
    .replace('{{docs}}', docs.toLocaleString('en-US'))
    .replace('{{updated}}', synced ? new Date(synced).toUTCString().replace(' GMT', ' UTC') : 'not yet');
}

async function homePage(params: URLSearchParams): Promise<string> {
  const { q, source } = parseQuery(params);
  const hits = q ? await search(db, embedder, { query: q, limit: 10, source }) : [];
  return fillTemplate().replace('{{search}}', searchForm(q, source) + renderResults(q, hits));
}

let draining = false;
const http = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://x');
  const path = url.pathname;
  if (path === '/' && (req.method === 'GET' || req.method === 'HEAD')) {
    const html = await homePage(url.searchParams);
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(req.method === 'HEAD' ? undefined : html);
    return;
  }
  if (path === '/health') {
    res.writeHead(draining ? 503 : 200, { 'content-type': 'text/plain' }).end(draining ? 'stopping' : 'ok');
    return;
  }
  if (path !== '/mcp') {
    res.writeHead(404).end();
    return;
  }
  if (req.method !== 'POST') {
    // Stateless: no server-initiated SSE stream and no sessions to delete.
    res.writeHead(405, { allow: 'POST' }).end();
    return;
  }
  const server = buildServer();
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on('close', () => {
    transport.close();
    server.close();
  });
  try {
    await server.connect(transport);
    await transport.handleRequest(req, res);
  } catch (err) {
    console.error(err);
    if (!res.headersSent) res.writeHead(500).end();
  }
});
http.listen(PORT, () => console.log(`davemcp on :${PORT}/mcp (${embedder.model})`));

// A release stops the old copy once the new one is up. Fail health checks first and keep answering until
// the proxy has moved on (it checks every 2 seconds), then finish the searches in progress and exit.
process.on('SIGTERM', () => {
  draining = true;
  setTimeout(() => {
    http.close(() => process.exit(0));
    http.closeIdleConnections();
  }, 6000);
});

const REFRESH_HOURS = Number(process.env.REFRESH_HOURS ?? 24);
let refreshing = false;

async function refresh(): Promise<void> {
  if (refreshing) return;
  refreshing = true;
  for (const job of [refreshBlog, refreshThisHow]) {
    try {
      console.log(`refresh ${await job(db, embedder)}`);
    } catch (err) {
      console.error(`refresh failed: ${(err as Error).message}`);
    }
  }
  refreshing = false;
}

if (REFRESH_HOURS > 0) {
  void refresh();
  setInterval(refresh, REFRESH_HOURS * 3_600_000).unref();
}
