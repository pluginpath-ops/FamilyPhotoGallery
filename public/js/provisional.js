// Local provisional points tracker + compact "+# pts" floating popup.
// Keeps tagging sprees snappy with zero extra D1 writes; reconciles to the server
// using server `computed_at` so stale 30s cache responses never drop your score backwards.
import { POINTS, weekStart } from "./lib/scoring.js";
import { plural } from "./lib/words.js";

const KEY_PREFIX = "gallery-provisional-pts:";
const SYNC_EVERY_MS = 5 * 60_000; // the server caches the board this long, so asking sooner gets the same answer
let currentUserKey = "anon";
let state = load(currentUserKey);
const listeners = new Set();

function fresh(userKey) {
  return {
    userKey,
    weekStart: weekStart(),
    weekBase: 0,
    allBase: 0,
    pendingEvents: [], // [{ pts, at }]
    streakLen: 0,
    streakBonus: 0,
    muted: false,
    synced: false,
    syncedAt: 0,
  };
}

function load(userKey) {
  try {
    const raw = localStorage.getItem(`${KEY_PREFIX}${userKey}`);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && parsed.weekStart === weekStart()) {
        parsed.pendingEvents = Array.isArray(parsed.pendingEvents) ? parsed.pendingEvents : [];
        return parsed;
      }
    }
  } catch {}
  return fresh(userKey);
}

function save() {
  try { localStorage.setItem(`${KEY_PREFIX}${currentUserKey}`, JSON.stringify(state)); } catch {}
  for (const fn of listeners) try { fn(getScore()); } catch {}
}

export function onScoreChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Bind local provisional state to this browser (by its id, never its name) and apply its muted flag. */
export function setUser({ id = "", muted = false } = {}) {
  const key = id || "anon";
  if (key !== currentUserKey) {
    currentUserKey = key;
    state = load(key);
  }
  state.muted = !!muted;
  save();
}

/** Current displayed score including local pending points not yet reflected by the server. */
export function getScore() {
  if (state.weekStart !== weekStart()) state = fresh(currentUserKey);
  const pending = (state.pendingEvents || []).reduce((sum, ev) => sum + (ev.pts || 0), 0);
  return {
    week: state.weekBase + pending,
    all: state.allBase + pending,
    pending,
    streakLen: state.streakLen,
    streakBonus: state.streakBonus,
    threshold: POINTS.streakThreshold,
    muted: !!state.muted,
    synced: !!state.synced,
  };
}

/** Is the local score older than the server's cache? (Then the menu under the initial may ask for the board.) */
export const needsSync = () => Date.now() - (state.syncedAt || 0) > SYNC_EVERY_MS;

/**
 * Reconcile local provisional score with an authoritative /api/leaderboard response.
 * Uses `data.me` (the caller, matched on the server by browser or group, even if ranked #26+) and only drops pending
 * deltas older than `data.computed_at`, so a cached response never drops your score backwards right after an edit.
 */
export function syncFromBoard(data) {
  if (!data) return;
  const mine = data.me;
  if (mine?.muted) state.muted = true;

  state.weekStart = data.week_start || weekStart();
  if (mine) {
    if (mine.week_points !== undefined) state.weekBase = mine.week_points;
    if (mine.all_points !== undefined) state.allBase = mine.all_points;
    else if (data.range === "all" && mine.points !== undefined) state.allBase = mine.points;
    state.streakLen = mine.streak_len ?? 0;
    state.streakBonus = mine.streak_bonus ?? 0;
  } else if (data.range === "week") {
    state.weekBase = 0;
    state.streakLen = 0;
    state.streakBonus = 0;
  }

  // Only prune pending events that occurred at or before the server's computation timestamp.
  const cutoff = Number(data.computed_at) || Date.now();
  state.pendingEvents = (state.pendingEvents || []).filter((ev) => ev.at > cutoff);
  state.synced = true;
  state.syncedAt = Date.now();
  save();
}

/** Optimistically award local provisional points and show a compact "+# pts" popup near the top-right avatar. */
export function awardPoints(pts, reason = "") {
  const n = Math.floor(Number(pts) || 0);
  if (n <= 0 || state.muted) return;
  if (state.weekStart !== weekStart()) state = fresh(currentUserKey);
  state.pendingEvents.push({ pts: n, at: Date.now() });
  save();
  showPointsPopup(n, reason);
}

/** Floating "+10 pts" pill anchored at bottom-center above the status toast (consistent 2s duration). */
export function showPointsPopup(pts, reason = "") {
  if (state.muted) return;
  // Replace any currently visible popup so rapid edits stack cleanly instead of overlapping.
  document.querySelectorAll(".pts-popup").forEach((n) => n.remove());
  const el = document.createElement("div");
  el.className = "pts-popup";
  el.setAttribute("role", "status");
  el.setAttribute("aria-live", "polite");
  el.setAttribute("popover", "manual");
  el.textContent = `+${plural(pts, "pt")}${reason ? ` · ${reason}` : ""}`;
  document.body.appendChild(el);
  try { el.showPopover?.(); } catch {}
  requestAnimationFrame(() => el.classList.add("show"));
  setTimeout(() => {
    el.classList.remove("show");
    setTimeout(() => { try { el.hidePopover?.(); } catch {} el.remove(); }, 220);
  }, 2000);
}
