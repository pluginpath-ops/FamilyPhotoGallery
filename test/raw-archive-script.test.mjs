// npm run raw-archive: finds the RAWs under a folder, matches them to the site's photos, uploads each matched one once with wrangler
// (a stand-in here, RAW_ARCHIVE_WRANGLER) as raw/<sha256>.<ext>, records it, reports the rest, and a second run uploads nothing.
// Runs the real script against a tiny local server, like test/archive-raw.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const run = promisify(execFile);
const script = new URL("../scripts/raw-archive.mjs", import.meta.url).pathname;
const PASSWORD = "s3cret-admin-pw";
const cr2 = (n) => new Uint8Array([0x49, 0x49, 0x2a, 0, 0x10, 0, 0, 0, n, n, n, n, n]);
const sha = (u8) => createHash("sha256").update(u8).digest("hex");

function serve(photos) {
  const posts = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const c of req) body += c;
    const send = (obj) => { res.writeHead(200, { "content-type": "application/json", "set-cookie": "s=1; Path=/" }); res.end(JSON.stringify(obj)); };
    if (req.url === "/api/login") return JSON.parse(body).password === PASSWORD ? send({}) : (res.writeHead(401), res.end("{}"));
    if (req.url === "/api/me") return send({});
    if (req.url === "/api/export") return send(photos);
    if (req.url === "/api/admin/raw-archive" && req.method === "POST") {
      const { items } = JSON.parse(body);
      posts.push(items);
      for (const it of items) photos.find((p) => p.id === it.photo_id).raw_archive = { key: it.key, name: it.name, bytes: it.bytes };
      return send({ saved: items.length, skipped: 0, errors: [] });
    }
    res.writeHead(404); res.end();
  });
  return new Promise((ok) => server.listen(0, "127.0.0.1", () => ok({ server, posts, url: `http://127.0.0.1:${server.address().port}` })));
}

