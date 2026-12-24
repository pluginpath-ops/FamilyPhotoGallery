// Saving a photo's details: changes typed into the details panel (date, place, caption, people, tags…) wait a few
// seconds and then go to the server together, as one request per photo. Every change starts the wait again, so a
// burst of typing or of names added is one save. While a dialog is open (naming a face, say) the countdown pauses, and
// starts again from the top when the dialog closes. They're sent at once when the panel closes, another photo is
// opened, the page is hidden or closed, or the countdown is tapped.
//
// Until the server has them they're kept in this browser's storage too (the "journal"), so a closed tab, a crash or
// a dropped connection doesn't lose them: the next visit sends what's left.
//
// Undo (the save pill, savepill.js): while changes wait, Undo drops them. For a few seconds after a save, and after a
// one-tap action that saved at once (accepting a face, dismissing one, adding to an album, asking), Undo takes back
// exactly that: this browser's own edits through POST /api/edits/undo, or the action's own reverse.
import { api, state } from "./api.js";
import { toast } from "./ui.js";
import { mergeChange, combine, isEmpty, countChanges, itemKey } from "./lib/pending.js";
import { plural } from "./lib/words.js";

export const DELAY = 10000; // ms after the last change
const SAVED_MS = 2200;      // how long "Saved" shows when there's nothing to undo
const UNDO_MS = 10000;      // how long Undo is offered after a save or a one-tap action
const UNDONE_MS = 2000;     // how long "Undone" shows
const RETRY_MS = 15000;     // after a dropped connection
const JOURNAL = "photo-edits-unsent";
const DAY = 86400000;

/**
 * id -> { pending, inflight: { changes, keepalive } | null, deadline, error, timer, retry, again, savedAt: { key: ms },
 *         offer, linked, undone, undoing }
 * offer: what Undo would take back now: { kind: "saved" | "action", label, icon, edits: [edit ids], people, run, until }.
 * linked: faces named here whose person is still waiting to be added to the photo ({ person, edits }), so dropping or
 * undoing that change takes the name back too.
 */
const queues = new Map();
const savedHandlers = [], statusHandlers = [];
let ticker = null;
let held = 0; // dialogs open: no countdown runs while there are any

function q(id) {
  let x = queues.get(id);
  if (!x) queues.set(id, (x = { id, pending: {}, inflight: null, deadline: 0, error: null, savedAt: {}, offer: null, linked: [], undone: 0, undoing: false }));
  return x;
}

/**
 * fn(id, answer, changes, { leftover }): after a save went through (answer from POST /api/photos/:id/edit), or was
 * refused (answer null). `leftover`: changes from a previous visit, sent as this page loaded.
 */
export const onSaved = (fn) => savedHandlers.push(fn);
/** fn(id): something about that photo's saving changed (countdown, saving, saved, failed). */
export const onStatus = (fn) => statusHandlers.push(fn);
const notify = (id) => statusHandlers.forEach((fn) => fn(id));

/** Everything not yet saved for a photo (being sent, and waiting), as one set of changes. */
export function pendingFor(id) {
  const x = queues.get(id);
  return x ? combine(x.inflight?.changes, x.pending) : {};
}
/** Whether a field's change is on its way to the server right now. */
export const isSending = (id, key) => !!queues.get(id)?.inflight && key in queues.get(id).inflight.changes;

/**
 * One field's state, for the status next to its label: { state: "counting", left } (seconds), "saving", "error",
 * "saved" (for a moment after it was saved), or null.
 */
export function fieldStatus(id, key) {
  const x = queues.get(id);
  if (!x) return null;
  if (key in x.pending) return x.error ? { state: "error", message: x.error } : { state: "counting", left: Math.max(1, Math.ceil((x.deadline === Infinity ? x.paused : x.deadline - Date.now()) / 1000)) };
  if (x.inflight && key in x.inflight.changes) return { state: "saving" };
  const at = x.savedAt[key];
  if (at && Date.now() - at < SAVED_MS) return { state: "saved", left: SAVED_MS - (Date.now() - at) };
  return null;
}
/** Show "Saved" on a field for a moment (for changes saved some other way, such as naming a face). */
export function markSaved(id, key) { q(id).savedAt[key] = Date.now(); notify(id); }

/** Queue a change ({ value } or { add, remove }) to one field. The countdown starts again, and Undo now means this. */
export function queueEdit(id, field, change) {
  const x = q(id);
  x.pending = mergeChange(x.pending, field, change);
  x.offer = null;
  restart(x);
}

