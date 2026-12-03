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
