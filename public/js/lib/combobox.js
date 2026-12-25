// Pure helpers for searchable comboboxes and viewport-clamped floating suggestion overlays.
// Kept DOM-free so filtering, ranking and placement geometry can be unit-tested in Node.

/** Case- and accent-folded text for forgiving search matching ("jose" matches "José"). */
export function foldText(s) {
  return String(s ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

/**
 * Normalize an option entry (either `[value, label]` or `{ value, label, hint, keywords }`) into a standard object.
 */
export function normalizeOption(opt) {
  if (Array.isArray(opt)) return { value: String(opt[0] ?? ""), label: String(opt[1] ?? ""), hint: "", keywords: "" };
  return {
    value: String(opt?.value ?? ""),
    label: String(opt?.label ?? ""),
    hint: opt?.hint ? String(opt.hint) : "",
    keywords: opt?.keywords ? String(opt.keywords) : "",
  };
}

/**
 * Filter and rank combobox options against a user query.
 * - Empty query returns all options in original order.
 * - Multi-word queries require every word to appear somewhere in label, hint, or keywords.
 * - Ranked: 0 = label starts with query, 1 = any word in label starts with query, 2 = label contains query,
 *   3 = hint/keywords contain query or all words match across fields. Preserves original order within each rank.
 */
export function filterOptions(options, query) {
  const q = foldText(query).trim();
  if (!q) return options.slice();
  const terms = q.split(/\s+/).filter(Boolean);
  const scored = [];
  for (let i = 0; i < options.length; i++) {
    const o = options[i];
    const label = foldText(o.label);
    const extra = foldText(`${o.hint || ""} ${o.keywords || ""}`);
    const hay = extra ? `${label} ${extra}` : label;
    if (!terms.every((t) => hay.includes(t))) continue;
    let rank = 3;
    if (label.startsWith(q)) rank = 0;
    else if (label.split(/[\s,./()-]+/).some((w) => w.startsWith(q))) rank = 1;
    else if (label.includes(q)) rank = 2;
    scored.push({ o, rank, i });
  }
  scored.sort((a, b) => a.rank - b.rank || a.i - b.i);
  return scored.map((x) => x.o);
}

/**
 * What to offer under a free-text field that has known values (a place): `known` is [{ v, n }], the values and how many photos
 * have each. Nothing for an empty query, and not the value that is already typed in full.
 */
export function textSuggestions(known, query, max = 50) {
  if (!String(query ?? "").trim()) return [];
  const typed = String(query).trim();
  return filterOptions(known.map((k) => ({ label: String(k.v), n: k.n })), query).filter((o) => o.label !== typed).slice(0, max);
}

/**
 * The suggestion that is exactly what was typed, or null: someone with that very name (only if there is just one), or a tag spelled that
 * way (a tag's id is its text). Accents and case don't matter. Never a new person: making one takes a tap or Enter.
 */
export function exactItem(items, typed) {
  const t = foldText(typed).trim();
  if (!t) return null;
  const same = items.filter((it) => !it.create && foldText(typeof it.id === "string" ? it.id : it.label).trim() === t);
  return same.length === 1 ? same[0] : null;
}

/**
 * Compute viewport-clamped fixed coordinates for a floating suggestion overlay anchored to a field.
 * `viewport` should come from `visualViewport` when available so the overlay stays above mobile keyboards.
 */
export function placeOverlay(anchorRect, viewport, { contentHeight = 240, maxCap = 320, gap = 4, pad = 8, minWidth = 0 } = {}) {
  const vTop = Number(viewport?.top) || 0;
  const vLeft = Number(viewport?.left) || 0;
  const vWidth = Math.max(0, Number(viewport?.width) || 0);
  const vHeight = Math.max(0, Number(viewport?.height) || 0);

  const availW = Math.max(0, vWidth - pad * 2);
  const width = Math.round(Math.min(Math.max(anchorRect.width || 0, minWidth), availW));
  const left = Math.round(Math.max(vLeft + pad, Math.min(anchorRect.left || 0, vLeft + vWidth - pad - width)));

  const spaceBelow = (vTop + vHeight - pad) - ((anchorRect.bottom || 0) + gap);
  const spaceAbove = ((anchorRect.top || 0) - gap) - (vTop + pad);
  const cap = Math.max(72, Math.min(maxCap, Math.floor(vHeight * 0.45)));
  const wanted = Math.max(44, contentHeight);
  const below = spaceBelow >= Math.min(wanted, 160) || spaceBelow >= spaceAbove;
  const space = Math.max(0, below ? spaceBelow : spaceAbove);
  const maxHeight = Math.round(Math.max(72, Math.min(cap, space)));

  let top;
  if (below) {
    const used = Math.min(wanted, maxHeight);
    top = Math.min((anchorRect.bottom || 0) + gap, vTop + vHeight - pad - used);
    top = Math.max(vTop + pad, top);
  } else {
    const used = Math.min(wanted, maxHeight);
    top = Math.max(vTop + pad, (anchorRect.top || 0) - gap - used);
  }
  return { left, top: Math.round(top), width, maxHeight, placement: below ? "below" : "above" };
}

/** The next marked row of a list of `n` after `key` (ArrowDown or ArrowUp) from row `i`; -1 is the typed text, between the last row and the first. */
export const stepRow = (i, n, key) => ((i + 1 + (key === "ArrowDown" ? 1 : -1) + n + 1) % (n + 1)) - 1;

/** Build a combobox option for a person, including aliases, birth name and other names as searchable keywords. */
export function personOption(p) {
  const keywords = [p.aliases, p.birth_name, ...(p.others || []).map((o) => o?.n)].filter(Boolean).join(" ");
  return { value: String(p.id), label: p.name, hint: p.aliases || "", keywords };
}

/** True while an anchor element still intersects its scrollable clipping container (e.g. `.dlg-body`). */
export function isAnchorVisible(anchorRect, clipRect) {
  if (!anchorRect || !clipRect) return true;
  return anchorRect.bottom > clipRect.top + 2 && anchorRect.top < clipRect.bottom - 2;
}
