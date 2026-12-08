// Pure helpers for scripts/smoke-test.mjs (no network, no process access), so test/smoke.test.mjs can cover them.
// Every check returns null when fine, or a short message saying what is wrong.

const LOCAL = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * The hard guard: the smoke test may only talk to the one site named by `allowed` (the SMOKE_ALLOWED_URL variable in CI).
 * Returns the normalised origin, or throws. Both must be https (http only for localhost), have no credentials, and the
 * origins must be identical; a path, query or fragment on either is ignored.
 */
export function assertAllowedUrl(target, allowed) {
  if (!allowed) throw new Error("No allow-listed URL (set SMOKE_ALLOWED_URL or pass --allow-url): refusing to run against anything.");
  const parse = (label, s) => {
    let u;
    try { u = new URL(String(s)); } catch { throw new Error(`${label} is not a URL: ${JSON.stringify(String(s).slice(0, 80))}`); }
    if (u.username || u.password) throw new Error(`${label} must not contain credentials.`);
    if (u.protocol !== "https:" && !(u.protocol === "http:" && LOCAL.has(u.hostname))) throw new Error(`${label} must be https (http only for localhost): ${u.origin}`);
    return u;
  };
  const t = parse("--url", target);
  const a = parse("The allow-listed URL", allowed);
  if (t.origin !== a.origin) throw new Error(`Refusing to run: ${t.origin} is not the allow-listed test site (${a.origin}).`);
  return t.origin;
}

/** PNG signature, and for `size` also the width and height from the IHDR chunk. */
export function checkPng(bytes, size) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (b.length < 24 || sig.some((v, i) => b[i] !== v)) return "not a PNG";
  if (size) {
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const w = dv.getUint32(16), h = dv.getUint32(20);
    if (w !== size || h !== size) return `PNG is ${w}x${h}, expected ${size}x${size}`;
  }
  return null;
}

export function checkSiteInfo(j, expectedTitle) {
  if (!j || typeof j !== "object") return "/api/site did not return JSON";
  if (typeof j.title !== "string" || !j.title) return "/api/site has no title";
  if (expectedTitle && j.title !== expectedTitle) return `title is ${JSON.stringify(j.title)}, expected ${JSON.stringify(expectedTitle)}`;
  return null;
}

export function checkManifest(j) {
  if (!j || typeof j !== "object") return "manifest is not JSON";
  if (!(j.name || j.short_name)) return "manifest has no name";
  if (!j.start_url) return "manifest has no start_url";
  if (!Array.isArray(j.icons) || !j.icons.length) return "manifest lists no icons";
  return null;
}

export function checkServiceWorker(contentType, text) {
  if (!/javascript/i.test(contentType || "")) return `content-type is ${JSON.stringify(contentType)}, expected JavaScript`;
  if (!/\S/.test(text || "")) return "service worker is empty";
  return null;
}

/** GET /api/photos: { rev, photos: [row, ...] }, each row an array whose first item is the id. Signed in, the test site must have photos. */
export function checkPhotoList(j, { nonEmpty = true } = {}) {
  if (!j || !Array.isArray(j.photos)) return "photo list is missing `photos`";
  if (nonEmpty && !j.photos.length) return "photo list is empty (the test site should hold the sample photos)";
  if (j.photos.length && !Number.isInteger(j.photos[0]?.[0])) return "first photo row has no numeric id";
  return null;
}

export const checkUploadBatches = (j) => (j && j.batches && typeof j.batches === "object" ? null : "upload-batches has no `batches` object");
export const checkShareCodes = (j) => (j && Array.isArray(j.codes) ? null : "share codes list has no `codes` array");

/** One line per check for the job summary (a Markdown table) and the console. */
export function summaryMarkdown({ url, commit, results }) {
  const failed = results.filter((r) => !r.ok).length;
  const rows = results.map((r) => `| ${r.ok ? "✅" : "❌"} | ${r.name} | ${String(r.detail || "").replace(/\|/g, "\\|").replace(/\n/g, " ")} |`);
  return [
    `### Smoke test: ${failed ? `${failed} failed` : "all passed"}`,
    "", `Site: ${url}`, ...(commit ? [`Commit: \`${commit}\``] : []), "",
    "| | Check | Detail |", "|---|---|---|", ...rows, "",
  ].join("\n");
}
