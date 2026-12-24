// CI check for public/app.css: the left and right edges of the blocks on a page line up (docs/design.md, "Page edges").
//
// What it can see: the side padding and margin a rule gives a block, at desktop width and at phone width (max-width: 600px).
// What it can't: computed layout (a flex or grid parent, a transform, a block that is wider than its screen). So it checks two things
// that cause most mismatches, and the review checklist covers the rest (look at 312 px and at desktop width):
//  1. EDGE_GROUPS: blocks that sit one above the other on one screen must have the same left and right inset, at both widths,
//     unless a reason is written down in `allow`. (A new block beside the others that forgot the page's side padding, or a phone
//     override that moved one block and not its neighbours.)
//  2. FLUSH: outer blocks that live inside a gutter owner must add no side margin or padding of their own.
// A selector named here that no longer exists in app.css fails too, so a rename can't quietly switch a check off.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "./css-parse.mjs";

/**
 * Blocks stacked in one column that must share their left and right inset: where their content or, for a block that draws its own box (a
 * border or a fill), the box starts. Write "box:.name" for those: only the margin counts, not the padding inside the box.
 * `optional`: may not exist yet (stacked branches).
 */
export const EDGE_GROUPS = [
  { name: "the photos view",
    blocks: [".search-matches", ".photos-head", "box:.callout", ".grid-wrap", ".check-bar"],
    optional: [".search-matches"],
    allow: [
      { viewport: "phone", block: ".grid-wrap", reason: "the photo grid runs nearly edge to edge on a phone, so more photos fit across" },
      { viewport: "phone", block: "box:.callout", reason: "an existing gap: the callout keeps the desktop margin on a phone (to be lined up with the header)" },
    ] },
];

/** Outer blocks that must not set their own side margin or padding: they sit inside a block that owns the page's side padding. */
export const FLUSH = {
  blocks: [".chips-bar", ".jump-bar", ".tools", ".seg-full", ".story-search", ".file-list", ".story-list"],
  optional: [".seg-full", ".story-search", ".file-list", ".story-list"],
  allow: [],
};

const PHONE = "@media (max-width: 600px)";
const REM = 16;

/** Pixel value of a length ("0", "1rem", "12px", "var(--s3)"); null when it can't be read (calc, percentages, auto, env()). */
export function toPx(v, tokens) {
  v = String(v).trim();
  if (/^-?0(\.0+)?$/.test(v)) return 0;
  let m = /^(-?\d*\.?\d+)(rem|px)$/.exec(v);
  if (m) return Number(m[1]) * (m[2] === "rem" ? REM : 1);
  m = /^var\((--[\w-]+)\)$/.exec(v);
  if (m && tokens[m[1]] !== undefined) return toPx(tokens[m[1]], tokens);
  return null;
}

/** The side padding and margin of `selector` in the base rules and in the phone rules: { desktop, phone } each { l, r } or null. */
export function insets(blocks, name, tokens) {
  const box = name.startsWith("box:"), selector = box ? name.slice(4) : name;
  const result = {};
  for (const viewport of ["desktop", "phone"]) {
    const state = { pl: 0, pr: 0, ml: 0, mr: 0 };
    let found = false, unreadable = false;
    const apply = (decls) => {
      for (const d of decls.split(";")) {
        const i = d.indexOf(":");
        if (i < 0) continue;
        const prop = d.slice(0, i).trim(), val = d.slice(i + 1).trim().replace(/\s*!important$/, "");
        const set = (key, side) => { const px = toPx(val, tokens); if (px === null) unreadable = true; else state[key] = px; };
        const four = (kind) => {
          const parts = val.split(/\s+(?![^(]*\))/); // split on spaces outside of parentheses
          const [t, r = t, b = t, l = r] = parts.length === 1 ? [parts[0]] : parts;
          const R = toPx(r, tokens), L = toPx(l, tokens);
          if (R === null || L === null) unreadable = true; else { state[kind + "r"] = R; state[kind + "l"] = L; }
        };
        if (prop === "padding") four("p"); else if (prop === "margin") four("m");
        else if (prop === "padding-left") set("pl"); else if (prop === "padding-right") set("pr");
        else if (prop === "margin-left") set("ml"); else if (prop === "margin-right") set("mr");
        else if (prop === "padding-inline") { const p = val.split(/\s+/); const a = toPx(p[0], tokens), b = toPx(p[1] ?? p[0], tokens); if (a === null || b === null) unreadable = true; else { state.pl = a; state.pr = b; } }
        else if (prop === "margin-inline") { const p = val.split(/\s+/); const a = toPx(p[0], tokens), b = toPx(p[1] ?? p[0], tokens); if (a === null || b === null) unreadable = true; else { state.ml = a; state.mr = b; } }
      }
    };
    const matches = (b) => b.prelude.split(",").some((s) => s.trim() === selector);
    for (const b of blocks.filter((b) => !b.parents.length && !b.prelude.startsWith("@") && matches(b))) { found = true; apply(b.decls); }
    if (viewport === "phone") for (const b of blocks.filter((b) => b.parents.length === 1 && b.parents[0] === PHONE && matches(b))) { found = true; apply(b.decls); }
    result[viewport] = { found, unreadable, l: (box ? 0 : state.pl) + state.ml, r: (box ? 0 : state.pr) + state.mr };
  }
  return result;
}

