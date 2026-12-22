// The in-site nudge for the admin: how many things are waiting for them, and which Admin tab to open first.
// Only an admin is ever given this (see meInfo); it carries counts, never names.
import { cachedRow } from "./util.js";

const FLAGGED_MS = 300_000; // photos has no index on the deletion flag, so the count is kept (edits.js clears it whenever a photo is edited)

/** Admin tabs in order of urgency: someone locked out, then someone whose edits are provisional, then people asking to be linked to a person (the same Access requests page), then photos hidden from nobody yet. */
export const NUDGE_TABS = { access: "access", untrusted: "devices", links: "access", review: "devices", flagged: "tools" };

/** SQL: a browser the admin said "Not now" to, whose snooze has not run out and which has made no more provisional edits since. `d` is the devices alias. */
export const SNOOZED_SQL = `(d.snoozed_until IS NOT NULL AND d.snoozed_until > datetime('now')
  AND (SELECT COUNT(*) FROM edits e WHERE e.device_id = d.id AND e.status = 'provisional') <= d.snoozed_prov)`;

/** SQL over devices: someone asking to be let in, or let in to look and asking to do more (src/access.js). */
export const ASKING_SQL = "(status = 'requested' OR (status = 'viewonly' AND more_access = 'requested'))";

/** Counts of what needs the admin, the sum, and the tab holding the most urgent item (null when nothing waits). */
export async function adminWaiting(env) {
  const [row, flagged] = await Promise.all([
    env.DB.prepare(`SELECT
        (SELECT COUNT(*) FROM devices WHERE ${ASKING_SQL}) AS access,
        (SELECT COUNT(*) FROM devices d WHERE d.status = 'untrusted' AND NOT ${SNOOZED_SQL}) AS untrusted,
        (SELECT COUNT(*) FROM alert_me_requests r JOIN people p ON p.id = r.person_id AND p.hidden = 0) AS links,
        (SELECT COUNT(*) FROM devices d WHERE EXISTS (SELECT 1 FROM edits e WHERE e.device_id = d.id AND e.status = 'provisional')
           AND NOT (d.status = 'untrusted' AND (SELECT value FROM settings WHERE key = 'trust_mode') = 'manual') AND NOT ${SNOOZED_SQL}) AS review,
        (SELECT value FROM settings WHERE key = 'trust_mode') AS mode`).first(),
    cachedRow(env, "flagged", FLAGGED_MS, async () =>
      String((await env.DB.prepare("SELECT COUNT(*) AS n FROM photos WHERE delete_flagged_by IS NOT NULL AND deleted_at IS NULL").first()).n)).then((r) => Number(r.value) || 0),
  ]);
  return summarize({ access: row.access, untrusted: row.mode === "manual" ? row.untrusted : 0, links: row.links, review: row.review, flagged });
}

/** { access, untrusted, links, review, flagged, total, tab } from the counts. `review`: browsers (not already counted as waiting for trust) with edits waiting for the admin to accept. Also used by the tests. */
export function summarize({ access = 0, untrusted = 0, links = 0, review = 0, flagged = 0 }) {
  const total = access + untrusted + links + review + flagged;
  const first = access ? "access" : untrusted ? "untrusted" : links ? "links" : review ? "review" : flagged ? "flagged" : null;
  return { access, untrusted, links, review, flagged, total, tab: first ? NUDGE_TABS[first] : null };
}
