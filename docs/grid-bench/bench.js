// Grid benchmark. Open /bench.html?n=50000 (n photos, optional &sort=date). Results land in window.__bench and on screen.
// Same synthetic rows for every run (seeded), the real Grid class from /js/grid.js, placeholder thumbnails.
import { Grid, R } from "/js/grid.js";

const q = new URLSearchParams(location.search);
const N = Number(q.get("n") || 5000), SORT = q.get("sort") || "date";
let seed = 42;
const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
const sizes = [[640, 480], [480, 640], [640, 360], [640, 640], [640, 427], [427, 640]];
const rows = Array.from({ length: N }, (_, i) => {
  const id = i + 1, dated = rnd() < 0.7, y = 1900 + Math.floor(rnd() * 126), m = String(1 + Math.floor(rnd() * 12)).padStart(2, "0");
  const [w, h] = sizes[Math.floor(rnd() * sizes.length)];
  return [id, id.toString(16).padStart(8, "0") + "a1b2c3d4", w, h, dated ? `${y}-${m}-01` : null, dated ? `${y}-${m}-28` : null, `2025-01-01`, 0, String(id), null, 0, null, 0];
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const frame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
const heap = () => (window.gc?.(), performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576 * 10) / 10 : null);
const count = () => document.getElementsByTagName("*").length;

const longFrames = [];
try { new PerformanceObserver((l) => longFrames.push(...l.getEntries().map((e) => e.duration))).observe({ type: "long-animation-frame", buffered: false }); } catch {}

async function run() {
  const out = { n: N, sort: SORT, viewport: `${innerWidth}x${innerHeight}`, ua: navigator.userAgent.match(/Chrome\/[\d.]+|Firefox\/[\d.]+|Version\/[\d.]+/)?.[0] };
  const root = document.getElementById("root");
  const grid = new Grid(root, { onOpen() {}, onSelect() {} });
  let built = 0; const make = grid.tile; grid.tile = function (...a) { built++; return make.apply(this, a); };
  await frame(); await sleep(200);
  const heap0 = heap();
  // 1. list ready -> first paint of the grid
  const t0 = performance.now();
  grid.setData(rows, SORT);
  out.setData_sync_ms = Math.round(performance.now() - t0);
  await frame();
  out.list_to_first_paint_ms = Math.round(performance.now() - t0);
  await sleep(500);
  out.dom_elements = count();
  out.tiles_mounted = document.querySelectorAll(".tile").length;
  out.tiles_built = built; // the same as tiles_mounted when the grid is drawn once
  out.heap_mb = heap(); out.heap_before_mb = heap0;
  // 2. a re-render (rotation / sort change / patch): anchor kept
  const t1 = performance.now(); grid.render(true); await frame();
  out.rerender_ms = Math.round(performance.now() - t1);
  // 3. fast scroll: a fixed distance in fixed per-frame steps, so every run covers the same pixels
  window.scrollTo(0, 0); await frame(); await sleep(300);
  const total = document.documentElement.scrollHeight - innerHeight, step = Math.round(innerHeight * 0.45), frames = Math.min(300, Math.floor(total / step));
  const deltas = []; longFrames.length = 0;
  let last = performance.now(), peakTiles = 0, peakDom = 0;
  await new Promise((done) => {
    let i = 0;
    const tick = (now) => {
      deltas.push(now - last); last = now;
      window.scrollTo(0, ++i * step);
      if (i % 20 === 0) { peakTiles = Math.max(peakTiles, document.querySelectorAll(".tile").length); peakDom = Math.max(peakDom, count()); }
      i < frames ? requestAnimationFrame(tick) : done();
    };
    requestAnimationFrame(tick);
  });
  await sleep(300);
  deltas.shift();
  const sorted = [...deltas].sort((a, b) => a - b);
  out.scroll = { frames: deltas.length, px: frames * step, over_50ms: deltas.filter((d) => d > 50).length, over_100ms: deltas.filter((d) => d > 100).length,
    worst_ms: Math.round(Math.max(...deltas)), p95_ms: Math.round(sorted[Math.floor(sorted.length * 0.95)]), long_animation_frames: longFrames.length, peak_tiles: peakTiles, peak_dom: peakDom };
  out.dom_after_scroll = count();
  out.heap_after_scroll_mb = heap();
  // 4. jump to a far photo
  window.scrollTo(0, 0); await frame(); await sleep(300);
  const target = rows[Math.floor(N * 0.8)][R.id];
  const t2 = performance.now();
  grid.scrollToPhoto(target);
  const sync = performance.now() - t2;
  await frame();
  const tile = document.querySelector(`.tile[data-id="${target}"]`);
  const rect = tile?.getBoundingClientRect();
  out.jump = { sync_ms: Math.round(sync), to_paint_ms: Math.round(performance.now() - t2), tile_in_dom: !!tile, tile_top_px: rect ? Math.round(rect.top) : null, expected_top_px: Math.round(innerHeight / 3) };
  return out;
}
// ?check=1: behaviour checks on the same data (selection, jump bar, resize, patches) instead of timings.
async function check() {
  const ok = {};
  const root = document.getElementById("root");
  let sel = 0;
  const grid = new Grid(root, { onOpen() {}, onSelect(s) { sel = s.size; } });
  let built = 0; const make = grid.tile; grid.tile = function (...a) { built++; return make.apply(this, a); };
  grid.setData(rows, SORT); await frame();
  await sleep(200);
  ok.drawn_once = built === document.querySelectorAll(".tile").length;
  const topId = () => { const t = [...document.querySelectorAll(".tile")].find((e) => e.getBoundingClientRect().bottom > 60); return Number(t.dataset.id); };
  const secs = grid.sections();
  ok.sections_have_heads = secs.length > 1 && !!document.querySelector(".sec-head");
  ok.dom_small = document.getElementsByTagName("*").length < 400;
  // jump bar
  const key = secs[Math.floor(secs.length / 2)].key;
  grid.scrollToSection(key); await sleep(2500);
  const head = document.getElementById(`sec-${key}`);
  ok.section_jump = !!head && Math.abs(head.getBoundingClientRect().top - 110) < 40;
  // scroll position kept across re-render, select mode and resize
  window.scrollTo(0, Math.floor(document.documentElement.scrollHeight * 0.4)); await frame(); await sleep(100);
  const before = topId();
  grid.render(true); await frame();
  ok.rerender_keeps_place = topId() === before;
  grid.setSelecting(true); await frame();
  ok.select_mode_keeps_place = Math.abs(grid.entryOf.get(before) - grid.entryOf.get(topId())) <= 1;
  grid.scrollToSection(secs[1].key); await sleep(2500); // with 50,000 photos a heading is rarely on screen by chance
  ok.select_all_buttons_on_heads = document.querySelectorAll(".sec-head button.link").length > 0;
  grid.selectAll(secs[0].rows); ok.select_all_counts = sel === secs[0].rows.length;
  const firstTile = document.querySelector(".tile"); window.scrollTo(0, 0); await frame(); await sleep(100);
  ok.select_all_shows_on_tiles = secs[0].rows.slice(0, 3).every((r) => document.querySelector(`.tile[data-id="${r[R.id]}"]`)?.classList.contains("selected"));
  window.scrollTo(0, document.documentElement.scrollHeight); await frame(); await sleep(100);
  ok.scroll_to_bottom_has_tiles = document.querySelectorAll(".tile").length > 5;
  grid.setSelecting(false); await frame();
  // patch: a star flag and a removal while open
  window.scrollTo(0, Math.floor(document.documentElement.scrollHeight * 0.5)); await frame(); await sleep(100);
  const vis = topId(), r0 = grid.byId.get(vis), starred = r0.slice(); starred[R.flags] = 8;
  ok.patch_changes = grid.patch([starred]) === true; await frame();
  ok.patch_star_badge = !!document.querySelector(`.tile[data-id="${vis}"] .star`);
  const gone = r0.slice(); gone[R.flags] = 4; const n = grid.rows.length;
  ok.patch_removes = grid.patch([gone]) && grid.rows.length === n - 1; await frame();
  ok.patch_removed_from_dom = !document.querySelector(`.tile[data-id="${vis}"]`);
  // scrollToPhoto outlines the photo
  const far = rows[Math.floor(N * 0.3)][R.id]; grid.scrollToPhoto(far); await frame();
  ok.scroll_to_photo_marked = !!document.querySelector(`.tile.marked[data-id="${far}"]`);
  // resize: the photo near the top stays put when the width changes
  const at = topId(); root.style.width = "300px"; await sleep(400);
  ok.resize_relayouts = grid.el.clientWidth === 300;
  ok.resize_keeps_place = Math.abs(grid.entryOf.get(at) - grid.entryOf.get(topId())) <= 2;
  root.style.width = ""; await sleep(300);
  // every row's tiles add up to the row width (no gaps from the windowing)
  const rowsEls = [...document.querySelectorAll(".row")].slice(0, -1).filter((e) => e.children.length > 1);
  ok.rows_fill_width = rowsEls.every((e) => Math.abs([...e.children].reduce((a, c) => a + c.getBoundingClientRect().width, 0) + 3 * (e.children.length - 1) - grid.el.clientWidth) <= 1);
  return { n: N, checks: ok, failed: Object.keys(ok).filter((k) => !ok[k]) };
}
(q.get("check") ? check() : run()).then((o) => { window.__bench = o; document.getElementById("out").textContent = JSON.stringify(o, null, 1); }, (e) => { window.__bench = { error: String(e.stack || e) }; document.getElementById("out").textContent = String(e.stack || e); });
