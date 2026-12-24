export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export const json = (data, init = {}) =>
  new Response(JSON.stringify(data), { ...init, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...(init.headers || {}) } });

/** Respond with a JSON string D1 already built (json_group_array), without re-parsing it in the Worker. */
export const rawJson = (text, headers = {}) =>
  new Response(text, { headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers } });

export async function body(request) {
  try { return await request.json(); } catch { throw new HttpError(400, "Invalid JSON body"); }
}

/**
 * Where a request comes from, for counting tries: its address, or for IPv6 the network (the first 64 bits), since one home or
 * phone has all the addresses in it.
 */
export function clientIp(request) {
  const ip = (request.headers.get("cf-connecting-ip") || "local").toLowerCase();
  if (!ip.includes(":")) return ip;
  const [left, right] = ip.split("::").map((part) => (part ? part.split(":") : []));
  const groups = right ? [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right] : left;
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "")).join(":")}::/64`;
}

export const nowIso = () => new Date().toISOString().replace(/\.\d+Z$/, "Z");

export function hex(buf) {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function randomId(bytes = 16) {
  const a = new Uint8Array(bytes);
  crypto.getRandomValues(a);
  return hex(a);
}

export const parseJson = (s, fallback) => { try { return s === null || s === undefined ? fallback : JSON.parse(s); } catch { return fallback; } };

export function chunk(arr, n) {
  const out = [];
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
}

export const placeholders = (n) => Array(n).fill("?").join(",");

/** Run D1 statements in batches (D1 runs each batch as one transaction). */
export async function runBatches(db, statements, size = 50) {
  for (const part of chunk(statements, size)) if (part.length) await db.batch(part);
}

/** A { edge, quality } a browser says it used, or nulls if it doesn't look like one. */
export function cleanMidSpec(edge, quality) {
  const e = Number(edge), q = Number(quality);
  return Number.isInteger(e) && e >= 256 && e <= 4096 && q >= 0.3 && q <= 1 ? { edge: e, quality: Math.round(q * 100) / 100 } : { edge: null, quality: null };
}

/**
 * A computed JSON answer kept in D1 (table `cached`) for up to maxAgeMs, so a request reads one row instead of
 * scanning every photo. Falls back to computing it if the table isn't there yet (migration not applied).
 * Gives { at, value }: `at` (when it was computed) changes whenever the answer is recomputed or cleared, so it
 * serves as the answer's version (see cacheTag).
 */
export async function cachedRow(env, key, maxAgeMs, compute) {
  const row = await env.DB.prepare("SELECT at, value FROM cached WHERE key = ?").bind(key).first().catch(() => null);
  if (row && Date.now() - row.at < maxAgeMs) return row;
  return computeCached(env, key, compute);
}
/**
 * Compute an answer and keep it (see cachedRow); gives { at, value }. Answers are cleared by the edits that change them
 * and otherwise kept for hours, so one that was being worked out while an edit landed must not be kept: the site's
 * revision (bumped by every edit, in the same batch as the change) is read first, and the answer is only stored if it
 * is still the same afterwards. It is still returned to the caller; the next request just works it out again.
 */
export async function computeCached(env, key, compute) {
  const rev = await env.DB.prepare("SELECT value FROM settings WHERE key = 'rev'").first().catch(() => null);
  return storeCached(env, key, await compute(), rev?.value ?? null);
}
/** Keep a freshly computed answer (see cachedRow); gives { at, value }. With `rev`, only if the site's revision is still that. */
export async function storeCached(env, key, value, rev) {
  const at = Date.now();
  const guarded = rev !== undefined && rev !== null;
  const guard = guarded ? "(SELECT value FROM settings WHERE key = 'rev') = ?4" : "true"; // (a WHERE is needed before ON CONFLICT)
  await env.DB.prepare(`INSERT INTO cached (key, at, value) SELECT ?1, ?2, ?3 WHERE ${guard} ON CONFLICT(key) DO UPDATE SET at = excluded.at, value = excluded.value`)
    .bind(...(guarded ? [key, at, value, rev] : [key, at, value])).run().catch(() => {});
  return { at, value };
}
/**
 * The cached lists each photo field is part of: search chips and their counts (facets), the admin's flagged count, people and
 * their photo counts and pictures, albums and their covers, who is tagged with whom (family suggestions). A field that isn't
 * here clears them all, so a new one is safe until someone looks at it. (An edit that answers a question clears the chips
 * itself: see recountAsked in questions.js.)
 */
const LISTS_WITH = {
  caption: [], city: [], state: [], country: [], geo: [],
  place: ["facets"],
  tags: ["facets"],
  date_text: ["facets", "people"], // a person with no named face is shown by their earliest photo
  people: ["facets", "people", "together"],
  rotation: ["people", "collections"], // turning a photo gives it a new thumbnail
};
const PHOTO_LISTS = ["facets", "flagged", "people", "collections", "together"];
/** Statements that drop the cached lists an edit of these photo fields changes (none for a caption). */
export const forgetPhotoLists = (db, fields) => {
  const hit = new Set([...fields].flatMap((f) => LISTS_WITH[f] || PHOTO_LISTS));
  return PHOTO_LISTS.filter((k) => hit.has(k)).map((k) => forgetCachedJson(db, k));
};
export const cachedJson = async (env, key, maxAgeMs, compute) => (await cachedRow(env, key, maxAgeMs, compute)).value;

/** The version of a cached answer, as an ETag: it changes when the answer is recomputed or cleared. */
export const cacheTag = (key, at) => `"${key}-${at}"`;
/** Does an If-None-Match header (a list of tags, or *) include this tag? */
export function tagMatches(header, tag) {
  if (!header || !tag) return false;
  return header.split(",").some((t) => { t = t.trim().replace(/^W\//, ""); return t === "*" || t === tag; });
}
/**
 * A cached answer as a response with its ETag; 304 (no body) if the browser already has this version. The tag is
 * checked against the cached row before anything is computed.
 */
export async function cachedResponse(request, env, key, maxAgeMs, compute) {
  const { at, value } = await cachedRow(env, key, maxAgeMs, compute);
  const tag = cacheTag(key, at);
  if (tagMatches(request?.headers.get("if-none-match"), tag)) return new Response(null, { status: 304, headers: { etag: tag, "cache-control": "no-store" } });
  return rawJson(value, { etag: tag });
}
/** Statement that drops a cached answer (add it to the batch that changes what it's computed from). */
export const forgetCachedJson = (db, key) => db.prepare("DELETE FROM cached WHERE key = ?").bind(key);
