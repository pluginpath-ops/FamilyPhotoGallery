// API client and shared app state.
import { closeSpelling } from "./lib/names.js";

export const state = {
  site: { title: "Family Photos", admin: "the admin" }, // from GET /api/site
  me: null,          // { id, name, status, can_upload, is_admin, trust_mode }
  people: [],        // [{ id, name, aliases, n, cover }]
  facets: { places: [], tags: [], decades: [] },
  collections: { albums: [], groups: [] }, // albums [{ id, name, n, cover }], people groups [{ id, name, members }]
  rev: 0,
  listeners: new Set(),
};

export class ApiError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const BACKGROUND = /^\/api\/(upload\/|photos\/\d+\/(mid|dupes|faces)$|faces\/(scan|save|regroup)|rev$|changes|export$)/;

/**
 * `keepalive`: the request still goes through if the page is closed or reloaded meanwhile. `quiet`: the caller
 * updates the page from the answer itself, so it isn't followed by the usual check for changes (see poll in app.js).
 */
export async function api(path, { method = "GET", body, headers = {}, raw = false, signal, keepalive = false, quiet = false } = {}) {
  const init = { method, headers: { "x-requested-with": "photos", ...headers }, credentials: "same-origin", signal, keepalive };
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
  // Lets the page refresh what it shows after the user's own actions (see poll in app.js). Background work
  // (uploading files, face scans, duplicate checks, phone-size copies) doesn't count.
  if (method !== "GET" && !quiet && !BACKGROUND.test(path)) window.dispatchEvent(new CustomEvent("changed-here"));
  return res.status === 204 ? null : res.json();
}

export const imgUrl = (key) => `/img/${key}`;
export const thumbUrl = (hash) => `/img/t/${hash}.jpg`;

// People, facets and albums: the server caches each until something changes it (see cachedJson); `fresh` asks it to recompute people.
export async function loadCollections() {
  state.collections = await api("/api/collections");
  return state.collections;
}
export const albumName = (id) => state.collections.albums.find((a) => a.id === Number(id))?.name || "Album";
export const groupName = (id) => state.collections.groups.find((g) => g.id === Number(id))?.name || "Group";
export async function loadPeople({ fresh = false } = {}) {
  state.people = await api(`/api/people${fresh ? "?fresh=1" : ""}`);
  return state.people;
}

export async function loadFacets() {
  state.facets = await api("/api/facets");
  return state.facets;
}
/**
 * After changes (this tab's own, or others' it has just noticed): reload the chips' counts, people and albums, so
 * what's shown is never minutes behind. The server keeps each cached until something changes it, so this is cheap.
 * Returns true if anything was reloaded.
 */
export async function refreshLists({ people = true } = {}) {
  const jobs = [loadFacets(), loadCollections()];
  if (people) jobs.push(loadPeople());
  await Promise.all(jobs);
  return jobs.length > 0;
}
/** A tag or place this browser just used, so it shows in suggestions before the next reload. */
export function noteFacet(kind, v) {
  const list = state.facets?.[kind];
  if (!list || !v) return;
  const hit = list.find((x) => String(x.v).toLowerCase() === String(v).toLowerCase());
  if (hit) hit.n++; else list.push({ v, n: 1 });
}

const fold = (s) => String(s || "").normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** People matching a query by name or alias (word prefix). */
export function matchPeople(q) {
  const t = fold(q).trim();
  if (!t) return [];
  const words = (p) => fold(`${p.name} ${p.aliases || ""}`).split(/[^\p{L}\p{N}]+/u);
  const starts = state.people.filter((p) => words(p).some((w) => w.startsWith(t)) || fold(p.name).startsWith(t));
  // Then near-misses, so a misspelling finds the person instead of creating a second one ("Margret" → Margaret).
  const near = t.length >= 3 && !t.includes(" ") ? state.people.filter((p) => !starts.includes(p) && words(p).some((w) => closeSpelling(w, t))) : [];
  return [...starts, ...near].slice(0, 8);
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
