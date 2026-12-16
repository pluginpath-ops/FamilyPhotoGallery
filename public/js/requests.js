// Requests on a photo: ask for a better copy (re-scan or re-edit) or for the slide/print to be found and kept.
// Anyone signed in can ask (photo info panel); anyone who can upload works through them on the Requests page,
// where a better copy can be uploaded over the top of the photo (same photo, same details, new picture).
import { api, state, imgUrl } from "./api.js";
import { h, clear, toast, dialog, timeAgo, fmtBytes, icon, moreRow } from "./ui.js";
import { canFix, TRUSTED_ONLY } from "./lib/manage-tabs.js";
import { statusChip } from "./lib/rows.js";

export const KINDS = {
  better: { icon: "photos", label: "A better copy", short: "Better copy", hint: "Re-scan or re-edit it: blurry, faded, too dark, crooked or cut off." },
  keep: { icon: "album", label: "Keep the original", short: "Keep the original", hint: "Find the slide, print or negative and keep it safe (for a framed print, say)." },
};
const canWork = () => canFix(state.me); // removing others' requests and replacing a picture: trusted uploaders and the admin

/** "Ask for…" dialog. Returns true if a request was made. */
export async function requestDialog(photo) {
  let kind = "better";
  const radios = Object.entries(KINDS).map(([k, v]) => h("label.req-kind",
    h("input", { type: "radio", name: "req-kind", value: k, checked: k === kind, onchange: () => (kind = k) }),
    h("span", h("strong", icon(v.icon), v.label), h("small.muted", v.hint))));
  const note = h("textarea", { rows: 3, maxlength: 1000, placeholder: "Anything that helps? (\"It's blurry\", \"Mum wants a print of this\"…)" });
  const r = await dialog("Ask for…", h("div.req-dialog", radios, h("label.field", h("span.lbl", "Note (optional)"), note),
    h("p.muted", `${cap(state.site.admin)} and whoever uploads photos will see it on the Requests page.`)),
  [{ label: "Cancel", value: false }, { label: "Ask", value: true, primary: true }]);
  if (!r) return false;
  try {
    await api(`/api/photos/${photo.id}/requests`, { method: "POST", body: { kind, note: note.value } });
    toast("Asked. Thanks!");
    return true;
  } catch (e) { toast(e.message, { error: true }); return false; }
}

/**
 * Requests in a photo's editing pane, as rows of its "More" list: ask for a better copy or the original (with what's
 * been asked under it), and replace the picture with a better copy.
 */
export function requestRows(photo, onChange) {
  const reqs = photo.requests || [];
  const withdraw = async (r) => {
    try { await api(`/api/requests/${r.id}/withdraw`, { method: "POST" }); onChange(); } catch (e) { toast(e.message, { error: true }); }
  };
  return [
    moreRow("wrench", "Ask for a better copy or the original", async () => { if (await requestDialog(photo)) onChange(); }),
    reqs.length ? h("ul.req-list.more-sub", reqs.map((r) => h("li",
      h("span", icon(KINDS[r.kind].icon), KINDS[r.kind].short, h("small.muted", ` · ${r.author_name || "someone"}, ${timeAgo(r.created_at)}`)),
      r.note ? h("q", r.note) : null,
      r.mine || canWork() ? h("button.link", { type: "button", onclick: () => withdraw(r) }, r.mine ? "Take back" : "Remove") : null))) : null,
    canWork() ? moreRow("upload", "Replace with a better copy", async () => { if (await replaceFlow(photo)) onChange(); }) : null,
    photo.replaced_at ? h("small.muted.more-sub", `Picture replaced with a better copy ${timeAgo(photo.replaced_at)}.`) : null,
  ];
}

/** Pick a JPEG (resolves null if none is chosen). */
function pickFile() {
  return new Promise((resolve) => {
    const input = h("input", { type: "file", accept: "image/jpeg,.jpg,.jpeg", style: { display: "none" } });
    input.addEventListener("change", () => { resolve(input.files[0] || null); input.remove(); });
    input.addEventListener("cancel", () => { resolve(null); input.remove(); });
    document.body.append(input);
    input.click();
  });
}

/**
 * Upload a better copy over the top of `photo` ({ id, display_key, width, height, bytes }): choose the file, compare
 * it with the current picture, then replace. Returns true once replaced.
 */
export async function replaceFlow(photo, { onStatus } = {}) {
  const file = await pickFile();
  if (!file) return false;
  const url = URL.createObjectURL(file);
  try {
    const size = await new Promise((res) => { const im = new Image(); im.onload = () => res(`${im.naturalWidth} × ${im.naturalHeight}`); im.onerror = () => res(""); im.src = url; });
    const ok = await dialog("Replace this photo's picture?", h("div.replace-compare",
      h("figure", h("img", { src: imgUrl(photo.display_key), alt: "" }), h("figcaption", h("strong", "Now"), ` ${photo.width} × ${photo.height} · ${fmtBytes(photo.bytes)}`)),
      h("figure", h("img", { src: url, alt: "" }), h("figcaption", h("strong", "New"), ` ${size} · ${fmtBytes(file.size)}`, h("br"), h("small.muted", file.name))),
      h("p.muted", "It stays the same photo: its date, place, people, captions, albums and stars all stay. Faces are looked for again in the new picture. " +
        `The old picture is kept, so ${state.me.is_admin ? "you" : state.site.admin} can undo this from the edit log.`)),
    [{ label: "Cancel", value: false }, { label: "Replace", value: true, primary: true }]);
    if (!ok) return false;
  } finally { URL.revokeObjectURL(url); }
  const { replaceWithFile } = await import("./upload.js");
  const status = onStatus || ((s) => toast(`${s}…`, { ms: 1500 }));
  try {
    await replaceWithFile(photo.id, file, status);
    toast("Replaced with the better copy");
    return true;
  } catch (e) { toast(e.message, { error: true }); return false; }
}