/** Forget a field's waiting change (it's back to what's saved, or Escape). */
export function dropField(id, field) {
  const x = queues.get(id);
  if (!x || !(field in x.pending)) return;
  const { [field]: _, ...rest } = x.pending;
  x.pending = rest;
  restart(x);
}

function restart(x) {
  clearTimeout(x.timer);
  clearTimeout(x.retry);
  x.error = null;
  x.undone = 0;
  writeJournal(x);
  if (isEmpty(x.pending)) x.deadline = 0;
  else if (held) { x.deadline = Infinity; x.paused = DELAY; } // counts down once the dialog closes
  else {
    x.deadline = Date.now() + DELAY;
    x.timer = setTimeout(() => flush(x.id), DELAY);
    tick();
  }
  notify(x.id);
}

// The countdown on screen: repaint each photo with a countdown when its number changes.
function tick() {
  if (ticker) return;
  const shown = new Map();
  ticker = setInterval(() => {
    let any = false;
    for (const x of queues.values()) {
      if (!x.deadline || x.deadline === Infinity) continue;
      any = true;
      const left = Math.ceil((x.deadline - Date.now()) / 1000);
      if (shown.get(x.id) !== left) { shown.set(x.id, left); notify(x.id); }
    }
    if (!any) { clearInterval(ticker); ticker = null; }
  }, 200);
}

/**
 * Send a photo's waiting changes now. Resolves with the server's answer, or null if nothing was sent or it failed.
 * `keepalive`: the page may be going away (the request outlives it). `note`: a toast to show once they're saved
 * (moving on to another photo, closing it), only if there was something to save.
 */
export async function flush(id, { keepalive = false, leftover = false, note = null } = {}) {
  const x = queues.get(id);
  if (!x) return null;
  // Nothing more waiting, but a save is on its way: it says so when it's done.
  if (note && x.inflight && isEmpty(x.pending)) { x.inflight.note = note; return x.inflight.promise; }
  // One request per photo at a time; whatever came in meanwhile goes straight after it.
  while (x.inflight) {
    if (keepalive) { x.again = true; return null; } // the journal still has it if the page goes away first
    await x.inflight.promise;
  }
  if (isEmpty(x.pending)) return null;
  clearTimeout(x.timer);
  clearTimeout(x.retry);
  const changes = x.pending;
  x.pending = {};
  x.deadline = 0;
  x.error = null;
  x.inflight = { changes, keepalive, note };
  x.inflight.promise = send(x, changes, { keepalive, leftover });
  writeJournal(x);
  notify(id);
  return x.inflight.promise;
}

async function send(x, changes, { keepalive, leftover }) {
  const id = x.id, sending = x.inflight;
  let r = null;
  try {
    r = await api(`/api/photos/${id}/edit?since=${state.rev || 0}`, { method: "POST", body: changes, keepalive, quiet: true });
  } catch (e) {
    x.inflight = null;
    // The server refused it (a mistake in it, or the photo has gone): it won't go through by trying again.
    if (e.status && e.status < 500 && ![401, 408, 429].includes(e.status)) {
      writeJournal(x);
      toast(`${leftover ? "A change you made last time" : "Your change"} to photo #${id} couldn't be saved: ${e.message}`, { error: true, ms: 8000 });
      notify(id);
      for (const fn of savedHandlers) fn(id, null, changes, { leftover });
      return null;
    }
    // No connection, a server hiccup, or signed out: keep it, and try again.
    x.pending = combine(changes, x.pending);
    x.error = e.status ? e.message : "No connection";
    writeJournal(x);
    if (e.status !== 401) x.retry = setTimeout(() => flush(id), RETRY_MS);
    if (sending?.note) toast("Your changes couldn't be saved yet. They're kept on this device and will be tried again.", { error: true, ms: 6000 });
    notify(id);
    return null;
  }
  if (sending?.cancelled) return null;
  x.inflight = null;
  const now = Date.now();
  for (const k of Object.keys(changes)) x.savedAt[k] = now;
  if (!leftover) offerSaved(x, r, changes);
  writeJournal(x);
  for (const fn of savedHandlers) {
    try { fn(id, r, changes, { leftover }); } catch (e) { console.error(e); }
  }
  notify(id);
  if (sending?.note) toast(sending.note);
  setTimeout(() => notify(id), Math.max(SAVED_MS, x.offer ? x.offer.until - Date.now() : 0) + 50); // "Saved" fades
  if (x.again) { x.again = false; if (!isEmpty(x.pending)) flush(id); }
  return r;
}