export function tokensOf(blocks) {
  const tokens = {};
  for (const b of blocks) if (!b.parents.length && b.prelude === ":root") for (const m of b.decls.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) tokens[m[1]] = m[2].trim();
  return tokens;
}

/** Problems with `css` against the given groups and flush list (the same shape as EDGE_GROUPS and FLUSH). */
export function checkEdges(css, groups = EDGE_GROUPS, flush = FLUSH) {
  const blocks = parse(css), tokens = tokensOf(blocks), problems = [];
  const cache = new Map();
  const get = (sel) => { if (!cache.has(sel)) cache.set(sel, insets(blocks, sel, tokens)); return cache.get(sel); };
  for (const g of groups) {
    const present = [];
    const label = (sel) => sel.replace(/^box:/, "");
    for (const sel of g.blocks) {
      const i = get(sel);
      if (!i.desktop.found) { if (!g.optional?.includes(sel)) problems.push(`${g.name}: "${label(sel)}" isn't in app.css any more; update EDGE_GROUPS in scripts/check-edges.mjs`); continue; }
      present.push(sel);
    }
    for (const viewport of ["desktop", "phone"]) {
      const live = present.filter((sel) => !g.allow?.some((a) => a.block === sel && (a.viewport === viewport || a.viewport === "both")));
      for (const sel of live) if (get(sel)[viewport].unreadable) problems.push(`${g.name}: can't read the side padding of "${sel}" (${viewport}); use rem, px or a spacing token, or write it in \`allow\``);
      const read = live.filter((sel) => !get(sel)[viewport].unreadable);
      if (read.length < 2) continue;
      const ref = get(read[0])[viewport];
      for (const sel of read.slice(1)) {
        const i = get(sel)[viewport];
        if (i.l !== ref.l || i.r !== ref.r) problems.push(`${g.name} (${viewport}): "${sel}" has side inset ${i.l}/${i.r}px but "${read[0]}" has ${ref.l}/${ref.r}px, so their edges don't line up. Give them the same side padding, or add an \`allow\` entry with the reason (scripts/check-edges.mjs)`);
      }
    }
  }
  for (const sel of flush.blocks) {
    const i = get(sel);
    if (!i.desktop.found) { if (!flush.optional?.includes(sel)) problems.push(`FLUSH: "${sel}" isn't in app.css any more; update scripts/check-edges.mjs`); continue; }
    for (const viewport of ["desktop", "phone"]) {
      if (flush.allow.some((a) => a.block === sel && (a.viewport === viewport || a.viewport === "both"))) continue;
      const v = i[viewport];
      if (v.l !== 0 || v.r !== 0) problems.push(`FLUSH (${viewport}): "${sel}" sets its own side inset (${v.l}/${v.r}px). A page block takes the page's side padding from the block around it; remove it, or add an \`allow\` entry with the reason`);
    }
  }
  return problems;
}

if (process.argv[1] && new URL(import.meta.url).pathname === process.argv[1]) {
  const css = readFileSync(join(new URL("..", import.meta.url).pathname, "public/app.css"), "utf8");
  const problems = checkEdges(css);
  if (problems.length) { console.error(`public/app.css edge check failed:\n  ${problems.join("\n  ")}`); process.exit(1); }
  console.log(`Page edges OK (${EDGE_GROUPS.length} group${EDGE_GROUPS.length === 1 ? "" : "s"}, ${FLUSH.blocks.length} flush blocks).`);
}