test("dry run, a real run, and a re-run that uploads nothing; ambiguous and unmatched RAWs are reported, never uploaded", async () => {
  const dir = await mkdtemp(join(tmpdir(), "raw-archive-"));
  const photos = join(dir, "photos"), log = join(dir, "wrangler.log"), report = join(dir, "report.csv");
  await mkdir(join(photos, "roll 1"), { recursive: true });
  await mkdir(join(photos, "roll 2"), { recursive: true });
  await mkdir(join(photos, ".hidden"), { recursive: true });
  const files = {
    "roll 1/IMG_1.CR2": cr2(1), "roll 1/IMG_1.jpg": cr2(9), // the JPEG beside it is not a RAW
    "roll 2/IMG_2.CR2": cr2(2), // two exports of it (raw_filename)
    "roll 1/IMG_3.CR2": cr2(3), "roll 2/IMG_3.CR2": cr2(4), // same name, different content
    "roll 2/IMG_4.CR2": cr2(5), // no photo
    ".hidden/IMG_5.CR2": cr2(6),
  };
  for (const [p, d] of Object.entries(files)) await writeFile(join(photos, p), d);
  // A stand-in for `npx wrangler`: logs its arguments, one call per line.
  const fake = join(dir, "fake-wrangler.mjs");
  await writeFile(fake, `import { appendFileSync } from "node:fs"; appendFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)) + "\\n");`);
  const site = [
    { id: 1, original_filename: "IMG_1.jpg", raw_filename: null, raw_archive: null },
    { id: 2, original_filename: "Picnic.jpg", raw_filename: "IMG_2.CR2", raw_archive: null },
    { id: 3, original_filename: "Picnic crop.jpg", raw_filename: "IMG_2.CR2", raw_archive: null },
    { id: 4, original_filename: "IMG_3.jpg", raw_filename: null, raw_archive: null },
    { id: 5, original_filename: "IMG_5.jpg", raw_filename: null, raw_archive: null },
  ];
  const { server, posts, url } = await serve(site);
  const go = (...flags) => run("node", [script, photos, "--url", url, "--bucket", "test-raw", "--report", report, "--cache", join(dir, "cache.json"), ...flags],
    { env: { ...process.env, PHOTOS_ADMIN_PASSWORD: PASSWORD, RAW_ARCHIVE_WRANGLER: `node ${fake}`, FAMILY_PHOTOS_CACHE_DIR: join(dir, "logins") } });
  const uploads = async () => (await readFile(log, "utf8").catch(() => "")).trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const csv = async () => (await readFile(report, "utf8")).trim().split("\r\n").slice(1).map((l) => l.split(","));
  try {
    const dry = await go("--dry-run");
    assert.doesNotMatch(dry.stdout + dry.stderr, new RegExp(PASSWORD));
    assert.deepEqual(await uploads(), []);
    assert.deepEqual(posts, []);
    const statuses = (await csv()).map((r) => `${r[0]} ${r[2]}`).sort();
    assert.deepEqual(statuses, ["ambiguous IMG_3.CR2", "ambiguous IMG_3.CR2", "unmatched IMG_4.CR2", "would upload IMG_1.CR2", "would upload IMG_2.CR2"]);

    const real = await go();
    assert.doesNotMatch(real.stdout + real.stderr, new RegExp(PASSWORD));
    assert.match(real.stdout, /2 archived \(2 uploaded\)/);
    // Progress, file by file: which photo(s) each RAW went to, the size and time, and roughly how long is left.
    assert.match(real.stdout, /Matched 2 to archive \(0\.0 MB to upload\), 0 already archived, 2 ambiguous, 1 unmatched\./);
    assert.match(real.stdout, /^\[1\/2\] IMG_\d\.CR2 → photos? [\d, ]+: uploaded 0\.0 MB in [\d.]+s, ~[\d.]+s left$/m);
    assert.match(real.stdout, /^\[2\/2\] IMG_\d\.CR2 → /m);
    assert.match(real.stdout, /IMG_2\.CR2 → photos 2, 3: /);
    // Each RAW is recorded right after its upload (one call per RAW), so a stopped run keeps what it finished.
    assert.equal(posts.length, 2);
    const up = await uploads();
    assert.equal(up.length, 2);
    for (const a of up) {
      assert.deepEqual(a.slice(0, 3), ["r2", "object", "put"]);
      assert.ok(a.includes("--remote"));
      assert.equal(a[a.indexOf("--file") + 1].includes(photos), true);
    }
    assert.deepEqual(up.map((a) => a[3]).sort(), [`test-raw/raw/${sha(cr2(1))}.cr2`, `test-raw/raw/${sha(cr2(2))}.cr2`].sort());
    const recorded = posts.flat().map((i) => [i.photo_id, i.key, i.name, i.bytes]).sort((a, b) => a[0] - b[0]);
    assert.deepEqual(recorded, [
      [1, `raw/${sha(cr2(1))}.cr2`, "IMG_1.CR2", 13],
      [2, `raw/${sha(cr2(2))}.cr2`, "IMG_2.CR2", 13],
      [3, `raw/${sha(cr2(2))}.cr2`, "IMG_2.CR2", 13],
    ]);
    assert.ok((await csv()).some((r) => r[0] === "uploaded" && r[2] === "IMG_2.CR2" && r[5] === "2 3"));

    // Again: everything is already archived, so nothing is uploaded or recorded.
    const before = posts.length;
    await go();
    assert.equal((await uploads()).length, 2);
    assert.equal(posts.length, before);
    assert.equal((await csv()).filter((r) => r[0] === "already").length, 2);
  } finally { server.close(); await rm(dir, { recursive: true, force: true }); }
});

test("a wrong password stops it before anything is uploaded, without printing the password", async () => {
  const dir = await mkdtemp(join(tmpdir(), "raw-archive-"));
  await writeFile(join(dir, "IMG_1.CR2"), cr2(1));
  const { server, url } = await serve([{ id: 1, original_filename: "IMG_1.jpg", raw_filename: null, raw_archive: null }]);
  try {
    await assert.rejects(run("node", [script, dir, "--url", url, "--bucket", "b", "--report", join(dir, "r.csv"), "--cache", join(dir, "c.json")],
      { env: { ...process.env, PHOTOS_ADMIN_PASSWORD: "wrong-pw-123", RAW_ARCHIVE_WRANGLER: "false", FAMILY_PHOTOS_CACHE_DIR: join(dir, "logins") } }), (e) => /Sign-in failed/.test(e.stderr) && !/wrong-pw-123/.test(e.stdout + e.stderr));
  } finally { server.close(); await rm(dir, { recursive: true, force: true }); }
});
