// "Since your last visit": the dots on Photos (new uploads) and ⓘ (a new changelog entry). Kept in this browser only.
import { LATEST_CHANGE, CHANGELOG_START } from "./changelog.js";

const VISIT_GAP = 30 * 60_000; // a tab quiet for this long starts a new visit
const read = (k) => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } };
const write = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };

// Uploads: { prev: newest photo id when the last visit began… seen, last: newest id seen in this visit, at: last activity }
let visit = read("visit");
/** Call with the newest photo id whenever it's known (boot, reloads, page changes). */
export function noteNewest(latestId) {
  if (!latestId) return;
  const now = Date.now();
  if (!visit) visit = { prev: latestId, last: latestId, at: now }; // first visit: nothing counts as new yet
  else if (now - visit.at > VISIT_GAP) visit.prev = visit.last;   // a new visit: new = arrived since the last one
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

// Changelog: the newest entry this browser has seen. A browser that has never looked counts the newest entry as new.
export const seenChange = () => read("seen-change") ?? CHANGELOG_START;
export const hasNewChange = () => LATEST_CHANGE > seenChange();
export const markChangesSeen = () => write("seen-change", LATEST_CHANGE);
