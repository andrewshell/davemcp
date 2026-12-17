import { DatabaseSync } from 'node:sqlite';
import { getLoadablePath } from 'sqlite-vec';

export const DB_PATH = process.env.DB_PATH ?? 'scripting-news.db';

// Bump when the tables below change shape; ingest then rebuilds from scratch.
const SCHEMA = '2';

// Only ingest may rebuild; the server refuses to start on a mismatch rather than wipe its index.
export function openDb(path = DB_PATH, { rebuildOnSchemaChange = false } = {}): DatabaseSync {
  const db = new DatabaseSync(path, { allowExtension: true });
  db.loadExtension(getLoadablePath());
  db.exec(`
    pragma journal_mode = wal;
    create table if not exists meta(key text primary key, value text not null);
  `);
  if (getMeta(db, 'schema') !== SCHEMA) {
    if (!rebuildOnSchemaChange) {
      throw new Error(`${path} has schema ${getMeta(db, 'schema') ?? 'none'}, expected ${SCHEMA}: run npm run ingest and deploy with --db`);
    }
    db.exec(`
      drop table if exists posts; drop table if exists chunks;
      drop table if exists chunks_fts; drop table if exists chunks_vec;
      delete from meta;
    `);
    setMeta(db, 'schema', SCHEMA);
  }
  db.exec(`
    create table if not exists posts(
      source text not null,
      url text primary key,
      date text not null,
      created text not null,
      title text,
      body text not null
    );
    create index if not exists posts_date on posts(date);
    create table if not exists chunks(
      id integer primary key,
      url text not null,
      seq integer not null,
      text text not null,
      hash text not null unique
    );
    create index if not exists chunks_url on chunks(url);
    create virtual table if not exists chunks_fts using fts5(text, tokenize = 'porter unicode61');
  `);
  return db;
}

export function getMeta(db: DatabaseSync, key: string): string | undefined {
  const row = db.prepare('select value from meta where key = ?').get(key) as { value: string } | undefined;
  return row?.value;
}

export function setMeta(db: DatabaseSync, key: string, value: string): void {
  db.prepare('insert into meta(key, value) values (?, ?) on conflict(key) do update set value = excluded.value').run(key, value);
}

// vec0 tables fix their dimension at creation, so this lives apart from the static schema.
export function ensureVecTable(db: DatabaseSync, dims: number): void {
  db.exec(`create virtual table if not exists chunks_vec using vec0(
    embedding float[${dims}] distance_metric=cosine,
    date text,
    source text
  )`);
}

export function vecBlob(v: Float32Array): Uint8Array {
  return new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
}
