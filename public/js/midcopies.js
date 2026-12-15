// Phone-size copies: the smaller JPEG the viewer shows first (Manage → Phone-size copies).
// - Making them for photos that have none, or remaking ones made at an older setting: this browser downloads each
//   display copy (2048 px, about 350 KB), shrinks it and uploads the result. Resumable; carries on while you use other pages.
// - Trying settings out (admin only: it is a site-wide setting): random photos, the display copy beside a copy made at the
//   chosen size and quality, with sizes. Everyone who can upload sees the current setting and can make the copies.
import { api, state, imgUrl } from "./api.js";
import { h, clear, toast, fmtBytes } from "./ui.js";
import { renderMid } from "./imaging.js";

const EDGES = [768, 1024, 1280, 1600];
const QUALITIES = [0.6, 0.65, 0.7, 0.75, 0.8, 0.85, 0.9];
const specText = (s) => `${s.edge} px at quality ${s.quality}`;

// ---------- making them ----------
const run = { running: false, stop: false, done: 0, failed: 0, total: 0, listeners: new Set() };
const tick = () => run.listeners.forEach((fn) => fn());

async function decodeDisplay(displayKey) {
  const res = await fetch(imgUrl(displayKey), { credentials: "same-origin" });
  if (!res.ok) throw new Error(`image ${res.status}`);
  return createImageBitmap(await res.blob());
}

async function makeOne([id, displayKey], spec) {
  const bmp = await decodeDisplay(displayKey);
  let m;
  try { m = await renderMid(bmp, spec); } finally { bmp.close?.(); }
  const { key } = await api(`/api/upload/m/${m.sha}`, { method: "PUT", body: m.bytes, headers: { "content-type": "image/jpeg" } });
  await api(`/api/photos/${id}/mid`, { method: "POST", body: { display_key: displayKey, mid_key: key, mid_edge: m.edge, mid_quality: m.quality } });
}

/** Make the missing copies (and, with outdated, remake those made at an older setting), three at a time. */
async function makeAll({ outdated = false } = {}) {
  if (run.running) return;
  Object.assign(run, { running: true, stop: false, done: 0, failed: 0, total: 0 });
  tick();
  try {
    let after = 0;
    for (;;) {
      const todo = await api(`/api/mid/todo?after=${after}${outdated ? "&outdated=1" : ""}`);
      if (!run.total) run.total = todo.missing + (outdated ? todo.outdated : 0);
      tick();
      if (!todo.photos.length || run.stop) break;
      after = todo.photos.at(-1)[0];
      const queue = [...todo.photos];
      await Promise.all([1, 2, 3].map(async () => {
        for (let p; !run.stop && (p = queue.shift());) {
          try { await makeOne(p, todo.spec); run.done++; } catch (e) { run.failed++; console.warn(`Phone-size copy failed for photo ${p[0]}:`, e); }
          tick();
        }
      }));
    }
  } catch (e) {
    toast(e.message, { error: true });
  } finally {
    run.running = false;
    tick();
    toast(`Phone-size copies: made ${run.done}${run.failed ? `, ${run.failed} failed (try again later)` : ""}`);
  }
}

