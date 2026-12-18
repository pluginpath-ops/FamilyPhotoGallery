// Local provisional points tracker + compact "+# pts" floating popup.
// Keeps tagging sprees snappy with zero extra D1 writes; reconciles to the server
// whenever /api/leaderboard is fetched.
import { POINTS, weekStart } from "./lib/scoring.js";

const KEY = "gallery-provisional-pts";
let state = load();
const listeners = new Set();

function load() {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && parsed.weekStart === weekStart()) return parsed;
    }
  } catch {}
  return {
    weekStart: weekStart(),
    weekBase: 0,
    allBase: 0,
    pending: 0,
    streakLen: 0,
    streakBonus: 0,
    muted: false,
    synced: false,
  };
}

function save() {
  try { localStorage.setItem(KEY, JSON.stringify(state)); } catch {}
  for (const fn of listeners) try { fn(getScore()); } catch {}
}

export function onScoreChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Current displayed score including local pending points not yet reflected by the server. */
export function getScore() {
  if (state.weekStart !== weekStart()) state = load();
  return {
    week: state.weekBase + state.pending,
    all: state.allBase + state.pending,
    pending: state.pending,
    streakLen: state.streakLen,
    streakBonus: state.streakBonus,
    threshold: POINTS.streakThreshold,
    muted: !!state.muted,
    synced: !!state.synced,
  };
}

/** Reconcile local provisional score with an authoritative /api/leaderboard response. */
export function syncFromBoard(data, myName) {
  if (!data || !Array.isArray(data.scores)) return;
  const me = (myName || "").trim().toLowerCase();
  const mine = me ? data.scores.find((r) => (r.name || "").trim().toLowerCase() === me) : null;
  state.weekStart = data.week_start || weekStart();
  if (data.range === "week") {
    state.weekBase = mine?.week_points ?? 0;
  } else {
    state.allBase = mine?.points ?? 0;
    if (mine?.week_points !== undefined) state.weekBase = mine.week_points;
  }
  state.streakLen = mine?.streak_len ?? 0;
  state.streakBonus = mine?.streak_bonus ?? 0;
  state.pending = 0;
  state.synced = true;
  save();
}

/** Optimistically award local provisional points and show a compact "+# pts" popup near the top-right avatar. */
export function awardPoints(pts, reason = "") {
  const n = Math.floor(Number(pts) || 0);
  if (n <= 0 || state.muted) return;
  if (state.weekStart !== weekStart()) state = load();
  state.pending += n;
  save();
  showPointsPopup(n, reason);
}

/** Small floating "+10 pts" pill anchored near the top-right user button. */
export function showPointsPopup(pts, reason = "") {
  const btn = document.querySelector("button.me, [data-me-btn], header button:last-of-type");
  const el = document.createElement("div");
  el.className = "pts-popup";
  el.setAttribute("role", "status");
  el.setAttribute("aria-live", "polite");
  el.textContent = `+${pts} pt${pts === 1 ? "" : "s"}${reason ? ` · ${reason}` : ""}`;
  document.body.appendChild(el);
  if (btn) {
    const r = btn.getBoundingClientRect();
    el.style.top = `${Math.max(8, r.bottom + 6)}px`;
    el.style.right = `${Math.max(12, window.innerWidth - r.right)}px`;
  } else {
    el.style.top = "52px";
    el.style.right = "12px";
  }
  requestAnimationFrame(() => el.classList.add("show"));
  setTimeout(() => {
    el.classList.remove("show");
    setTimeout(() => el.remove(), 220);
  }, 1000);
}
