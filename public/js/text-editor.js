// The markdown editor a story and a person's biography share: the formatting buttons, the text beside its preview, saving by itself
// (lib/autosave.js) with the same pill as a photo's details (savepill.js), Undo, and what happens when someone else saved first. The pages (stories-page.js, bio-page.js) add their own
// boxes and say how to load and store.
import { api } from "./api.js";
import { h, clear, toast } from "./ui.js";
import { renderMarkdown } from "./lib/markdown-dom.js";
import { MAX_LEN } from "./lib/markdown.js";
import { wrapText, prefixText, linkText } from "./lib/mdedit.js";
import { createAutosave } from "./lib/autosave.js";
import { pillView } from "./savepill.js";

/** Put a mdedit result into the textarea, caret where typing carries on; fires "input" so autosave and the preview follow. */
function applyEdit(ta, r) {
  ta.value = r.value;
  ta.focus();
  ta.setSelectionRange(r.start, r.end);
  ta.dispatchEvent(new Event("input", { bubbles: true }));
}
const wrapSelection = (ta, marker) => applyEdit(ta, wrapText(ta.value, ta.selectionStart, ta.selectionEnd, marker));
const prefixLines = (ta, make) => applyEdit(ta, prefixText(ta.value, ta.selectionStart, ta.selectionEnd, make));

/** The formatting buttons (and Ctrl/⌘+B, +I) for a markdown textarea. */
function markdownToolbar(ta) {
  const tool = (label, name, fn, key = null) => h("button.tool", { type: "button", "aria-label": label, title: key ? `${label} (${key})` : label, onclick: fn }, name);
  const toolbar = h("div.story-tools", { role: "toolbar", "aria-label": "Formatting" },
    tool("Bold", h("strong", "B"), () => wrapSelection(ta, "**"), "Ctrl+B"), tool("Italic", h("em", "I"), () => wrapSelection(ta, "*"), "Ctrl+I"),
    tool("Heading", "H", () => prefixLines(ta, (ln) => (/^#{1,3} /.test(ln) ? ln.replace(/^#+ /, "") : `## ${ln}`))),
    tool("Bulleted list", "•", () => prefixLines(ta, (ln) => (/^- /.test(ln) ? ln.slice(2) : `- ${ln}`))),
    tool("Numbered list", "1.", () => prefixLines(ta, (ln, i) => (/^\d+\. /.test(ln) ? ln.replace(/^\d+\. /, "") : `${i + 1}. ${ln}`))),
    tool("Quote", "“", () => prefixLines(ta, (ln) => (/^> /.test(ln) ? ln.slice(2) : `> ${ln}`))),
    tool("Link", "Link", () => applyEdit(ta, linkText(ta.value, ta.selectionStart, ta.selectionEnd))));
  ta.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "b") { e.preventDefault(); wrapSelection(ta, "**"); }
    else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "i") { e.preventDefault(); wrapSelection(ta, "*"); }
  });
  return toolbar;
}

let lastSave = null;
/** Resolves once an editor that was just left has stored its text, so the page that opens next shows it (at most a few seconds: offline, it shows what there is). */
export const editorSaved = () => Promise.race([Promise.resolve(lastSave), new Promise((r) => setTimeout(r, 5000))]);

/**
 * Make the editor. `thing`: what is being written, in words ("this story"). `changed`, `ready`, `send`: see lib/autosave.js; `send`
 * resolves with the edit ids Undo takes back. `reload()` puts what the server has into every box. `latest()` asks for the version
 * someone else saved and resolves a function that adopts it, so saving again replaces theirs. `here()`: this editor's own address.
 * Returns the parts to place on the page ({ pane, pill, conflictBox, ta }) and what the page needs: touch(), save(), dirty(),
 * saved(edits) after a change of the page's own, canUndo(edits), conflict(), redraw(), and leave(href), which saves before it goes.
 */
