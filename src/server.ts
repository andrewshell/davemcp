// Stateless MCP server over Streamable HTTP. No sessions and no auth: each POST /mcp
// gets a fresh McpServer + transport, sharing one read-only database and embedder.
import { createServer } from 'node:http';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import { getMeta, openDb } from './db.ts';
import { loadEmbedder } from './embed.ts';
import { getDay, getPost, search, type Hit } from './search.ts';

const PORT = Number(process.env.PORT ?? 3000);
const db = openDb();
const embedder = await loadEmbedder();
if (getMeta(db, 'model') !== embedder.model) {
  throw new Error(`database was embedded with ${getMeta(db, 'model')}, server loaded ${embedder.model}`);
}

const DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'YYYY-MM-DD');
const text = (s: string) => ({ content: [{ type: 'text' as const, text: s }] });

function formatHit(h: Hit, i: number): string {
  const head = `[${i + 1}] ${h.title ?? '(untitled)'} — ${h.date}\n${h.url}`;
  return `${head}\n${h.text}${h.truncated ? '\n[excerpt; call get_post for the full text]' : ''}`;
}

function buildServer(): McpServer {
  const server = new McpServer({ name: 'scripting-news', version: '0.1.0' });

  server.registerTool(
    'search_scripting_news',
    {
      title: 'Search Scripting News',
      description:
        "Search Dave Winer's blog Scripting News (scripting.com), May 2017 to the latest archived month. " +
        'Hybrid semantic + keyword search. Returns posts with date and permalink. Cite permalinks when using results.',
      inputSchema: {
        query: z.string().min(1).describe('What to look for, in natural language or keywords'),
        limit: z.number().int().min(1).max(25).default(8),
        after: DATE.optional().describe('Only posts on or after this date'),
        before: DATE.optional().describe('Only posts on or before this date'),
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
      title: 'Get a Scripting News post',
      description: 'Full text of one post, by the scripting.com permalink returned from search.',
      inputSchema: { url: z.string().url() },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ url }) => {
      const p = getPost(db, url.replace(/^https:/, 'http:').replace(/\?.*$/, ''));
      return text(p ? `${p.title ?? '(untitled)'} — ${p.date}\n${p.url}\n\n${p.body}` : `No post at ${url}`);
    },
  );

  server.registerTool(
    'get_day',
    {
      title: 'Get a day of Scripting News',
      description: 'Every post Dave Winer published on one day, in order.',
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

const HOME = `<!doctype html>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>davemcp</title>
<style>body{font:17px/1.5 system-ui,sans-serif;max-width:40rem;margin:3rem auto;padding:0 1rem}code,pre{background:#f3f3f3;border-radius:4px;padding:.1em .3em}pre{padding:.8em;overflow-x:auto}</style>
<h1>davemcp</h1>
<p>An <a href="https://modelcontextprotocol.io">MCP</a> server that searches Dave Winer's blog,
<a href="http://scripting.com">Scripting News</a>, from May 2017 on, so Claude can bring in what Dave wrote, with permalinks.</p>
<p>This page is for people. Clients connect to <code>/mcp</code> with POST; no authentication.</p>
<h2>Connect</h2>
<p><b>claude.ai or Claude Desktop:</b> Settings, Connectors, Add custom connector, with this URL:</p>
<pre>https://davemcp.geekity.com/mcp</pre>
<p><b>Claude Code:</b></p>
<pre>claude mcp add --transport http scripting-news https://davemcp.geekity.com/mcp</pre>
<p>Tools: <code>search_scripting_news</code>, <code>get_post</code>, <code>get_day</code>.
Source: <a href="https://github.com/andrewshell/davemcp">github.com/andrewshell/davemcp</a>.</p>
`;

createServer(async (req, res) => {
  const path = new URL(req.url ?? '/', 'http://x').pathname;
  if (path === '/' && (req.method === 'GET' || req.method === 'HEAD')) {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(req.method === 'HEAD' ? undefined : HOME);
    return;
  }
  if (path === '/health') {
    res.writeHead(200, { 'content-type': 'text/plain' }).end('ok');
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
}).listen(PORT, () => console.log(`scripting-news MCP on :${PORT}/mcp (${embedder.model})`));