// ---------- trying settings out ----------
function makePreview(onSaved) {
  const cur = { ...state.me.mid };
  const sel = (values, value, fmt) => h("select", values.map((v) => h("option", { value: v, selected: v === value }, fmt(v))));
  const edge = sel(EDGES, cur.edge, (v) => `${v} px`);
  const quality = sel(QUALITIES, cur.quality, (v) => v.toFixed(2));
  const view = h("select", h("option", { value: "fit" }, "Fit"), h("option", { value: "phone" }, "Phone width"), h("option", { value: "zoom" }, "Zoom 2×"));
  const summary = h("p.mid-sum");
  const pairs = h("div.mid-pairs");
  const save = h("button", { type: "button", hidden: true }, "Use these settings");
  let sample = null; // [{ p, blob, bmp }]
  let busy = 0;

  const spec = () => ({ edge: Number(edge.value), quality: Number(quality.value) });
  const layout = () => {
    pairs.dataset.view = view.value;
    for (const pair of pairs.children) {
      const trial = pair.querySelector(".trial img");
      // Zoom: both at the size where one pixel of the trial copy covers two screen pixels, centred.
      for (const img of pair.querySelectorAll("img")) img.style.width = view.value === "zoom" && trial.naturalWidth ? `${(trial.naturalWidth * 2) / devicePixelRatio}px` : "";
    }
  };
  const render = async () => {
    const my = ++busy;
    const s = spec();
    const isCurrent = s.edge === state.me.mid.edge && s.quality === state.me.mid.quality;
    save.hidden = isCurrent;
    save.textContent = `Use ${specText(s)}`;
    summary.textContent = "Making copies…";
    let a = 0, b = 0;
    const rows = [];
    for (const it of sample) {
      const m = await renderMid(it.bmp, s);
      if (my !== busy) return; // the settings changed again meanwhile
      a += it.blob.size; b += m.bytes.length;
      const url = URL.createObjectURL(new Blob([m.bytes], { type: "image/jpeg" }));
      const trialImg = h("img", { src: url, alt: "", onload: layout });
      // Each box takes the photo's shape, no taller than the window, so the photo fits by width or height.
      const box = (img) => h("div.mid-view", { style: { aspectRatio: `${it.bmp.width} / ${it.bmp.height}` } }, img);
      rows.push(h("div.mid-pair",
        h("figure", h("figcaption", h("span", `Display ${it.bmp.width}×${it.bmp.height}`), h("b", fmtBytes(it.blob.size))), box(h("img", { src: it.url, alt: "" }))),
        h("figure.trial", h("figcaption", h("span", `Phone ${m.w}×${m.h}`), h("b", fmtBytes(m.bytes.length))), box(trialImg))));
    }
    pairs.querySelectorAll(".trial img").forEach((i) => URL.revokeObjectURL(i.src));
    clear(pairs, rows);
    const n = sample.length;
    summary.textContent = `Average over ${n} photo${n === 1 ? "" : "s"}: display copy ${fmtBytes(a / n)}, phone copy ${fmtBytes(b / n)} (${Math.round((100 * b) / a)}%).` +
      (isCurrent ? " These are the current settings." : "");
    layout();
  };
  const load = async () => {
    summary.textContent = "Picking photos…";
    sample?.forEach((it) => { it.bmp.close?.(); URL.revokeObjectURL(it.url); });
    const photos = await api("/api/mid/sample?n=6");
    sample = await Promise.all(photos.map(async (p) => {
      const res = await fetch(imgUrl(p.display_key), { credentials: "same-origin" });
      const blob = await res.blob();
      return { p, blob, url: URL.createObjectURL(blob), bmp: await createImageBitmap(blob) };
    }));
    if (!sample.length) { summary.textContent = "No photos yet."; return; }
    await render();
  };
  edge.onchange = quality.onchange = () => sample && render();
  view.onchange = layout;
  save.onclick = async () => {
    const s = spec();
    try {
      await api("/api/admin/settings", { method: "POST", body: { mid_edge: String(s.edge), mid_quality: String(s.quality) } });
      state.me.mid = s;
      toast(`New uploads now get ${specText(s)}. Existing copies stay as they are until you remake them.`);
      save.hidden = true;
      onSaved();
      render();
    } catch (e) { toast(e.message, { error: true }); }
  };
  const start = h("button", { type: "button", onclick: async () => { start.textContent = "Other photos"; try { await load(); } catch (e) { summary.textContent = e.message; } } }, "Preview on 6 random photos");
  return h("div.mid-try",
    h("h3", "Try other settings"),
    h("p.muted", "Compares each photo's display copy with a phone-size copy made right here at the size and quality you pick. Nothing is saved until you press Use."),
    h("div.row-buttons", h("label", "Long edge ", edge), h("label", "Quality ", quality), h("label", "View ", view), start, save),
    summary, pairs);
}

// ---------- the card ----------
export async function phoneCopiesCard() {
  const status = h("div");
  const draw = async () => {
    if (!status.isConnected && status.dataset.drawn) { run.listeners.delete(draw); return; }
    status.dataset.drawn = "1";
    if (run.running) {
      clear(status, h("div.row-buttons", h("span.spinner"),
        h("span", `Making copies… ${run.done + run.failed} / ${run.total}${run.failed ? ` (${run.failed} failed)` : ""}`),
        h("button.link", { type: "button", onclick: () => { run.stop = true; } }, "Stop")));
      return;
    }
    const t = await api("/api/mid/todo?after=1e15");
    const have = t.total - t.missing - t.outdated;
    clear(status,
      h("p", `Current setting: ${specText(t.spec)}. `,
        `${have} of ${t.total} photo${t.total === 1 ? " has" : "s have"} a copy at this setting`,
        t.outdated ? `, ${t.outdated} at an older setting (they still work)` : "",
        t.missing ? `, ${t.missing} none yet (they show the display copy)` : "", "."),
      t.missing || t.outdated ? h("div.row-buttons",
        t.missing ? h("button.primary", { type: "button", onclick: () => makeAll() }, `Make ${t.missing} missing`) : null,
        t.outdated ? h("button", { type: "button", onclick: () => makeAll({ outdated: true }) }, `Remake ${t.outdated} older one${t.outdated === 1 ? "" : "s"}${t.missing ? ` (and the ${t.missing} missing)` : ""}`) : null,
        h("small.muted", `downloads about ${Math.max(1, Math.round((t.missing + t.outdated) * 0.35))} MB`)) : null);
  };
  run.listeners.add(draw);
  await draw();
  return h("section.card",
    h("h2", "Phone-size copies"),
    h("p.muted", "The viewer shows a smaller copy of each photo first (about 100 KB at the default 1024 px, quality 0.75), " +
      "then the 2048 px display copy when the photo is zoomed, shown big on a large screen, or the viewer's HD button is on. " +
      "New uploads get one as they go up; changing the setting applies to new uploads, and older copies can be remade here."),
    status,
    state.me.is_admin ? makePreview(() => draw()) : h("p.muted", "Only the admin can change this setting."));
}
