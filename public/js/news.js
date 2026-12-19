// "Since your last visit": the dots on Photos (new uploads) and ⓘ (a new changelog entry). Kept in this browser only.
import { LATEST_CHANGE, CHANGELOG_START } from "./lib/changelog-meta.js";

const VISIT_GAP = 30 * 60_000; // a tab quiet for this long starts a new visit
const read = (k) => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } };
const write = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };

// Uploads: { prev: newest photo id when the last visit began… seen, last: newest id seen in this visit, at: last activity }
let visit = read("visit");
/** Call with the newest photo id whenever it's known (boot, reloads, page changes). */
export function noteNewest(latestId) {
  if (!latestId) return;
  const now = Date.now();
  if (!visit) visit = { prev: latestId, last: latestId, at: now, seed: newSeed() }; // first visit: nothing counts as new yet
  else if (now - visit.at > VISIT_GAP) Object.assign(visit, { prev: visit.last, seed: newSeed() }); // a new visit: new = arrived since the last one; a fresh shuffle
  visit.last = Math.max(visit.last || 0, latestId);
  visit.at = now;
  write("visit", visit);
}
/** Photos with an id above this are new since the last visit. */
export const newSince = () => visit?.prev ?? Infinity;
/** You've looked at the new ones (or uploaded them yourself). */
export function caughtUp(latestId) {
  if (!visit) return;
  visit.prev = Math.max(visit.prev, latestId || visit.last);
  write("visit", visit);
}

// Shuffled order: the same all through a visit (so going back finds things where they were), a new one each visit.
const newSeed = () => (Math.random() * 2 ** 32) >>> 0;
let fallbackSeed = newSeed();
export const shuffleSeed = () => visit?.seed ?? fallbackSeed;
export function reshuffle() {
  if (visit) { visit.seed = newSeed(); write("visit", visit); } else fallbackSeed = newSeed();
}

// Changelog: the newest entry this browser has seen. A browser that has never looked counts the newest entry as new.
export const seenChange = () => read("seen-change") ?? CHANGELOG_START;
export const hasNewChange = () => LATEST_CHANGE > seenChange();
export const markChangesSeen = () => write("seen-change", LATEST_CHANGE);
