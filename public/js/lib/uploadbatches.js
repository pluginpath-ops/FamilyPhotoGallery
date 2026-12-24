// Upload sections for the gallery's "Upload: oldest/newest" orders: one per upload batch, even when two share a day.
// Pure (no DOM), so it can be tested.
import { fmtDate } from "./words.js";


/** A batch's first-upload time ("YYYY-MM-DD HH:MM:SS", UTC, as the database keeps it) as a Date; null if it can't be read. */
export function uploadedAt(at) {
  const d = new Date(String(at || "").replace(" ", "T") + "Z");
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * The section a photo falls in: its batch, or (an old photo with no batch) its upload day. `info` is [firstUploadedAt, who]
 * for the batch, once the browser has it; until then the heading is just the day.
 */
export function uploadSection(batchId, day, info) {
  if (!batchId) return { key: `day:${day}`, label: `Added ${fmtDate(day)}` };
  const d = uploadedAt(info?.[0]);
  if (!d) return { key: `b:${batchId}`, label: `Added ${fmtDate(day)}` };
  const when = `${fmtDate(d.toISOString())}, ${d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}`;
  return { key: `b:${batchId}`, label: `Added ${when}${info[1] ? ` by ${info[1]}` : ""}` };
}
