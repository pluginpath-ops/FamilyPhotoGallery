// The whole photo list (the unfiltered gallery), kept in this browser (IndexedDB) so a visit doesn't download it again:
// the page asks the server only what changed since the version held (GET /api/changes) and applies that.
// It's private to this browser and to whoever is signed in: it is tagged with who it was kept for and dropped when that
// differs, on sign-out, when the server says the list's format changed, and when it's too old or damaged to trust.
// Pure helpers plus a small store over an IDBFactory (`idb` is passed in so tests can fake it); every failure means
// "no copy", never an error: the page then fetches the list as before.
export const DB_NAME = "photos.list";
export const CACHE_VERSION = 1; // this file's own format: bump when what's stored here changes shape
export const MAX_AGE = 30 * 864e5; // not fetched whole for this long: fetch it all again (catching up with changes never removes the doubt)
export const CHANGES_LIMIT = 500; // the server sends at most this many changed photos at a time

/** Is this a usable copy? { who, format, rev, at, rows }, `at` being when the whole list was last fetched from the server with rows an array of compact rows (arrays). */
export function validEntry(e) {
  return !!e && typeof e === "object" && e.v === CACHE_VERSION && typeof e.who === "string" && !!e.who
    && Number.isInteger(e.rev) && e.rev > 0 && Number.isFinite(e.at) && Array.isArray(e.rows)
    && e.rows.every((r) => Array.isArray(r) && Number.isInteger(r[0]));
}

/**
 * What to do with a held copy. `bootRev`: the rev the server gave at boot (or null if not known yet).
 * "current": nothing to ask. "changes": ask /api/changes?since=<its rev>. "full": ignore it and fetch the list.
 */
export function planFor(entry, { who, format, bootRev = null, now = Date.now() }) {
  if (!validEntry(entry) || entry.who !== who || entry.format !== format) return "full";
  if (now - entry.at > MAX_AGE || entry.at > now + 864e5) return "full";
  if (bootRev !== null && bootRev !== undefined) {
    if (bootRev < entry.rev) return "full"; // the server is behind the copy (restored database?)
    if (bootRev === entry.rev) return "current";
  }
  return "changes";
}

/** Can this /api/changes answer bring a copy at `rev` up to date? If not, fetch the whole list. */
export function changesCover(rev, answer) {
  if (!answer || !Array.isArray(answer.photos) || !Number.isInteger(answer.rev)) return false;
  if (answer.rev < rev) return false;
  if (answer.photos.length >= CHANGES_LIMIT) return false; // there may be more than it sent
  if (Number(answer.floor) > rev) return false; // a photo was permanently deleted since: no row says so
  return answer.photos.every((r) => Array.isArray(r) && Number.isInteger(r[0]));
}

/**
 * Filters that ask only about each photo itself (its own details, tags, people and votes). A list with nothing else can be
 * brought up to date from the photos that changed: ask which of those it has now (`ids=`), and leave the rest alone. Any other
 * filter (an album, a group, a search, "near this photo"…) can change without the photo changing, so that list is asked for whole.
 */
const OWN_FILTERS = new Set(["person", "pmode", "tag", "place", "decade", "when", "starred", "down", "batch", "needs"]);
export const CATCH_UP_LIMIT = 100; // the most `ids` the server takes
export const canCatchUp = (query, ids) => ids.length <= CATCH_UP_LIMIT
  && [...new URLSearchParams(query)].every(([k, v]) => !v || k === "sort" || OWN_FILTERS.has(k) || (k === "with" && v !== "noface"));
/** What the answer for `ids` means for the list: its rows, and a "gone" row (flag 4) for each of them that isn't in it. */
export function rowsFor(ids, answer, FLAGS = 7, TRASHED = 4) {
  const has = new Set(answer.map((r) => r[0]));
  const gone = (id) => { const r = [id]; r[FLAGS] = TRASHED; return r; };
  return [...answer, ...ids.filter((id) => !has.has(id)).map(gone)];
}

/** The list with `changed` rows applied: new and edited photos replace or join, trashed ones (flag 4) leave. A new array. */
export function applyChanges(rows, changed, FLAGS = 7, TRASHED = 4) {
  const byId = new Map(rows.map((r) => [r[0], r]));
  for (const c of changed) {
    if (c[FLAGS] & TRASHED) byId.delete(c[0]);
    else byId.set(c[0], c);
  }
  return [...byId.values()];
}

/** The store. open() resolves to null where IndexedDB isn't usable (private modes, blocked, old browsers). */
/** What to write to disk for the copy in use: needs who and the list format (`format` is what boot said, when the copy was made before it did). Null when not savable. */
export function recordToSave(e, format) {
  if (!e?.who) return null;
  const f = e.format || format || 0;
  if (!f) return null;
  return { who: e.who, format: f, rev: e.rev, at: e.at, rows: e.rows };
}

export function photoStore(idb) {
  let dbp = null;
  const open = () => dbp ||= new Promise((resolve) => {
    try {
      const rq = idb.open(DB_NAME, 1);
      rq.onupgradeneeded = () => { try { rq.result.createObjectStore("lists"); } catch {} };
      rq.onsuccess = () => resolve(rq.result);
      rq.onerror = rq.onblocked = () => resolve(null);
    } catch { resolve(null); }
  });
  const run = async (mode, fn) => {
    const db = await open();
    if (!db) return undefined;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction("lists", mode);
        const rq = fn(tx.objectStore("lists"));
        tx.oncomplete = () => resolve(rq?.result);
        tx.onerror = tx.onabort = () => resolve(undefined);
      } catch { resolve(undefined); }
    });
  };
  return {
    /** The held copy, or null. The rows are kept as one JSON string (much faster to read back than 50,000 small arrays). */
    async read() {
      const raw = await run("readonly", (s) => s.get("all"));
      if (typeof raw !== "string") return null;
      try { const e = JSON.parse(raw); return validEntry(e) ? e : null; } catch { return null; }
    },
    async write(entry) {
      let raw;
      try { raw = JSON.stringify({ ...entry, v: CACHE_VERSION }); } catch { return false; }
      await run("readwrite", (s) => s.put(raw, "all"));
      return true;
    },
    async clear() { await run("readwrite", (s) => s.delete("all")); },
  };
}
