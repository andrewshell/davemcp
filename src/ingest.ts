// Usage: node src/ingest.ts   (after npm run fetch)
// Indexes Scripting News (data/Scripting-News/blog/opml) and this.how (data/this.how).
// Idempotent: rerun after pulling the archive and only new or changed chunks get embedded.
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { ensureVecTable, getMeta, openDb, setMeta, vecBlob } from './db.ts';
import { loadEmbedder } from './embed.ts';
import { parseMonth, type Post } from './parse.ts';
import { loadThisHow } from './thishow.ts';

const SCRIPTING_NEWS = 'data/Scripting-News/blog/opml';
const THIS_HOW = 'data/this.how';

const MAX_CHUNK = 1500;
const BATCH = 32;

// URLs are noise to the embedding model; FTS and the stored text keep them.
const stripLinkUrls = (s: string) => s.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1');

type Chunk = { url: string; seq: number; text: string; hash: string };

function loadScriptingNews(root: string): Post[] {
  const byUrl = new Map<string, Post>();
  for (const year of readdirSync(root).filter((d) => /^\d{4}$/.test(d)).sort()) {
    for (const file of readdirSync(join(root, year)).filter((f) => /^\d{2}\.opml$/.test(f)).sort()) {
      for (const post of parseMonth(readFileSync(join(root, year, file), 'utf8'), Number(year), Number(file.slice(0, 2)))) {
        const prior = byUrl.get(post.url);
        // Two posts created in the same second share a permalink; keep both texts under it.
        if (prior) prior.body += '\n\n' + post.body;
        else byUrl.set(post.url, post);
      }
    }
  }
  return [...byUrl.values()];
}

function chunkPost(post: Post): Chunk[] {
  const head = post.title ? `${post.title}\n\n` : '';
  const windows: string[] = [];
  let cur = '';
  for (const para of post.body.split('\n\n')) {
    if (cur && cur.length + para.length > MAX_CHUNK) {
      windows.push(cur);
      cur = '';
    }
    cur = cur ? `${cur}\n\n${para}` : para;
  }
  if (cur) windows.push(cur);
  return windows.map((w, seq) => {
    const text = head + w;
    const hash = createHash('sha1').update(`${post.url}\0${seq}\0${text}`).digest('hex');
    return { url: post.url, seq, text, hash };
  });
}

const db = openDb();
const posts = [...loadScriptingNews(SCRIPTING_NEWS), ...loadThisHow(THIS_HOW)];
const chunks = posts.flatMap(chunkPost);
const embedder = await loadEmbedder();

if (getMeta(db, 'model') !== embedder.model) {
  db.exec('drop table if exists chunks_vec');
  setMeta(db, 'model', embedder.model);
}
ensureVecTable(db, embedder.dims);

db.exec('begin');
db.exec('delete from posts');
const insPost = db.prepare('insert into posts(source, url, date, created, title, body) values (?, ?, ?, ?, ?, ?)');
for (const p of posts) insPost.run(p.source, p.url, p.date, p.created, p.title, p.body);

const wanted = new Set(chunks.map((c) => c.hash));
const existing = db.prepare('select id, hash from chunks').all() as { id: number; hash: string }[];
const have = new Set<string>();
let removed = 0;
for (const { id, hash } of existing) {
  if (wanted.has(hash)) {
    have.add(hash);
    continue;
  }
  for (const t of ['chunks', 'chunks_fts', 'chunks_vec']) {
    db.prepare(`delete from ${t} where ${t === 'chunks' ? 'id' : 'rowid'} = ?`).run(BigInt(id));
  }
  removed++;
}
const insChunk = db.prepare('insert into chunks(url, seq, text, hash) values (?, ?, ?, ?)');
const insFts = db.prepare('insert into chunks_fts(rowid, text) values (?, ?)');
let added = 0;
for (const c of chunks) {
  if (have.has(c.hash)) continue;
  const { lastInsertRowid } = insChunk.run(c.url, c.seq, c.text, c.hash);
  insFts.run(BigInt(lastInsertRowid), c.text);
  added++;
}
db.exec('commit');
const counts = Object.entries(Object.groupBy(posts, (p) => p.source)).map(([k, v]) => `${k} ${v!.length}`);
console.log(`posts ${posts.length} (${counts.join(', ')}), chunks ${chunks.length} (+${added} -${removed})`);

const embedded = new Set((db.prepare('select rowid from chunks_vec').all() as { rowid: number }[]).map((r) => r.rowid));
const todo = (
  db.prepare('select c.id, c.text, p.date, p.source from chunks c join posts p on p.url = c.url order by c.id').all() as {
    id: number;
    text: string;
    date: string;
    source: string;
  }[]
).filter((r) => !embedded.has(r.id));

const insVec = db.prepare('insert into chunks_vec(rowid, embedding, date, source) values (?, ?, ?, ?)');
const start = Date.now();
for (let i = 0; i < todo.length; i += BATCH) {
  const batch = todo.slice(i, i + BATCH);
  const vecs = await embedder.passages(batch.map((r) => stripLinkUrls(r.text)));
  db.exec('begin');
  batch.forEach((r, j) => insVec.run(BigInt(r.id), vecBlob(vecs[j]), r.date, r.source));
  db.exec('commit');
  if ((i / BATCH) % 25 === 0) {
    const done = i + batch.length;
    const rate = done / ((Date.now() - start) / 1000);
    console.log(`embedded ${done}/${todo.length} (${rate.toFixed(0)}/s)`);
  }
}
setMeta(db, 'ingested_at', new Date().toISOString());
console.log(`done: embedded ${todo.length} chunks in ${((Date.now() - start) / 1000).toFixed(0)}s`);
db.close();