export function textEditor({ value, rows, label, placeholder, thing, changed, ready, send, reload, latest, here }) {
  const ta = h("textarea.story-text", { rows, "aria-label": label, placeholder, value });
  const preview = h("div.story-preview", { "aria-label": "Preview", role: "region" });
  const count = h("small.muted");
  const DELAY = 10_000, pill = pillView({ delay: DELAY, onUndo: undo, onNow: () => auto.save() });
  const conflictBox = h("div.callout.story-conflict", { role: "alert", hidden: true });
  let edits = [], ticking = 0, until = 0;

  const auto = createAutosave({ changed, ready, delay: DELAY, onConflict: conflict, onError: (e) => toast(e.message, { error: true }),
    send: async (change, opts) => { edits = (await send(change, opts)) || []; },
    show: (kind, text) => {
      clearInterval(ticking);
      if (kind === "counting") {
        const tick = () => pill.paint({ state: "counting", left: Math.max(1, Math.ceil((until - Date.now()) / 1000)) });
        until = Date.now() + DELAY;
        tick(); ticking = setInterval(tick, 1000);
      } else if (kind === "saved") pill.paint({ state: "saved", undo: edits.length > 0 });
      else if (kind === "error") pill.paint({ state: "error", message: text });
      else pill.paint(kind === "saving" ? { state: "saving" } : text ? { state: "note", label: text } : null);
    } });

  const redraw = () => {
    clear(preview, ta.value.trim() ? renderMarkdown(ta.value) : h("p.muted", "The preview shows here as you write."));
    count.textContent = ta.value.length > MAX_LEN * 0.8 ? `${ta.value.length.toLocaleString("en-US")} of ${MAX_LEN.toLocaleString("en-US")} characters` : "";
  };
  let soon = 0;
  ta.addEventListener("input", () => { auto.touch(); clearTimeout(soon); soon = setTimeout(redraw, 150); });

  async function undo() {
    try {
      await api("/api/edits/undo", { method: "POST", body: { ids: edits } });
      edits = [];
      await reload(); redraw();
      auto.say("idle");
      pill.paint({ state: "undone" });
    } catch (e) { toast(e.message, { error: true }); }
  }

  /** Someone else saved since this page last loaded or saved: nothing is overwritten. Both ways out keep the history. */
  async function conflict() {
    auto.hold();
    auto.say("error");
    pill.paint({ state: "error", label: "Not saved: someone else changed it", retry: false }); // what to do about it is in the box under it
    if (!pane.isConnected) { toast(`Not saved: someone else changed ${thing}`, { error: true, ms: 8000 }); return; } // already left
    const done = () => { auto.release(); conflictBox.hidden = true; };
    let adopt;
    try { adopt = await latest(); } catch (e) { toast(e.message, { error: true }); auto.release(); auto.touch(); return; } // it asks again in a moment
    clear(conflictBox, h("p", h("strong", `Someone else changed ${thing} while you were editing.`), " Your changes weren't saved, so theirs aren't lost."),
      h("div.conflict-acts",
        h("button", { type: "button", onclick: async () => {
          try { await reload(); } catch (e) { toast(e.message, { error: true }); return; }
          done(); redraw(); auto.say("idle", "Showing their version");
        } }, "Use their version (drop mine)"),
        h("button.primary", { type: "button", onclick: () => { adopt(); done(); return auto.save(); } }, "Keep mine (replace theirs)")),
      h("small.muted", "Replacing theirs is kept in the Edit log, so it can be undone."));
    conflictBox.hidden = false;
  }

  const pane = h("div.story-edit");
  const writeTab = h("button", { type: "button", "aria-pressed": "true", onclick: () => flip(false) }, "Write"), viewTab = h("button", { type: "button", "aria-pressed": "false", onclick: () => flip(true) }, "Preview");
  function flip(p) { pane.classList.toggle("show-preview", p); writeTab.setAttribute("aria-pressed", String(!p)); viewTab.setAttribute("aria-pressed", String(p)); if (p) redraw(); }
  pane.append(
    h("div.story-write", h("div.seg.story-flip", { role: "group", "aria-label": "Write or preview" }, writeTab, viewTab), markdownToolbar(ta), ta, count),
    h("div.story-read", h("h2.sr-only", "Preview"), preview));

  // Don't lose words: save when the page goes away or the address changes, whichever way it is left. `popstate` comes first, and
  // before the router's own listener ("capture"), so the page that opens next can wait for the save (editorSaved).
  const keep = (opts) => { if (auto.dirty()) lastSave = auto.save(opts); };
  const onHide = () => { if (!pane.isConnected) close(); else keep({ keepalive: true }); };
  const onHidden = () => { if (document.visibilityState === "hidden") onHide(); };
  const onAddress = () => { if (location.hash.split("?")[0] !== here()) { keep(); close(); } };
  function close() {
    window.removeEventListener("pagehide", onHide);
    document.removeEventListener("visibilitychange", onHidden);
    for (const ev of ["popstate", "hashchange"]) window.removeEventListener(ev, onAddress, true);
    auto.stop(); clearInterval(ticking);
  }
  window.addEventListener("pagehide", onHide);
  document.addEventListener("visibilitychange", onHidden);
  for (const ev of ["popstate", "hashchange"]) window.addEventListener(ev, onAddress, true);

  return {
    ta, pane, conflictBox, pill: pill.el,
    touch: auto.touch, save: auto.save, dirty: auto.dirty, conflict, redraw,
    saved: (ids) => { edits = ids || []; auto.say("saved", "✓ Saved"); },
    canUndo: (ids) => { edits = ids || []; },
    /** Save, then go to `href`. If it can't be saved it stays, and says why: the words are still here. */
    leave: async (href) => {
      const lack = auto.dirty() ? ready?.() : null;
      if (lack) { toast(lack, { error: true }); return; }
      await auto.save();
      if (!auto.dirty()) location.hash = href;
    },
    /** Leave without saving (Discard). */
    discard: (href) => { close(); location.hash = href; },
  };
}
