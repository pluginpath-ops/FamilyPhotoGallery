// What an admin sees beside every request on Admin → Access requests, whatever is asked (to be let in, to do more than look, or
// "This is me"), so it can be told whether it is really them: the device, roughly where it asked from and over whose internet
// connection, since when it has been here and what it has done. Drawn in one place too: public/js/lib/asking.js.
// Where it asked from is for admins only and goes when the request is answered or settled any other way, or after ASKED_FROM_DAYS.
// "This is me" keeps it on its own request (alert_me_requests, src/alertme.js), the other two in asked_from.
import { ASKING_SQL } from "./nudge.js";
import { shortUa } from "../public/js/lib/useragent.js";

/** Roughly where a request came from, as Cloudflare tells the Worker: { place: "Springfield, Oregon, US", network: "Example Cable" }, each null if unknown. No IP address. */
export function askedFrom(request) {
  const cf = request.cf || {}, clean = (s) => String(s ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  const place = [...new Set([cf.city, cf.region, cf.country].map(clean).filter(Boolean))].join(", ").slice(0, 120); // (some cities are their own region)
  return { place: place || null, network: clean(cf.asOrganization).slice(0, 80) || null };
}
export const ASKED_FROM_DAYS = 30; // how long that is kept if nobody answers

/** Note where this browser asks from (asking anew replaces it). */
export function keepAskedFromStmt(db, request, deviceId) {
  const { place, network } = askedFrom(request);
  return db.prepare("INSERT OR REPLACE INTO asked_from (device_id, place, network) VALUES (?, ?, ?)").bind(deviceId, place, network);
}
/** Forget it: for whatever answers or settles a browser's request. */
export const forgetAskedFromStmt = (db, deviceId) => db.prepare("DELETE FROM asked_from WHERE device_id = ?").bind(deviceId);

/** Daily: forget where old, unanswered requests came from (the requests stay), and anything left of one that no longer waits. */
export const cleanAskedFrom = (db) => db.batch([
  db.prepare(`UPDATE alert_me_requests SET place = NULL, network = NULL WHERE created_at < datetime('now', '-${ASKED_FROM_DAYS} days') AND (place IS NOT NULL OR network IS NOT NULL)`),
  db.prepare(`DELETE FROM asked_from WHERE at < datetime('now', '-${ASKED_FROM_DAYS} days') OR device_id NOT IN (SELECT id FROM devices WHERE ${ASKING_SQL})`),
]);

/** SQL: the rest of what helps to judge a request. `d` is the devices alias of the browser that asks, `ids` the browsers whose work counts (a subquery, or d.id). */
export const detailsSql = (ids) => `d.ua, d.created_at AS since,
      (SELECT COUNT(*) FROM edits e WHERE e.device_id IN (${ids}) AND e.status != 'reverted') AS edits,
      (SELECT COUNT(*) FROM photos ph WHERE ph.uploaded_by IN (${ids})) AS uploads`;
/** A row read with detailsSql, for the page: `browser` ("Chrome on Mac") instead of the whole user agent. */
export const withBrowser = ({ ua, ...row }) => ({ ...row, browser: shortUa(ua) || null });
