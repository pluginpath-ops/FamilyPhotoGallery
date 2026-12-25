// API client and shared app state.
import { closeSpelling } from "./lib/names.js";
import { nameWords, foldName, matchedName } from "./lib/pnames.js";
import { NO_ONE, NO_ONE_NAME, isNoOneName } from "./lib/noone.js";
import { photoStore } from "./lib/photocache.js";
import { LIST_NAMES, whoIs, readStored, writeStored, clearStored, bootQuery, listsFromBoot } from "./lib/listcache.js";

export const state = {
  site: { title: "Family Photos", admin: "the admin" }, // from GET /api/site
  me: null,          // { id, name, status, can_upload, is_admin, trust_mode }
  people: [],        // [{ id, name, aliases, n, cover }]
  facets: { places: [], tags: [], decades: [] },
  collections: { albums: [], groups: [] },
  family: { links: [], people: [] }, // GET /api/family: links [[id, kind, a, b, subtype, label, start, end]], people [[id, born, died, sex, in_tree]] // albums [{ id, name, n, cover }], people groups [{ id, name, members }]
  rev: 0,            // the rev the photo list on screen is up to date as of (0: none yet)
  bootRev: null,     // the rev /api/boot reported, and the list format it said to expect
  listFormat: null,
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
export async function api(path, { method = "GET", body, headers = {}, raw = false, signal, keepalive = false, quiet = false, tagged = false, tag = null } = {}) {
  if (tag) headers = { ...headers, "if-none-match": tag };
  const init = { method, headers: { "x-requested-with": "photos", ...headers }, credentials: "same-origin", signal, keepalive };
  if (body !== undefined) {
    if (body instanceof Blob || body instanceof ArrayBuffer || ArrayBuffer.isView(body)) init.body = body;
    else { init.body = JSON.stringify(body); init.headers["content-type"] = "application/json"; }
  }
  const res = await fetch(path, init);
  if (raw) return res;
  if (res.status === 304) return { notModified: true }; // `tag` is still the current version
  if (!res.ok) {
    let msg = res.statusText;
    try { msg = (await res.json()).error || msg; } catch {}
    if (res.status === 401 && !path.endsWith("/login")) { forgetLists(); window.dispatchEvent(new CustomEvent("signed-out", { detail: msg })); }
    throw new ApiError(res.status, msg);
  }
  // Lets the page refresh what it shows after the user's own actions (see poll in app.js). Background work
  // (uploading files, face scans, duplicate checks, phone-size copies) doesn't count.
  if (method !== "GET" && !quiet && !BACKGROUND.test(path)) window.dispatchEvent(new CustomEvent("changed-here"));
  if (tagged) return { data: await res.json(), tag: res.headers.get("etag") }; // with the version tag, to ask again with
  return res.status === 204 ? null : res.json();
}

export const imgUrl = (key) => `/img/${key}`;
export const thumbUrl = (hash) => `/img/t/${hash}.jpg`;

// People, facets and albums: the server caches each until something changes it (see cachedJson) and gives each a version
// tag (ETag). This browser keeps the last copy of each, with its tag, in localStorage for the signed-in browser (see
// lib/listcache.js), shows it at once on the next visit, and asks again with the tag: the server answers 304 (nothing
// to send) when nothing changed. The copy is dropped on sign-out and when someone else is signed in.
const storage = () => { try { return window.localStorage; } catch { return null; } };
const held = { who: null, lists: {} }; // what's kept for the signed-in browser: { name: { tag, data } }
/** Save the lists (and who and what this site is) for the next visit. */
export function remember() {
  const s = storage();
  if (s && held.who) writeStored(s, { who: held.who, site: state.site, me: state.me, lists: held.lists, listFormat: state.listFormat });
}
// The photo list itself (lib/photocache.js): in IndexedDB, and the last one used here in memory.
const photoDb = (() => { try { return window.indexedDB ? photoStore(window.indexedDB) : null; } catch { return null; } })();
export const photoCache = { mem: null, db: photoDb };
/** Drop the saved photo list (memory and disk). Resolves when the disk copy is gone (or couldn't be reached). */
export function forgetPhotoList() {
  photoCache.mem = null;
  return (photoDb?.clear() || Promise.resolve()).catch(() => {});
}
/** Drop the saved copies (signing out, or someone else is signed in). */
export function forgetLists() {
  held.who = null; held.lists = {};
  forgetNames();
  state.rev = 0; state.bootRev = null;
  forgetPhotoList();
  const s = storage();
  if (s) {
    clearStored(s);
    try { s.removeItem("alerts-test-address"); s.removeItem("photo-edits-unsent"); } catch {}
  }
  try { window.sessionStorage?.removeItem("fpg-family-pick"); } catch {}
}
/** Put the saved copy (if there is a whole one) into the page's state, so it can be drawn before the server answers. */
export function showStored() {
  const s = storage() && readStored(storage());
  if (!s) return false;
  if (!LIST_NAMES.every((n) => s.lists[n])) { forgetLists(); return false; }
  held.who = s.who; held.lists = s.lists;
  if (s.site) state.site = s.site;
  state.me = s.me;
  if (s.listFormat) state.listFormat = s.listFormat;
  for (const n of LIST_NAMES) state[n] = structuredClone(s.lists[n].data);
  return true;
}
/**
 * GET /api/boot: the site, who this is, and the three lists in one request (sending the tags of the saved copies, so
 * lists that haven't changed aren't sent again). Sets state and the saved copies from the answer.
 */
let settleBoot;
/** Resolves when the first boot request has finished, answered or not (the photo list waits for what it says). */
export const bootSettled = new Promise((r) => { settleBoot = r; });
export let bootDone = false;
export async function bootRequest() {
  try { return await bootRequest1(); } finally { bootDone = true; settleBoot(); }
}
async function bootRequest1() {
  const q = held.who ? bootQuery(held.lists) : "";
  let answer = await api(`/api/boot${q ? `?${q}` : ""}`);
  const who = whoIs(answer.me);
  if (held.who && who !== held.who) { // someone else's copies: drop them (and ask for the lists in full if they were left out)
    forgetLists();
    if (LIST_NAMES.some((n) => answer[n] == null)) answer = await api("/api/boot");
  }
  let { lists, missing } = listsFromBoot(held.lists, answer);
  if (missing.length) { forgetLists(); answer = await api("/api/boot"); ({ lists } = listsFromBoot({}, answer)); }
  state.site = answer.site;
  state.me = answer.me;
  state.bootRev = Number.isInteger(answer.rev) && answer.rev > 0 ? answer.rev : null; // (older servers don't say)
  state.listFormat = answer.list_format ?? null;
  for (const n of LIST_NAMES) state[n] = structuredClone(lists[n].data);
  putNames(); // asked for already, if someone was quick to search
  held.who = who; held.lists = lists;
  remember();
  return answer;
}

// Reload one list; false if the server said it hasn't changed.
/**
 * Trusted browsers and the admin are also sent everyone's full name at birth and other names (/api/people/names): they are put on
 * each person as birth_name and others, so search, the pickers and the name line all see every name. Anyone else is refused
 * and the people just have their display name and "Also known as" names (src/privacy.js).
 * /api/boot leaves them out, so after a plain load they are asked for when a search or a picker is first used (needNames). Kept in
 * memory only, never in localStorage.
 */
let names = null, namesAsked = 0, namesFrom = 0, namesComing = null; // the last answer; requests sent; which of them it came from; needNames' own
const seesNames = () => !!state.me && !state.me.viewer && (state.me.is_admin || state.me.status === "trusted");
function putNames() {
  if (names && seesNames()) for (const p of state.people) { const n = names[p.id]; p.birth_name = n?.birth_name || null; p.others = n?.others || []; }
}
function forgetNames() { names = null; namesFrom = ++namesAsked; } // (an answer still on its way is dropped too)
/** Ask for the names again. The first time they arrive, "people-names" tells an open list of suggestions to look again. */
export async function loadNames() {
  if (!seesNames()) return;
  const mine = ++namesAsked;
  try {
    const answer = await api("/api/people/names");
    if (mine < namesFrom) return; // a later request was answered first
    const first = !names;
    names = answer; namesFrom = mine;
    putNames();
    if (first) window.dispatchEvent(new CustomEvent("people-names"));
  } catch { /* the display names still work */ }
}
/** Make sure the names are here, asking only if they aren't. False if they should be and couldn't be fetched. */
export async function needNames() {
  if (!names && seesNames()) await (namesComing ||= loadNames().finally(() => { namesComing = null; }));
  return !!names || !seesNames();
}
async function loadList(name, path) {
  const have = held.who ? held.lists[name] : null;
  const r = await api(path, { tagged: true, tag: have?.tag });
  if (r.notModified) { if (name === "people") await loadNames(); return false; }
  state[name] = r.data;
  // Save the server's list BEFORE loadNames attaches trusted-only birth/other names, so those are never persisted to localStorage.
  if (held.who && r.tag) { held.lists[name] = { tag: r.tag, data: structuredClone(r.data) }; remember(); }
  if (name === "people") { putNames(); await loadNames(); } // the names already here, until the answer
  return true;
}
export const albumName = (id) => state.collections.albums.find((a) => a.id === Number(id))?.name || "Album";
export const groupName = (id) => state.collections.groups.find((g) => g.id === Number(id))?.name || "Group";
// `fresh` asks the server to recompute people.
export const loadCollections = async () => (await loadList("collections", "/api/collections"), state.collections);
export const loadPeople = async ({ fresh = false } = {}) => (await loadList("people", `/api/people${fresh ? "?fresh=1" : ""}`), state.people);
/** The family tree: every link, and people's life dates. */
export const loadFamily = async () => (state.family = await api("/api/family"));
export const loadFacets = async () => (await loadList("facets", "/api/facets"), state.facets);
/**
 * After changes (this tab's own, or others' it has just noticed) or on coming back to the gallery: ask for the chips'
 * counts, people and albums again, so what's shown is never minutes behind. Each is a 304 unless it changed.
 * Returns true if anything was different.
 */
export async function refreshLists({ people = true } = {}) {
  const jobs = [loadList("facets", "/api/facets"), loadList("collections", "/api/collections")];
  if (people) jobs.push(loadList("people", "/api/people"));
  return (await Promise.all(jobs)).some(Boolean);
}
/** A tag or place this browser just used, so it shows in suggestions before the next reload. */
export function noteFacet(kind, v) {
  const list = state.facets?.[kind];
  if (!list || !v) return;
  const hit = list.find((x) => String(x.v).toLowerCase() === String(v).toLowerCase());
  if (hit) hit.n++; else list.push({ v, n: 1 });
}

const fold = foldName;

/** People matching a query by name or alias (word prefix). Asked with nothing typed yet (a picker just opened), it only sends for the names. */
export function matchPeople(q) {
  needNames();
  const t = fold(q).trim();
  if (!t) return [];
  const words = (p) => nameWords(p); // the display name, the full name at birth, every other name (folded: accents and case ignored)
  const starts = state.people.filter((p) => words(p).some((w) => w.startsWith(t)) || fold(p.name).startsWith(t));
  // Then near-misses, so a misspelling finds the person instead of creating a second one ("Margret" → Margaret).
  const near = t.length >= 3 && !t.includes(" ") ? state.people.filter((p) => !starts.includes(p) && words(p).some((w) => closeSpelling(w, t))) : [];
  return [...starts, ...near].slice(0, 8);
}

/** The small hint after a person's name in a picker or search result: the other name the query matched, else their Also known as names. */
export const nameHint = (p, q) => matchedName(p, q) || p.aliases || null;

/**
 * What every people picker offers for `q`: [{ id, label, hint }], without the people already chosen (`without`: their ids).
 * With `create`, someone nobody here is called gets "Add “Zoe” as a new person" last ({ create: "Zoe", label }); accents and case
 * don't make a new name, as in search. `hint(person, q)` is the grey text after a name (the photo count, say).
 */
export function personSuggestions(q, { without = [], create = false, hint = nameHint } = {}) {
  const have = new Set(without), name = String(q).trim().replace(/\s+/g, " ");
  const out = matchPeople(q).filter((p) => !have.has(p.id)).map((p) => ({ id: p.id, label: p.name, hint: hint(p, q) }));
  if (create && name && !isNoOneName(name) && !state.people.some((p) => fold(p.name) === fold(name))) out.push({ create: name, label: `Add “${name}” as a new person` });
  return out;
}

export function personName(id) {
  if (id === NO_ONE) return NO_ONE_NAME; // the built-in entry: never in the people list (public/js/lib/noone.js)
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
