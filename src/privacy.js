// Privacy rule for people's life dates, kept in one place: a view-only visitor (share link, `device.viewer`) is never
// sent the full birth date of a living person. "Living" means no death date is recorded (died_text and died_from both
// empty, the same test bios.js uses). They may get the birth year alone; everyone else, and anyone who has died, keeps the full text.
// Every response that can carry born_text must go through safeBorn (see family.js), so no new screen leaks it by accident.

export const hasDied = (p) => !!(p?.died_text || p?.died_from);

/** The 4-digit birth year of a person row ({ born_text, born_from }), or null if only a day/month (or nothing) is known. */
export function birthYear(p) {
  const from = String(p?.born_from ?? "").match(/^\s*(\d{4})/);
  if (from) return from[1];
  const text = String(p?.born_text ?? "").match(/(?:^|\D)(\d{4})(?!\d)/);
  return text ? text[1] : null;
}

/** The birth value this caller may see: the full text for members and for people who have died; the year (or null) for a viewer and a living person. */
export function safeBorn(p, viewer) {
  if (!p?.born_text && !p?.born_from) return null;
  if (!viewer || hasDied(p)) return p.born_text ?? null;
  return birthYear(p);
}