/**
 * A save went through: Undo now takes it back (with the names of faces whose person it added), unless a one-tap action
 * is still offering its own Undo. Then a face's tag that just landed goes into that action's Undo instead.
 */
function offerSaved(x, r, changes) {
  const now = Date.now();
  const added = new Set((changes.people?.add || []).filter(Number.isInteger));
  const landed = x.linked.filter((l) => added.has(l.person));
  x.linked = x.linked.filter((l) => !landed.includes(l));
  const live = x.offer?.kind === "action" && x.offer.until > now ? x.offer : null;
  if (live) {
    if (landed.some((l) => l.offer === live) && r?.mine?.people) live.edits.push(r.mine.people);
    return;
  }
  const edits = [...Object.values(r?.mine || {}), ...landed.flatMap((l) => l.edits)];
  x.offer = { kind: "saved", edits, until: now + (edits.length ? UNDO_MS : SAVED_MS) };
}

/**
 * After a one-tap action that saved at once, offer Undo for it in the pill: `label` says what happened ("Named
 * Clover"), `edits` are this browser's edits to take back, `people` the people the action queued for the photo (taken
 * off again if they're still waiting), `run` anything else to do to reverse it (take the photo out of an album…).
 */
export function offerUndo(id, { label, icon = null, edits = [], people = [], run = null }) {
  const x = q(id);
  const o = { kind: "action", label, icon, edits: [...edits], people, run, until: Date.now() + UNDO_MS };
  x.offer = o;
  x.undone = 0;
  for (const person of people) x.linked.push({ person, edits: [...edits], offer: o });
  notify(id);
  setTimeout(() => notify(id), UNDO_MS + 50);
}

const waitingToAdd = (x, person) => (x.pending.people?.add || []).some((p) => itemKey("people", p) === itemKey("people", person));

/**
 * What the save pill shows for a photo: null (nothing), or { state } with
 *  - "counting": { n, left (seconds), paused } — changes waiting; Undo drops them, Save now sends them;
 *  - "saving"; "error": { message } — not saved, Retry;
 *  - "offer": { label, icon } — a one-tap action just happened; Undo reverses it;
 *  - "saved": { undo } — saved a moment ago (Undo if there's something to take back);
 *  - "undoing", "undone".
 */
export function pillState(id) {
  const x = queues.get(id);
  if (!x) return null;
  const now = Date.now();
  if (x.undoing) return { state: "undoing" };
  const n = countChanges(x.pending);
  if (n && x.error) return { state: "error", message: x.error, n };
  const offer = x.offer && x.offer.until > now ? x.offer : null;
  if (offer?.kind === "action") return { state: "offer", label: offer.label, icon: offer.icon };
  if (n) {
    const paused = x.deadline === Infinity;
    return { state: "counting", n, paused, left: Math.max(1, Math.ceil((paused ? x.paused : x.deadline - now) / 1000)) };
  }
  if (x.inflight) return { state: "saving" };
  if (offer) return { state: "saved", undo: offer.edits.length > 0 };
  if (now - x.undone < UNDONE_MS) return { state: "undone" };
  return null;
}

const takeBack = (ids) => (ids.length ? api("/api/edits/undo", { method: "POST", body: { ids }, quiet: true }) : null);

/**
 * The pill's Undo, for whatever it shows now. Resolves { server } (whether anything changed on the server, so the photo
 * should be loaded again) or null if there was nothing to undo or it failed (said in a toast).
 */
