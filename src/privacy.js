// Privacy rule for people's life dates, kept in one place: only a trusted browser (or the admin) is sent the full birth
// date of a living person. Everyone else (a view-only visitor, an untrusted browser, whatever its upload rights) gets the
// birth year alone. "Living" means no death date is recorded (died_text and died_from both empty, the same test bios.js uses).
// Every response that can carry born_text must go through safeBorn (family.js, bios.js), so no new screen leaks it by accident.
// Warm-up mode only adds upload rights to trusted browsers, so it does not change who is trusted here.

import { cleanOthers } from "../public/js/lib/pnames.js";

/** "viewer" (view-only visitor), "untrusted" (signed in, not trusted by the admin) or "trusted" (trusted browsers and the admin). */
export const trustLevel = (device) => (device?.viewer ? "viewer" : device?.is_admin || device?.status === "trusted" ? "trusted" : "untrusted");

export const hasDied = (p) => !!(p?.died_text || p?.died_from);

/** The 4-digit birth year of a person row ({ born_text, born_from }), or null if only a day/month (or nothing) is known. */
export function birthYear(p) {
  const from = String(p?.born_from ?? "").match(/^\s*(\d{4})/);
  if (from) return from[1];
  const text = String(p?.born_text ?? "").match(/(?:^|\D)(\d{4})(?!\d)/);
  return text ? text[1] : null;
}

/**
 * The birth value this caller may see: the full text for a trusted caller and for anyone who has died; the year (or null)
 * for everyone else. `level` is trustLevel(device); `exempt` is true for the caller's own person or own date (see ownDates).
 */
export function safeBorn(p, level, exempt = false) {
  if (!p?.born_text && !p?.born_from) return null;
  if (level === "trusted" || exempt || hasDied(p)) return p.born_text ?? null;
  return birthYear(p);
}

/**
 * Person ids whose full dates an untrusted member may still see: the person they said "this is me" for (Profile & Theme), and
 * anyone whose birth date their own browser set provisionally (the latest edit not reverted is theirs, and it is what is stored).
 */
export async function ownDates(env, device) {
  const ids = new Set();
  if (!device?.id || device.viewer) return ids;
  const { results: me } = await env.DB.prepare("SELECT a.me_person_id AS id FROM alert_prefs a JOIN device_sync_members m ON m.sync_id = a.sync_id WHERE m.device_id = ? AND a.me_person_id IS NOT NULL").bind(device.id).all();
  for (const r of me) ids.add(r.id);
  const { results: mine } = await env.DB.prepare(`SELECT e.entity_id AS id FROM edits e WHERE e.entity = 'person' AND e.field = 'born' AND e.device_id = ? AND e.status != 'reverted'
    AND e.id = (SELECT MAX(l.id) FROM edits l WHERE l.entity = 'person' AND l.entity_id = e.entity_id AND l.field = 'born' AND l.status != 'reverted')`).bind(device.id).all();
  for (const r of mine) ids.add(r.id);
  return ids;
}

// ---------- Names (issue #112) ----------
// A full name at birth and the other names of kind married, nickname, spelled and legal reveal maiden names and marital history, so
// only a trusted browser (or the admin) is sent them. Everyone else gets the display name and people.aliases, which now holds only
// the "Also known as" names, the only extra names anyone was ever sent. Every response that carries a person's other names goes
// through safeNames, so no new screen leaks them by accident.
/** What names this caller may see of a people row: { birth_name, others } for a trusted caller, null for everyone else. */
export function safeNames(p, level) {
  if (level !== "trusted") return null;
  return { birth_name: p?.birth_name || null, others: cleanOthers(p?.other_names) };
}
