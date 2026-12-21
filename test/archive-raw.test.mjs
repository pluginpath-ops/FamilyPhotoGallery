// npm run archive: a photo's RAW file goes beside it (same name, the RAW's extension), --skip-raw leaves it out, a RAW taken off the
// photo is removed from the folder on the next run, and a second run downloads nothing new. Runs the real script against a tiny local server.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const run = promisify(execFile);
const script = new URL("../scripts/archive.mjs", import.meta.url).pathname;

function serve(records) {
  const hits = [];
  const server = createServer((req, res) => {
    hits.push(`${req.method} ${req.url}`);
    const send = (body, type = "application/json") => { res.writeHead(200, { "content-type": type, "set-cookie": "s=1; Path=/" }); res.end(body); };
    if (req.url === "/api/login" || req.url === "/api/me") return send("{}");
    if (req.url === "/api/export") return send(JSON.stringify(records.current));
    let m = /^\/api\/photos\/(\d+)\/download$/.exec(req.url);
    if (m) return send(`JPEG${m[1]}`, "image/jpeg");
    m = /^\/api\/files\/(\d+)\/download$/.exec(req.url);
    if (m) return send(`RAW${m[1]}`, "application/octet-stream");
    res.writeHead(404); res.end();
  });
  return new Promise((ok) => server.listen(0, "127.0.0.1", () => ok({ server, hits, url: `http://127.0.0.1:${server.address().port}` })));
}
const photo = (id, extra = {}) => ({ id, date_text: "1980", date_from: "1980-01-01", date_to: "1980-12-31", caption: `Photo ${id}`, people: [], tags: [], sha256: `${String(id).padStart(64, "0")}`, updated_at: "2026-01-01", ext: "jpg", ...extra });
const walk = async (dir) => (await readdir(dir, { recursive: true })).filter((f) => /\.(jpg|cr2|nef)$/.test(f)).sort();

test("RAW files go beside their photos, can be left out, follow changes, and aren't fetched twice", async () => {
  const dest = await mkdtemp(join(tmpdir(), "archive-raw-"));
  const records = { current: [photo(1, { raw_file: { id: 7, name: "IMG_1.CR2", bytes: 4, ext: "cr2" } }), photo(2, { raw_file: null })] };
  const { server, hits, url } = await serve(records);
  const go = (...flags) => run("node", [script, dest, "--url", url, ...flags], { env: { ...process.env, PHOTOS_ADMIN_PASSWORD: "x", FAMILY_PHOTOS_CACHE_DIR: join(dest, ".login-cache") } });
  try {
    await go();
    const files = await walk(dest);
    assert.equal(files.length, 3, files.join(", "));
    const raw = files.find((f) => f.endsWith(".cr2"));
    assert.equal(files.find((f) => f.endsWith(".jpg") && f.startsWith(raw.slice(0, raw.lastIndexOf(".")))) !== undefined, true, "the RAW has the photo's name");
    assert.equal(await readFile(join(dest, raw), "utf8"), "RAW7");
    // a second run fetches nothing
    const before = hits.length;
    await go();
    assert.equal(hits.slice(before).filter((h) => h.includes("/download")).length, 0);
    // --skip-raw leaves the RAW out of the run; here it also takes the one already there out of the folder
    await go("--skip-raw");
    assert.equal((await walk(dest)).filter((f) => f.endsWith(".cr2")).length, 0, "without RAW the folder holds photos only");
    // a RAW swapped for another one is replaced, with the new extension
    records.current = [photo(1, { raw_file: { id: 9, name: "IMG_1.NEF", bytes: 4, ext: "nef" } }), photo(2)];
    await go();
    const after = await walk(dest);
    assert.equal(after.filter((f) => f.endsWith(".nef")).length, 1);
    assert.equal(after.filter((f) => f.endsWith(".cr2")).length, 0);
    // photo 1 disappears from the archive: its photo and RAW go
    records.current = [photo(2)];
    await go();
    assert.deepEqual((await walk(dest)).filter((f) => !f.endsWith(".jpg")), []);
    assert.equal((await walk(dest)).length, 1);
  } finally { server.close(); await rm(dest, { recursive: true, force: true }); }
});