export async function undo(id) {
  const x = queues.get(id);
  const s = pillState(id);
  if (!x || !s || !["counting", "error", "offer", "saved"].includes(s.state)) return null;
  clearTimeout(x.timer);
  clearTimeout(x.retry);
  x.undoing = true;
  notify(id);
  let server = false;
  try {
    if (s.state === "counting" || s.state === "error") {
      // Stop any pending timer/autosave immediately so it cannot race with Undo.
      const faces = x.linked.filter((l) => waitingToAdd(x, l.person));
      x.linked = x.linked.filter((l) => !faces.includes(l));
      x.pending = {};
      x.deadline = 0;
      x.error = null;
      writeJournal(x);
      if (x.inflight) x.inflight.cancelled = true;
      await takeBack(faces.flatMap((l) => l.edits));
      server = faces.length > 0;
    } else if (s.state === "offer") {
      if (x.inflight) await x.inflight.promise; // its tag may be on its way: take it back once it has landed
      const o = x.offer;
      await o.run?.();
      await takeBack(o.edits);
      server = true;
      x.linked = x.linked.filter((l) => l.offer !== o);
      let left = x.pending;
      for (const p of o.people || []) if (waitingToAdd({ pending: left }, p)) left = mergeChange(left, "people", { remove: [p] });
      if (left !== x.pending) { x.pending = left; restart(x); }
    } else {
      await takeBack(x.offer.edits);
      server = true;
    }
    x.offer = null;
    x.undone = Date.now();
    setTimeout(() => notify(id), UNDONE_MS + 50);
    return { server };
  } catch (e) {
    x.offer = null;
    toast(`Couldn't undo: ${e.message}`, { error: true, ms: 6000 });
    return server ? { server } : null;
  } finally {
    x.undoing = false;
    notify(id);
  }
}

/** Send every photo's waiting changes now (signing out, the page being hidden or closed). */
export function flushAll(opts) {
  return Promise.all([...queues.keys()].map((id) => flush(id, opts)));
}

// ---------- the journal ----------
function readJournal() {
  try { return JSON.parse(localStorage.getItem(JOURNAL) || "{}") || {}; } catch { return {}; }
}
function writeJournal(x) {
  try {
    const j = readJournal();
    const c = combine(x.inflight?.changes, x.pending);
    if (isEmpty(c)) { if (!j[x.id]?.by || j[x.id].by === state.me?.id) delete j[x.id]; }
    // Sent as the page went away: it probably arrived, but the answer never came back to clear it.
    // `by`: the browser (device) that made them, so they're only ever sent as that browser's (see sendLeftovers).
    else j[x.id] = { c, at: Date.now(), sent: x.inflight?.keepalive && isEmpty(x.pending) ? Date.now() : null, by: state.me?.id ?? null };
    if (Object.keys(j).length) localStorage.setItem(JOURNAL, JSON.stringify(j)); else localStorage.removeItem(JOURNAL);
  } catch {}
}

/**
 * On page load: send the changes a previous visit didn't get to save (closed mid-countdown, or offline), and say so.
 * Ones sent as that page closed are sent again, which changes nothing if they arrived (unless that was over a day ago:
 * then they surely arrived, and someone may have changed the photo since).
 */
export async function sendLeftovers() {
  if (!state.me || state.me.viewer) return;
  const j = readJournal();
  let saved = 0;
  for (const [key, e] of Object.entries(j)) {
    const id = Number(key);
    if (!Number.isInteger(id) || !e?.c || (e.sent && Date.now() - e.sent > DAY)) { delete j[key]; continue; }
    // Someone else's, left when they were signed out on this computer: kept for when they sign in again, never sent as yours.
    if (e.by && e.by !== state.me.id) continue;
    const x = q(id);
    x.pending = combine(e.c, x.pending);
  }
  try { localStorage.setItem(JOURNAL, JSON.stringify(j)); } catch {}
  for (const x of [...queues.values()]) {
    if (isEmpty(x.pending)) continue;
    const c = x.pending;
    const r = await flush(x.id, { leftover: true });
    if (r?.edits) saved += countChanges(c);
  }
  if (saved) toast(`Saved ${plural(saved, "change")} from last time`);
}

// A dialog opened (naming a face…): pause every countdown. When the last one closes, each starts again from the top.
window.addEventListener("dialog-opened", () => {
  held++;
  for (const x of queues.values()) {
    if (!x.deadline || x.deadline === Infinity) continue;
    clearTimeout(x.timer);
    x.paused = Math.max(1000, x.deadline - Date.now());
    x.deadline = Infinity;
    notify(x.id);
  }
});
window.addEventListener("dialog-closed", () => {
  held = Math.max(0, held - 1);
  if (held) return;
  for (const x of queues.values()) if (x.deadline === Infinity) restart(x);
});

// The page is being hidden (another app, another tab, the phone locked) or closed: send what's waiting now.
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") flushAll({ keepalive: true }); });
window.addEventListener("pagehide", () => flushAll({ keepalive: true }));
window.addEventListener("online", () => { for (const x of queues.values()) if (x.error) flush(x.id); });
