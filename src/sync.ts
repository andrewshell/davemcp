// Brings the index in line with a set of posts, one scope at a time: a month of Scripting News,
// or all of DaveNet or this.how. Only new or changed chunks are embedded, so rerunning is cheap.
import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { ensureVecTable, getMeta, setMeta, vecBlob } from './db.ts';
import type { Embedder } from './embed.ts';
import type { Post, Source } from './parse.ts';

// What a batch replaces: a whole source, a month of the blog (YYYY-MM), or a single post or page.
export type Scope = { source: Source; month?: string; url?: string };
export type Batch = { scope: Scope; modified?: string; posts: Post[] };

const MAX_CHUNK = 1500;
const BATCH = 32;

// URLs are noise to the embedding model; FTS and the stored text keep them.
const stripLinkUrls = (s: string) => s.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1');

type Chunk = { url: string; seq: number; text: string; hash: string };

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

const scopeKey = (s: Scope) => `modified:${s.source}:${s.url ?? s.month ?? '*'}`;

function scopeWhere(s: Scope): { sql: string; params: string[] } {
  if (s.url) return { sql: 'p.source = ? and p.url = ?', params: [s.source, s.url] };
  if (s.month) return { sql: 'p.source = ? and p.date like ?', params: [s.source, `${s.month}-%`] };
  return { sql: 'p.source = ?', params: [s.source] };
}

export type SyncResult = { scopes: number; skipped: number; posts: number; added: number; removed: number; embedded: number };

export async function sync(db: DatabaseSync, embedder: Embedder, batches: Batch[]): Promise<SyncResult> {
  if (getMeta(db, 'model') !== embedder.model) {
    db.exec('drop table if exists chunks_vec');
    setMeta(db, 'model', embedder.model);
  }
  ensureVecTable(db, embedder.dims);

  const result: SyncResult = { scopes: 0, skipped: 0, posts: 0, added: 0, removed: 0, embedded: 0 };
  const insPost = db.prepare('insert or replace into posts(source, url, date, created, title, body) values (?, ?, ?, ?, ?, ?)');
  const insChunk = db.prepare('insert into chunks(url, seq, text, hash) values (?, ?, ?, ?)');
  const insFts = db.prepare('insert into chunks_fts(rowid, text) values (?, ?)');
  const delById = ['chunks', 'chunks_fts', 'chunks_vec'].map((t) =>
    db.prepare(`delete from ${t} where ${t === 'chunks' ? 'id' : 'rowid'} = ?`),
  );

  for (const { scope, modified, posts } of batches) {
    const stored = getMeta(db, scopeKey(scope));
    if (modified && stored && modified < stored) {
      result.skipped++; // an older copy of this scope than the one indexed
      continue;
    }
    const where = scopeWhere(scope);
    const existing = db
      .prepare(`select c.id, c.hash from chunks c join posts p on p.url = c.url where ${where.sql}`)
      .all(...where.params) as { id: number; hash: string }[];
    const chunks = posts.flatMap(chunkPost);
    const wanted = new Set(chunks.map((c) => c.hash));
    const have = new Set<string>();

    db.exec('begin');
    db.prepare(`delete from posts as p where ${where.sql}`).run(...where.params);
    for (const p of posts) insPost.run(p.source, p.url, p.date, p.created, p.title, p.body);
    for (const { id, hash } of existing) {
      if (wanted.has(hash)) have.add(hash);
      else {
        for (const del of delById) del.run(BigInt(id));
        result.removed++;
      }
    }
    for (const c of chunks) {
      if (have.has(c.hash)) continue;
      const { lastInsertRowid } = insChunk.run(c.url, c.seq, c.text, c.hash);
      insFts.run(BigInt(lastInsertRowid), c.text);
      result.added++;
    }
    if (modified) setMeta(db, scopeKey(scope), modified);
    db.exec('commit');
    result.scopes++;
    result.posts += posts.length;
  }

  result.embedded = await embedMissing(db, embedder);
  setMeta(db, 'synced_at', new Date().toISOString());
  return result;
}

async function embedMissing(db: DatabaseSync, embedder: Embedder): Promise<number> {
  const embedded = new Set((db.prepare('select rowid from chunks_vec').all() as { rowid: number }[]).map((r) => r.rowid));
  const todo = (
    db.prepare('select c.id, c.text, p.date, p.source from chunks c join posts p on p.url = c.url order by c.id').all() as {
      id: number;
      text: string;
      date: string;
      source: string;
    }[]
  )
    .filter((r) => !embedded.has(r.id))
    .sort((a, b) => a.text.length - b.text.length); // a batch is padded to its longest text, so keep like with like
  const insVec = db.prepare('insert into chunks_vec(rowid, embedding, date, source) values (?, ?, ?, ?)');
  const start = Date.now();
  for (let i = 0; i < todo.length; i += BATCH) {
    const batch = todo.slice(i, i + BATCH);
    const vecs = await embedder.passages(batch.map((r) => stripLinkUrls(r.text)));
    // No await inside the transaction, so a server can keep answering searches between batches.
    db.exec('begin');
    batch.forEach((r, j) => insVec.run(BigInt(r.id), vecBlob(vecs[j]), r.date, r.source));
    db.exec('commit');
    if (todo.length > 500 && (i / BATCH) % 25 === 0) {
      const rate = (i + batch.length) / ((Date.now() - start) / 1000);
      console.log(`embedded ${i + batch.length}/${todo.length} (${rate.toFixed(0)}/s)`);
    }
  }
  return todo.length;
}
