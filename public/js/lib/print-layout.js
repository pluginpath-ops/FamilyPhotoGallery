// Pure layout helpers for print sheets (#100): orientation classification and gentle "Best fit" row pairing.
// Pairs portrait with portrait and landscape with landscape within a short look-ahead window so rows have balanced
// heights on paper while staying close to the original chronological or chosen order.

export const WIDE_RATIO = 1.85;
export const LANDSCAPE_RATIO = 1.05;
export const MAX_PRINT_PHOTOS = 200;

/** Classify a photo as "wide" (panorama), "landscape", or "portrait" (includes square). Unknown sizes default to landscape. */
export function photoOrientation(p) {
  if (!p || !(p.w > 0) || !(p.h > 0)) return "landscape";
  const r = p.w / p.h;
  if (r >= WIDE_RATIO) return "wide";
  if (r >= LANDSCAPE_RATIO) return "landscape";
  return "portrait";
}

/**
 * Group `photos` into balanced 2-column rows while keeping them close to their original order.
 * - Wide panoramas (`w/h >= 1.85`) take a full-width row of their own.
 * - Portraits pair with the nearest unused portrait within `windowSize` photos; landscapes pair with landscapes.
 * - If no same-orientation partner is nearby, pairs with the next unused non-wide photo to avoid awkward gaps.
 * Returns [{ kind: "wide" | "pair" | "single", orientation: "wide" | "landscape" | "portrait" | "mixed", photos: [...] }].
 */
export function bestFitRows(photos, { windowSize = 8 } = {}) {
  const n = photos.length;
  const used = new Uint8Array(n);
  const oris = photos.map(photoOrientation);
  const rows = [];

  for (let i = 0; i < n; i++) {
    if (used[i]) continue;
    used[i] = 1;
    const ori = oris[i];
    if (ori === "wide") {
      rows.push({ kind: "wide", orientation: "wide", photos: [photos[i]] });
      continue;
    }

    // Look ahead for the nearest unused photo with the same orientation within the look-ahead window.
    let partner = -1;
    let seen = 0;
    for (let j = i + 1; j < n && seen < windowSize; j++) {
      if (used[j]) continue;
      seen++;
      if (oris[j] === ori) { partner = j; break; }
    }

    // Fallback: pair with the next unused non-wide photo so we don't leave a lone half-empty row mid-page.
    if (partner === -1) {
      for (let j = i + 1; j < n; j++) {
        if (!used[j] && oris[j] !== "wide") { partner = j; break; }
      }
    }

    if (partner !== -1) {
      used[partner] = 1;
      rows.push({
        kind: "pair",
        orientation: oris[partner] === ori ? ori : "mixed",
        photos: [photos[i], photos[partner]],
      });
    } else {
      rows.push({ kind: "single", orientation: ori, photos: [photos[i]] });
    }
  }
  return rows;
}

/**
 * Group `photos` for Large (2 / page) plates: landscapes and panoramas always take their own full-width plate,
 * so they never steal a portrait's partner; portraits pair with the nearest unused portrait within `windowSize`.
 */
export function bestFitLargeRows(photos, { windowSize = 10 } = {}) {
  const n = photos.length;
  const used = new Uint8Array(n);
  const oris = photos.map(photoOrientation);
  const rows = [];

  for (let i = 0; i < n; i++) {
    if (used[i]) continue;
    used[i] = 1;
    const ori = oris[i];
    if (ori !== "portrait") {
      rows.push({ kind: "single", orientation: ori, photos: [photos[i]] });
      continue;
    }
    let partner = -1;
    let seen = 0;
    for (let j = i + 1; j < n && seen < windowSize; j++) {
      if (used[j]) continue;
      seen++;
      if (oris[j] === "portrait") { partner = j; break; }
    }
    if (partner !== -1) {
      used[partner] = 1;
      rows.push({ kind: "pair", orientation: "portrait", photos: [photos[i], photos[partner]] });
    } else {
      rows.push({ kind: "single", orientation: "portrait", photos: [photos[i]] });
    }
  }
  return rows;
}
