// One photo's details: one database round trip, file sizes looked up once, and a light call for the neighbours' pictures.
import { test } from "node:test";
import assert from "node:assert/strict";
import { testDb } from "./d1.mjs";
import { getPhoto, getPhotoHistory, photoCopies } from "../src/photos.js";
import { wantsPicture, MIN_PIC, MIN_THUMB } from "../public/js/lib/avatars.js";

const admin = { id: "d1", is_admin: true, can_upload: true };
const K = (c, k) => `${k}/${c.repeat(20)}.jpg`;

function site() {
  const db = testDb();
  db.raw.prepare("INSERT INTO devices (id, name, is_admin, can_upload) VALUES ('d1', 'Admin', 1, 1)").run();
  const heads = [];
  const sizes = { [K("1", "d")]: 5000, [K("2", "m")]: 900 };
  const env = { DB: db, BUCKET: { head: async (k) => { heads.push(k); return sizes[k] ? { size: sizes[k] } : null; } } };
  const add = (n, cols = {}) => {
    const c = { sha256: String(n).repeat(64), orig_key: `o/${String(n).repeat(64)}.jpg`, display_key: K(String(n), "d"), mid_key: K(String(n), "m"), thumb_key: K(String(n), "t"), width: 10, height: 10, thumb_w: 1, thumb_h: 1, bytes: 7, ...cols };
    const keys = Object.keys(c);
    db.raw.prepare(`INSERT INTO photos (${keys.join(",")}) VALUES (${keys.map(() => "?").join(",")})`).run(...keys.map((k) => c[k]));
    return db.raw.prepare("SELECT id FROM photos WHERE sha256 = ?").get(c.sha256).id;
  };
  return { env, db, heads, add };
}

test("a photo's details are one batch of queries, and its file sizes come from R2 only the first time", async () => {
  const { env, db, heads, add } = site();
  add(2); const id = add(1); add(3);
  let batches = 0, singles = 0;
  const real = env.DB;
  env.DB = { ...real, batch: async (l) => { batches++; return real.batch(l); },
    prepare: (sql) => { const s = real.prepare(sql); const wrap = (st) => ({ ...st, bind: (...a) => wrap(st.bind(...a)), first: async () => { singles++; return st.first(); }, all: async () => { singles++; return st.all(); } }); return wrap(s); } };
  const a = await (await getPhoto(env, admin, id)).json();
  assert.equal(batches, 2, "the details, then the sizes just found (first time only)");
  assert.equal(singles, 1, "one more only: the photo itself");
  assert.equal(a.sizes.display, 5000);
  assert.equal(a.sizes.mid, null, "no such mid file: no size");
  assert.equal(a.nearby.length, 3);
  assert.equal(heads.length, 2);
  batches = 0;
  const b = await (await getPhoto(env, admin, id)).json();
  assert.equal(batches, 1, "nothing new to remember: just the details");
  assert.equal(heads.length, 3, "only the missing mid file is asked about again");
  assert.deepEqual(b.sizes, a.sizes);
  assert.equal(db.raw.prepare("SELECT bytes FROM file_sizes WHERE key = ?").get(K("1", "d")).bytes, 5000);
});

test("the neighbours' picture files come from one light call, leaving out the bin for non-admins", async () => {
  const { env, add } = site();
  const a = add(1), b = add(2, { deleted_at: "2026-12-01 00:00:00" }), c = add(3, { mid_key: null });
  const get = (device, ids) => photoCopies(env, device, new URL(`https://x/api/photos/copies?ids=${ids}`)).then((r) => r.json());
  assert.deepEqual(await get({ id: "x" }, `${a},${b},${c},zz,-1`), { [a]: { d: K("1", "d"), m: K("1", "m") }, [c]: { d: K("3", "d"), m: null } });
  assert.equal(Object.keys(await get(admin, `${a},${b}`)).length, 2);
  assert.deepEqual(await get(admin, ""), {});
  assert.equal(Object.keys(await get(admin, "1,2,3,4,5,6,7,8")).length, 3, "at most 4 asked for");
});

test("avatars load only when in view and big enough, thumbnails later than face crops", () => {
  const view = { left: 0, top: 0, right: 400, bottom: 800 };
  const box = (left, top, width) => ({ left, top, right: left + width, bottom: top + width, width });
  assert.ok(wantsPicture("/img/f/abc.jpg", box(10, 10, MIN_PIC), view));
  assert.ok(!wantsPicture("/img/f/abc.jpg", box(10, 10, MIN_PIC - 1), view), "too small to see");
  assert.ok(!wantsPicture("/img/t/abc.jpg", box(10, 10, MIN_THUMB - 1), view), "a thumbnail is 35 KB: wait until it's bigger");
  assert.ok(wantsPicture("/img/t/abc.jpg", box(10, 10, MIN_THUMB), view));
  assert.ok(!wantsPicture("/img/f/abc.jpg", box(900, 10, 30), view), "off to the right");
  assert.ok(!wantsPicture("/img/f/abc.jpg", box(10, -300, 30), view), "far above");
  assert.ok(wantsPicture("/img/f/abc.jpg", box(-20, 10, 30), view), "just off the edge: ready for a pan");
});

test("photo edit history is counted on getPhoto and fetched on demand via getPhotoHistory", async () => {
  const { env, db, add } = site();
  const id = add(1);
  db.raw.prepare("INSERT INTO edits (entity, entity_id, field, old_value, new_value, device_id, author_name, status) VALUES ('photo', ?, 'caption', NULL, '\"Hi\"', 'd1', 'Admin', 'accepted')").run(id);
  const detail = await (await getPhoto(env, admin, id)).json();
  assert.equal(detail.history, null, "history rows are not sent eagerly on getPhoto");
  assert.equal(detail.history_count, 1);
  const hist = await (await getPhotoHistory(env, admin, id)).json();
  assert.equal(hist.history.length, 1);
  assert.equal(hist.history[0].field, "caption");
  const viewerDetail = await (await getPhoto(env, { viewer: true }, id)).json();
  assert.equal(viewerDetail.history_count, 0);
  const viewerHist = await (await getPhotoHistory(env, { viewer: true }, id)).json();
  assert.deepEqual(viewerHist.history, []);
});
