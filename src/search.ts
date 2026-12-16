import type { DatabaseSync } from 'node:sqlite';
import { vecBlob } from './db.ts';
import type { Embedder } from './embed.ts';
import type { Source } from './parse.ts';

export type SearchArgs = { query: string; limit: number; after?: string; before?: string; source?: Source };

export type Hit = {
  source: Source;
  url: string;
  date: string;
  title: string | null;
  text: string; // whole post when short, else the best-matching chunk
  truncated: boolean;
};

const CANDIDATES = 100;
const RRF_K = 60;
const FULL_POST_MAX = 2500;

function ftsQuery(q: string): string | null {
  const words = q.match(/[\p{L}\p{N}]+/gu);
  return words ? words.map((w) => `"${w}"`).join(' OR ') : null;
}

// Hybrid retrieval: vector kNN and BM25 ranked separately, merged by reciprocal rank fusion,
// then collapsed to one hit per post.
export async function search(db: DatabaseSync, embedder: Embedder, args: SearchArgs): Promise<Hit[]> {
  const after = args.after ?? '0000-00-00';
  const before = args.before ?? '9999-99-99';
  const scores = new Map<number, number>();
  const add = (ids: number[]) => ids.forEach((id, rank) => scores.set(id, (scores.get(id) ?? 0) + 1 / (RRF_K + rank + 1)));

  const qvec = await embedder.query(args.query);
  const vecRows = (
    args.source
      ? db
          .prepare(
            `select rowid from chunks_vec where embedding match ? and k = ? and date >= ? and date <= ? and source = ? order by distance`,
          )
          .all(vecBlob(qvec), CANDIDATES, after, before, args.source)
      : db
          .prepare(`select rowid from chunks_vec where embedding match ? and k = ? and date >= ? and date <= ? order by distance`)
          .all(vecBlob(qvec), CANDIDATES, after, before)
  ) as { rowid: number }[];
  add(vecRows.map((r) => r.rowid));

  const fq = ftsQuery(args.query);
  if (fq) {
    const ftsRows = db
      .prepare(
        `select f.rowid from chunks_fts f join chunks c on c.id = f.rowid join posts p on p.url = c.url
         where chunks_fts match ? and p.date >= ? and p.date <= ? and (? is null or p.source = ?) order by f.rank limit ?`,
      )
      .all(fq, after, before, args.source ?? null, args.source ?? null, CANDIDATES) as { rowid: number }[];
    add(ftsRows.map((r) => r.rowid));
  }

  const ranked = [...scores].sort((a, b) => b[1] - a[1]);
  const getChunk = db.prepare(
    `select c.url, c.text, p.source, p.date, p.title, p.body from chunks c join posts p on p.url = c.url where c.id = ?`,
  );
  const hits: Hit[] = [];
  const seen = new Set<string>();
  for (const [id] of ranked) {
    if (hits.length >= args.limit) break;
    const row = getChunk.get(id) as { url: string; text: string; source: Source; date: string; title: string | null; body: string };
    if (seen.has(row.url)) continue;
    seen.add(row.url);
    const whole = row.body.length <= FULL_POST_MAX;
    hits.push({ source: row.source, url: row.url, date: row.date, title: row.title, text: whole ? row.body : row.text, truncated: !whole });
  }
  return hits;
}

export function getPost(db: DatabaseSync, url: string) {
  return db.prepare('select source, url, date, created, title, body from posts where url = ?').get(url) as
    | { source: Source; url: string; date: string; created: string; title: string | null; body: string }
    | undefined;
}

export function getDay(db: DatabaseSync, date: string) {
  return db.prepare("select url, created, title, body from posts where source = 'scripting-news' and date = ? order by created").all(date) as {
    url: string;
    created: string;
    title: string | null;
    body: string;
  }[];
}
