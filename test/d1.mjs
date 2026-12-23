// A D1-shaped database on node:sqlite with every migration applied, so tests can run the Worker's real SQL.
import { DatabaseSync } from "node:sqlite";
import { readdirSync, readFileSync } from "node:fs";

export function testDb({ before = null } = {}) {
  const db = new DatabaseSync(":memory:");
  const dir = new URL("../migrations/", import.meta.url);
  // `before`: stop short of the migration whose name starts so, for a test of what that one does to data already there.
  for (const f of readdirSync(dir).sort().filter((x) => !before || x < before)) db.exec(readFileSync(new URL(f, dir), "utf8"));
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, a),
    first: async () => db.prepare(sql).get(...args) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...args) }),
    run: async () => { const r = db.prepare(sql).run(...args); return { success: true, meta: { changes: Number(r.changes) } }; },
    _run: () => db.prepare(sql).run(...args),
    _all: () => db.prepare(sql).all(...args),
  });
  return { raw: db, prepare: (sql) => stmt(sql), batch: async (list) => { db.exec("BEGIN"); try { const out = list.map((s) => ({ results: s._all() })); db.exec("COMMIT"); return out; } catch (e) { db.exec("ROLLBACK"); throw e; } } };
}
