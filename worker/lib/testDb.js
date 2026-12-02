/**
 * A D1-shaped wrapper around Node's built-in SQLite, for tests only.
 *
 * Most Worker tests stub db.js, because they are about fetch choreography. The
 * tests that are about *what a query returns* — above all, that one athlete can
 * never be handed another athlete's efforts — are worthless against a stub.
 * They run the real statements from db.js against the real schema.sql instead.
 *
 * Implements just the part of the D1 API that db.js uses:
 *   db.prepare(sql).bind(...).first() / .all() / .run(),  db.batch([...])
 */

import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';

const SCHEMA = new URL('../schema.sql', import.meta.url);

class Statement {
  constructor(sqlite, sql, params = []) {
    this.sqlite = sqlite;
    this.sql = sql;
    this.params = params;
  }

  bind(...params) {
    return new Statement(this.sqlite, this.sql, params);
  }

  async first() {
    return this.sqlite.prepare(this.sql).get(...this.params) ?? null;
  }

  async all() {
    return { results: this.sqlite.prepare(this.sql).all(...this.params) };
  }

  async run() {
    // Same shape as D1: callers read meta.changes to see whether a row matched.
    const info = this.sqlite.prepare(this.sql).run(...this.params);
    return { success: true, meta: { changes: Number(info.changes) } };
  }
}

/** A fresh in-memory database with the production schema applied. */
export function createTestDb() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(readFileSync(SCHEMA, 'utf8'));

  return {
    sqlite,
    prepare: (sql) => new Statement(sqlite, sql),
    batch: async (statements) => {
      for (const statement of statements) await statement.run();
      return [];
    },
  };
}

/** Google polyline encoding — the inverse of src/lib/polyline.js. */
export function encodePolyline(points) {
  const chunk = (value) => {
    let v = value < 0 ? ~(value << 1) : value << 1;
    let out = '';
    while (v >= 0x20) {
      out += String.fromCharCode((0x20 | (v & 0x1f)) + 63);
      v >>= 5;
    }
    return out + String.fromCharCode(v + 63);
  };

  let prevLat = 0;
  let prevLng = 0;
  let out = '';

  for (const [lat, lng] of points) {
    const iLat = Math.round(lat * 1e5);
    const iLng = Math.round(lng * 1e5);
    out += chunk(iLat - prevLat) + chunk(iLng - prevLng);
    prevLat = iLat;
    prevLng = iLng;
  }

  return out;
}
