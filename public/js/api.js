// API client and shared app state.

export const state = {
  site: { title: "Family Photos", admin: "the admin" }, // from GET /api/site
  me: null,          // { id, name, status, can_upload, is_admin, trust_mode }
  people: [],        // [{ id, name, aliases, n, cover }]
  facets: { places: [], tags: [], decades: [] },
  rev: 0,
  listeners: new Set(),
};

export class ApiError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export async function api(path, { method = "GET", body, headers = {}, raw = false, signal } = {}) {
  const init = { method, headers: { "x-requested-with": "photos", ...headers }, credentials: "same-origin", signal };
  if (body !== undefined) {
    if (body instanceof Blob || body instanceof ArrayBuffer || ArrayBuffer.isView(body)) init.body = body;
    else { init.body = JSON.stringify(body); init.headers["content-type"] = "application/json"; }
  }
  const res = await fetch(path, init);
  if (raw) return res;
  if (!res.ok) {
    let msg = res.statusText;
    try { msg = (await res.json()).error || msg; } catch {}
    if (res.status === 401 && !path.endsWith("/login")) window.dispatchEvent(new CustomEvent("signed-out"));
    throw new ApiError(res.status, msg);
  }
  return res.status === 204 ? null : res.json();
}

export const imgUrl = (key) => `/img/${key}`;
export const thumbUrl = (hash) => `/img/t/${hash}.jpg`;

export async function loadPeople() {
  state.people = await api("/api/people");
  return state.people;
}

export async function loadFacets() {
  state.facets = await api("/api/facets");
  return state.facets;
}

const fold = (s) => String(s || "").normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** People matching a query by name or alias (word prefix). */
export function matchPeople(q) {
  const t = fold(q).trim();
  if (!t) return [];
  return state.people
    .filter((p) => fold(`${p.name} ${p.aliases || ""}`).split(/[^\p{L}\p{N}]+/u).some((w) => w.startsWith(t)) || fold(p.name).startsWith(t))
    .slice(0, 8);
}

export function personName(id) {
  return state.people.find((p) => p.id === id)?.name || `#${id}`;
}

/** Run a chunked admin action until the server says nothing remains. */
export async function untilDone(path, body, onProgress) {
  for (let i = 0; i < 1000; i++) {
    const r = await api(path, { method: "POST", body });
    onProgress?.(r);
    if (!r.remaining) return r;
  }
}