const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const fmtDay = (s) => (s ? new Date(`${s.replace(" ", "T")}${/Z|[+-]\d\d:?\d\d$/.test(s) ? "" : "Z"}`).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "");

/** The Requests page (an admin tab, or a page of its own for uploaders who aren't the admin). */
export async function renderRequests(body) {
  const data = await api("/api/requests");
  const reload = () => renderRequests(body).catch((e) => toast(e.message, { error: true }));
  const act = async (p, action, kind) => {
    try { await api(`/api/photos/${p.id}/requests/state`, { method: "POST", body: { action, kind } }); reload(); } catch (e) { toast(e.message, { error: true }); }
  };
  const card = (p, where) => {
    const open = p.requests.filter((r) => r.state !== "done");
    const wants = (k) => open.some((r) => r.kind === k);
    const status = h("small.req-status");
    const file = [p.original_filename, p.raw_filename ? `from ${p.raw_filename}` : null].filter(Boolean).join(" · ");
    return h(`section.card.req-card.${where}`,
      h("a.req-pic", { href: `#/?photo=${p.id}`, title: "Open the photo" }, h("img", { src: imgUrl(p.display_key), alt: "", loading: "lazy", style: { aspectRatio: `${p.thumb_w} / ${p.thumb_h}` } })),
      h("div.req-info",
        h("h3", p.date_text || h("span.muted", "No date"), p.place ? h("span", ` · ${p.place}`) : null, h("small.muted", ` #${p.id}`)),
        p.people.length ? h("p", p.people.join(", ")) : null,
        p.caption ? h("p.req-caption", p.caption) : null,
        p.tags.length ? h("p.muted", p.tags.map((t) => `#${t}`).join(" ")) : null,
        h("dl.req-meta",
          file ? [h("dt", "File"), h("dd", file)] : null,
          h("dt", "Size"), h("dd", `${p.width} × ${p.height} · ${fmtBytes(p.bytes)}`),
          h("dt", "Uploaded"), h("dd", fmtDay(p.uploaded_at), p.uploader ? ` by ${p.uploader}` : "",
            p.batch_id ? [" · ", h("a", { href: `#/?batch=${encodeURIComponent(p.batch_id)}` }, "same upload")] : null,
            " · ", h("a", { href: `#/?near=${p.id}` }, "uploaded around then")),
          p.scanned_at ? [h("dt", "Scanned"), h("dd", p.scanned_at.replace("T", " "))] : null,
          p.replaced_at ? [h("dt", "Replaced"), h("dd", `${fmtDay(p.replaced_at)} (better copy uploaded)`)] : null),
        h("ul.req-list", p.requests.map((r) => h(`li.${r.state}`,
          h("span", icon(KINDS[r.kind].icon), KINDS[r.kind].short, h("small.muted", ` · ${r.author_name || "someone"}, ${timeAgo(r.created_at)}`),
            r.state !== "open" ? h("small.muted", ` · ${r.state}${r.state_by ? ` by ${r.state_by}` : ""}${r.state_at ? ` ${timeAgo(r.state_at)}` : ""}`) : null),
          r.note ? h("q", r.note) : null))),
        where === "done" ? null : !canFix(state.me) ? h("p", statusChip(TRUSTED_ONLY)) : h("div.row-buttons",
          h(`button${wants("better") ? ".primary" : ""}`, { type: "button", onclick: async () => {
            if (await replaceFlow(p, { onStatus: (s) => (status.textContent = `${s}…`) })) reload();
            else status.textContent = "";
          } }, "Upload a better copy…"),
          wants("keep") ? h(`button${wants("better") ? "" : ".primary"}`, { type: "button", onclick: () => act(p, "done", "keep") }, "Found it and kept it") : null,
          wants("better") && where === "open" ? h("button", { type: "button", title: "The copy here is the best there is", onclick: () => act(p, "done", "better") }, "Already the best copy") : null,
          where === "open" ? h("button", { type: "button", title: "Can't find it, or not worth it: move it to the bottom", onclick: () => act(p, "ignore") }, "Ignore")
            : h("button", { type: "button", onclick: () => act(p, "reopen") }, "Back to the list"),
          status)));
  };
  clear(body,
    h("p.muted", "Photos people would like a better copy of (re-scanned or re-edited), or whose slide, print or negative they'd like kept. " +
      "Upload a better copy over the top (it stays the same photo, with all its details), mark the original found, or ignore it to move it to the bottom."),
    data.open.length ? data.open.map((p) => card(p, "open")) : h("p.muted", "Nothing waiting. 🎂"),
    data.ignored.length ? [h("h2.req-sec", `Ignored (${data.ignored.length})`), data.ignored.map((p) => card(p, "ignored"))] : null,
    data.done.length ? h("details.req-done", h("summary", `Done recently (${data.done.length})`), data.done.map((p) => card(p, "done"))) : null);
}
