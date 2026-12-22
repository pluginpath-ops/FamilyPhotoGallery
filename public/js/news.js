// What this person has already seen, for the dots (lib/marks.js): the new photos, the questions, What's new, and the week's points. For
// someone signed in it is kept on the server (state.me.seen, .fresh and .new_questions, src/seen.js), so looking on one device clears the dot on the others.
// A view-only visitor has no record there: theirs is in this browser, which also keeps the shuffle for the visit.
import { api, state, remember } from "./api.js";
import { LATEST_CHANGE, CHANGELOG_START } from "./lib/changelog-meta.js";

const VISIT_GAP = 30 * 60_000; // a tab quiet for this long starts a new visit
const read = (k) => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } };
const write = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };
const member = () => !!state.me && !state.me.viewer;
const changed = () => window.dispatchEvent(new CustomEvent("news-changed"));

// This browser's own: { prev: the newest photo id when the new photos were last looked at, looked: when that was, last: the
// newest id known, at: last activity, seed: the shuffle }. Only looking moves `prev`: coming back another day doesn't, or photos
// nobody looked at would stop being new.
let visit = read("visit");
/** Call with the newest photo id whenever it's known (boot, reloads, page changes). */
export function noteNewest(latestId) {
  if (!latestId) return;
  const now = Date.now();
  if (!visit) visit = { prev: latestId, last: latestId, at: now, looked: now, seed: newSeed() }; // first visit: nothing counts as new yet
  else if (now - visit.at > VISIT_GAP) visit.seed = newSeed(); // a new visit: a fresh shuffle
  visit.last = Math.max(visit.last || 0, latestId);
  visit.at = now;
  write("visit", visit);
}
/** Photos with an id above this (that someone else added) are new since you last looked. */
export const newSince = () => (member() ? state.me.seen?.photo_id : null) ?? visit?.prev ?? Infinity;
/** When you last looked (a Date), or null when that isn't known. */
export function lastLooked() {
  const at = member() ? state.me.seen?.photo_at && `${state.me.seen.photo_at.replace(" ", "T")}Z` : visit?.looked;
  return at ? new Date(at) : null;
}

let lookedTo = 0, askedTo = 0; // how far this tab has looked (photos, questions), so an answer the server worked out earlier can't bring the dot back
/** The new photos up to `newest` are on the screen: they've been looked at. */
export function caughtUp(newest) {
  if (!Number.isInteger(newest)) return;
  if (visit) { visit.prev = Math.max(visit.prev, newest); visit.looked = Date.now(); write("visit", visit); }
  if (member()) {
    lookedTo = Math.max(lookedTo, newest);
    state.me.fresh = 0;
    state.me.seen = { ...state.me.seen, photo_id: Math.max(state.me.seen?.photo_id || 0, newest), photo_at: new Date().toISOString().slice(0, 19).replace("T", " ") };
    tell({ photo_id: newest });
  }
  changed();
}

/** The questions up to `newest` are on the screen, at the top of Needs info: they've been seen. */
export function caughtUpOnQuestions(newest) {
  if (!member() || !Number.isInteger(newest) || newest <= Math.max(askedTo, state.me.seen?.question_id ?? -1)) return;
  askedTo = newest;
  state.me.new_questions = 0;
  state.me.seen = { ...state.me.seen, question_id: newest };
  tell({ question_id: newest });
  changed();
}

/** Tell the server something was seen; its answer (the marks, and how many photos are new now) is what the dots then show. */
async function tell(marks) {
  try { take(await api("/api/seen", { method: "POST", body: marks, quiet: true })); } catch { /* the dot comes back on the next visit, and can be cleared then */ }
}
function take(r) {
  if (!member() || !r || (r.seen?.photo_id || 0) < lookedTo || (r.seen?.question_id || 0) < askedTo) return; // (an answer from before this tab looked)
  state.me.seen = r.seen; state.me.fresh = r.fresh; state.me.new_questions = r.new_questions; state.me.answered = r.answered;
  remember();
  changed();
}
/** Ask again: another device may have looked, or photos, questions or answers have arrived. */
export async function refreshSeen() {
  if (!member()) return;
  try { take(await api("/api/seen", { quiet: true })); } catch { /* what's shown stays */ }
}
/** After the boot answer. The first time a person has no marks on the server, the ones this browser kept are sent, so nobody's dots start over. */
export function settleSeen(latestId) {
  if (!member()) return;
  if (state.me.seen?.photo_id == null) tell({ photo_id: Math.min(visit?.prev ?? latestId ?? 0, latestId ?? 0), change_id: read("seen-change") ?? CHANGELOG_START, kept: true });
  else if (lookedTo > state.me.seen.photo_id) caughtUp(lookedTo);
}

// Shuffled order: the same all through a visit (so going back finds things where they were), a new one each visit.
const newSeed = () => (Math.random() * 2 ** 32) >>> 0;
let fallbackSeed = newSeed();
export const shuffleSeed = () => visit?.seed ?? fallbackSeed;
export function reshuffle() {
  if (visit) { visit.seed = newSeed(); write("visit", visit); } else fallbackSeed = newSeed();
}

// What's new: the newest entry seen. Someone who has never looked counts the newest entry as new.
export const seenChange = () => Math.max((member() && state.me.seen?.change_id) || 0, read("seen-change") || 0) || CHANGELOG_START;
export const hasNewChange = () => LATEST_CHANGE > seenChange();
export function markChangesSeen() {
  if (!hasNewChange()) return;
  write("seen-change", LATEST_CHANGE);
  if (member()) { state.me.seen = { ...state.me.seen, change_id: LATEST_CHANGE }; tell({ change_id: LATEST_CHANGE }); }
  changed();
}

// Points: the week (its Monday) in which the menu was last opened with a streak at risk.
export const seenPointsWeek = () => state.me?.seen?.points_week || null;
export function markPointsSeen(week) {
  if (!member()) return;
  state.me.seen = { ...state.me.seen, points_week: week };
  tell({ points_week: week });
  changed();
}
