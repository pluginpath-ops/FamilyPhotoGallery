// The page-edges check (scripts/check-edges.mjs): blocks stacked on one screen line up at both widths, and page blocks add no side inset of their own.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { checkEdges, toPx, insets, tokensOf, EDGE_GROUPS, FLUSH } from "../scripts/check-edges.mjs";
import { parse } from "../scripts/css-parse.mjs";

const group = (o = {}) => [{ name: "screen", blocks: [".head", ".grid"], allow: [], ...o }];
const none = { blocks: [], allow: [] };
const css = (s) => `:root { --s3: 12px; }\n${s}`;

test("the real app.css lines up", () => {
  assert.deepEqual(checkEdges(readFileSync(new URL("../public/app.css", import.meta.url), "utf8")), []);
});

test("lengths: rem, px, zero and spacing tokens are read; calc and percentages are not", () => {
  const t = { "--s3": "12px", "--g": "var(--s3)" };
  assert.equal(toPx("1rem", t), 16);
  assert.equal(toPx("0.625rem", t), 10);
  assert.equal(toPx("3px", t), 3);
  assert.equal(toPx("0", t), 0);
  assert.equal(toPx("var(--g)", t), 12);
  assert.equal(toPx("calc(1rem + 2px)", t), null);
  assert.equal(toPx("50%", t), null);
});

test("a block with the same side padding passes; a different one is named, at the width where it differs", () => {
  const ok = css(".head { padding: 4px 1rem; } .grid { padding: 0 1rem 2rem; }");
  assert.deepEqual(checkEdges(ok, group(), none), []);
  const bad = css(".head { padding: 4px 1rem; } .grid { padding: 0; }");
  const p = checkEdges(bad, group(), none);
  assert.equal(p.length, 2, "desktop and phone");
  assert.match(p[0], /screen \(desktop\): "\.grid" has side inset 0\/0px but "\.head" has 16\/16px/);
  const phone = css(".head { padding: 4px 1rem; } .grid { padding: 0 1rem; } @media (max-width: 600px) { .grid { padding: 0 2px; } }");
  const q = checkEdges(phone, group(), none);
  assert.equal(q.length, 1);
  assert.match(q[0], /\(phone\)/);
});

test("a deliberate difference is written down with its reason, and only for the width it names", () => {
  const phone = css(".head { padding: 4px 1rem; } .grid { padding: 0 1rem; } @media (max-width: 600px) { .grid { padding: 0 2px; } }");
  assert.deepEqual(checkEdges(phone, group({ allow: [{ viewport: "phone", block: ".grid", reason: "edge to edge" }] }), none), []);
  const both = css(".head { padding: 4px 1rem; } .grid { padding: 0; }");
  const p = checkEdges(both, group({ allow: [{ viewport: "phone", block: ".grid", reason: "x" }] }), none);
  assert.equal(p.length, 1, "still caught on desktop");
});

test("a new block next to the others that forgot the page's side padding is caught", () => {
  const p = checkEdges(css(".head { padding: 0 1rem; } .grid { padding: 0 1rem; } .matches { margin: 0; }"), group({ blocks: [".head", ".matches", ".grid"] }), none);
  assert.ok(p.some((x) => x.includes('".matches"')));
});

test("a block that draws its own box counts by its margin; the padding inside the box doesn't count", () => {
  const ok = css(".head { padding: 0 1rem; } .note { margin: 8px 1rem; padding: 10px 14px; background: red; }");
  assert.deepEqual(checkEdges(ok, group({ blocks: [".head", "box:.note"] }), none), []);
  assert.equal(checkEdges(ok, group({ blocks: [".head", ".note"] }), none).length, 2, "without box: its padding is counted, so it doesn't line up");
});

test("shorthands: four values, margin and padding add up, padding-inline", () => {
  const blocks = parse(css(".a { padding: 1px 2px 3px 4px; margin: 0 8px 0 6px; } .b { padding-inline: 5px 7px; } .c { margin-left: 1rem; margin-right: 12px; }"));
  const t = tokensOf(blocks);
  assert.deepEqual([insets(blocks, ".a", t).desktop.l, insets(blocks, ".a", t).desktop.r], [10, 10]);
  assert.deepEqual([insets(blocks, ".b", t).desktop.l, insets(blocks, ".b", t).desktop.r], [5, 7]);
  assert.deepEqual([insets(blocks, ".c", t).desktop.l, insets(blocks, ".c", t).desktop.r], [16, 12]);
});

test("a name that isn't in app.css fails, unless it may not exist yet", () => {
  const p = checkEdges(css(".head { padding: 0 1rem; }"), group(), none);
  assert.match(p[0], /"\.grid" isn't in app\.css any more/);
  assert.deepEqual(checkEdges(css(".head { padding: 0 1rem; }"), group({ optional: [".grid"] }), none), []);
});

test("a value the check can't read is reported, not skipped", () => {
  const p = checkEdges(css(".head { padding: 0 calc(1rem + 2px); } .grid { padding: 0 1rem; }"), group(), none);
  assert.match(p[0], /can't read the side padding of "\.head"/);
});

test("flush blocks: no side margin or padding of their own, at either width", () => {
  const flush = { blocks: [".bar"], allow: [] };
  assert.deepEqual(checkEdges(css(".bar { padding: 4px 0; margin: 0 0 12px; }"), [], flush), []);
  assert.match(checkEdges(css(".bar { margin: 0 8px; }"), [], flush)[0], /FLUSH \(desktop\): "\.bar" sets its own side inset \(8\/8px\)/);
  assert.match(checkEdges(css(".bar { padding: 0; } @media (max-width: 600px) { .bar { padding: 0 6px; } }"), [], flush)[0], /\(phone\)/);
  assert.deepEqual(checkEdges(css(".bar { margin: 0 8px; }"), [], { blocks: [".bar"], allow: [{ viewport: "both", block: ".bar", reason: "x" }] }), []);
});

test("every allow entry has a reason", () => {
  for (const a of [...EDGE_GROUPS.flatMap((g) => g.allow), ...FLUSH.allow]) assert.ok(a.reason && a.reason.length > 10, `${a.block}: say why`);
});
