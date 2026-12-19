// Pure gamification scoring rules shared by the Worker and the browser.
// 2x point scale so confirmations stay at a clean 1 pt.

export const POINTS = Object.freeze({
  confirm: 1,            // Confirm/reject a face suggestion or "Looks right ✓"
  detail: 6,             // Date or location (or caption/tags) added where there was none
  correct: 1,            // Date, place, caption or tags changed where there already was one (same as a vouch)
  name: 10,              // Face named OR manual person tag/pin
  answer: 20,            // Answering another person's question
  story: 20,             // Published story (live, not deleted)
  album: 20,             // Album with a caption/about story (live)
  firstPhoto: 100,       // First photo linked to a photo-less person in the system
  agePerDecade: 10,      // +10 pts per full decade old an uploaded photo is
  bountyMultiplier: 2,   // Multiplier for edits/names/answers on photos in an is_bounty album
  confirmCapPerDay: 50,  // Max confirmation/vouch points earned per person per day
  streakThreshold: 100,  // Weekly points needed to qualify for a streak
  streakStep: 20,        // Bonus added per consecutive week after week 1
  streakCap: 60,         // Max weekly streak bonus (20 -> 40 -> 60)
});

/**
 * Weeks start on Monday at 08:00 UTC: about 3 am in New York (4 am in summer), so a US family's Sunday evening still
 * counts in its own week. A week is named by its Monday, YYYY-MM-DD.
 */
export const WEEK_HOUR_UTC = 8;
/** The SQL time a week named `monday` starts at ("2026-12-21 08:00:00"), for comparing with stored UTC times. */
export const weekStartSql = (monday) => `${monday} ${String(WEEK_HOUR_UTC).padStart(2, "0")}:00:00`;
/** The same in SQL: the week a stored UTC time falls in (SQLite's 'weekday 0' moves to the next Sunday, or stays on one). */
export const weekOfSql = (col) => `date(${col}, '-${WEEK_HOUR_UTC} hours', 'weekday 0', '-6 days')`;

/** The week (its Monday, YYYY-MM-DD) a Date or stored UTC time falls in. */
export function weekStart(input = new Date()) {
  const d = input instanceof Date ? new Date(input.getTime()) : parseUtc(input);
  d.setUTCHours(d.getUTCHours() - WEEK_HOUR_UTC);
  const day = d.getUTCDay(); // 0=Sun .. 6=Sat
  const diff = day === 0 ? -6 : 1 - day;
  d.setUTCHours(0, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() + diff);
  return d.toISOString().slice(0, 10);
}

/** Add whole weeks (positive or negative) to an ISO Monday YYYY-MM-DD string. */
export function addWeeks(mondayStr, n) {
  const d = new Date(`${mondayStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n * 7);
  return d.toISOString().slice(0, 10);
}

/** Parse SQLite 'YYYY-MM-DD HH:MM:SS' or ISO string as UTC Date. */
export function parseUtc(s) {
  if (!s) return new Date(0);
  const str = String(s).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) return new Date(`${str}T00:00:00Z`);
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(str)) return new Date(`${str.replace(" ", "T")}Z`);
  return new Date(str);
}

/**
 * Age bounty for an uploaded photo, awarded to the uploader once dated.
 * Formula: floor((currentYear - photoYear) / 10) * POINTS.agePerDecade.
 * Returns 0 if undated, future, or < 10 years old.
 */
export function ageBonus(dateFrom, refYear = new Date().getUTCFullYear(), perDecade = POINTS.agePerDecade) {
  if (!dateFrom || !(perDecade > 0)) return 0;
  const m = /^(\d{4})/.exec(String(dateFrom));
  if (!m) return 0;
  const photoYear = Number(m[1]);
  if (!Number.isFinite(photoYear) || photoYear <= 1000 || photoYear > refYear) return 0;
  const decades = Math.floor((refYear - photoYear) / 10);
  return Math.max(0, decades) * perDecade;
}

/**
 * Streak bonus for a given consecutive qualifying week count.
 * Week 1 = 0, Week 2 = 20, Week 3 = 40, Week 4+ = 60.
 */
export function streakBonusFor(streakLen) {
  if (!Number.isFinite(streakLen) || streakLen < 2) return 0;
  return Math.min(POINTS.streakCap, (streakLen - 1) * POINTS.streakStep);
}

/**
 * Given a week's raw points and the previous week's streak length,
 * return { qualifies, streakLen, streakBonus }.
 */
export function computeWeekStreak(points, prevStreakLen = 0, threshold = POINTS.streakThreshold) {
  if (points < threshold) return { qualifies: false, streakLen: 0, streakBonus: 0 };
  const streakLen = Math.max(0, prevStreakLen) + 1;
  return { qualifies: true, streakLen, streakBonus: streakBonusFor(streakLen) };
}

/**
 * Apply an optional daily upload age-bonus cap (0 or null = unlimited).
 * Items are { day: 'YYYY-MM-DD', who, bonus } in chronological order.
 * Returns a Map<who, cappedTotal>.
 */
export function applyUploadBonusCap(items, capPerDay = 0) {
  const cap = Number(capPerDay) > 0 ? Math.floor(Number(capPerDay)) : 0;
  const totals = new Map();
  const byDayWho = cap > 0 ? new Map() : null;
  for (const it of items) {
    if (!it.who || !(it.bonus > 0)) continue;
    let add = it.bonus;
    if (cap > 0) {
      const k = `${it.day}|${it.who}`;
      const used = byDayWho.get(k) || 0;
      add = Math.max(0, Math.min(add, cap - used));
      byDayWho.set(k, used + add);
    }
    if (add > 0) totals.set(it.who, (totals.get(it.who) || 0) + add);
  }
  return totals;
}
