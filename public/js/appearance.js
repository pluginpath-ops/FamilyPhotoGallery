// Admin → Site → Appearance: the site's action and attention colours (docs/design.md, "Per-site colours, always
// readable"). Each is stored as picked; lib/colors.js fits it to the nearest readable shade in light and dark, the same
// code the Worker uses to inline the site's colours into the page. While choosing, the whole app shows the fitted
// colours (a temporary <style>); Cancel or leaving the page puts them back.
import { api } from "./api.js";
import { h, clear, toast, icon } from "./ui.js";
import { rowsCard, settingRow } from "./lib/rows.js";
import { roleColors, siteColorCss, hueGap, normHex, HUE_MIN_GAP } from "./lib/colors.js";

const PREVIEW_ID = "site-colors-preview";
const ROLES = ["action", "attention"];
const TOKENS = [["text", "text"], ["fill", "fill"], ["on", "on"], ["tint", "tint"], ["on-tint", "onTint"], ["line", "line"]];
const same = (a, b) => ROLES.every((r) => a[r] === b[r]);

/** The page's own preview style: the fitted colours for `colors`, or none. */
function showOnPage(colors) {
  let el = document.getElementById(PREVIEW_ID);
  if (!colors) { el?.remove(); return; }
  if (!el) el = document.head.appendChild(h(`style#${PREVIEW_ID}`));
  el.textContent = siteColorCss(colors, true);
}

/** After saving: the page's inlined site colours (as the Worker would now send them) take over from the preview. */
function keepOnPage(colors) {
  const css = siteColorCss(colors);
  let el = document.getElementById("site-colors");
  if (!css) el?.remove();
  else {
    if (!el) el = document.head.appendChild(h("style#site-colors"));
    el.textContent = css;
  }
  showOnPage(null);
}

/** A swatch and its hex, for the notes. */
const swatch = (hex) => [h("span.swatch", { "aria-hidden": "true", style: { background: hex } }), " ", h("code", hex)];

/** "Adjusted so text stays readable: …" for one colour, or null if it is used as it is. */
function adjustedNote(role, hex) {
  const L = roleColors(hex, "light"), D = roleColors(hex, "dark");
  const [verb, fills] = role === "action" ? ["links use", "buttons"] : ["text uses", "badges"];
  const parts = [];
  if (L.text !== hex) parts.push([`${verb} `, swatch(L.text), " in light"]);
  if (D.text !== hex) parts.push([`${verb} `, swatch(D.text), " in dark"]);
  if (L.fill !== hex) parts.push([`${fills} use `, swatch(L.fill)]);
  if (!parts.length) return null;
  if (L.on !== "#ffffff") parts.push(`${fills} get dark text`);
  const said = parts.flatMap((p, i) => (i ? ["; ", p] : [p]));
  const darkAsIs = D.text === hex && D.fill === hex ? " The dark theme uses your colour as it is." : "";
  return h("p.color-note", icon("info"), h("span", h("strong", "Adjusted so text stays readable: "), said, ".", darkAsIs));
}

/** The warning when the two hues are close, or null. Saving is still allowed. */
function hueWarning(colors) {
  const gap = hueGap(colors.action, colors.attention);
  if (gap === null || gap >= HUE_MIN_GAP) return null;
  return h("p.color-note.warn", icon("info"), h("span", h("strong", "Close to the action colour. "),
    `Buttons and “look here” counts would look alike: the two hues are ${Math.round(gap)}° apart. Pick one at least ${HUE_MIN_GAP}° away on the colour wheel. You can still save it.`));
}

/** One theme of the preview: a main button, a link, a count and a "look here" chip, in that theme's colours. */
function previewPanel(theme, colors) {
  const el = h(`div.pv.pv-${theme}`,
    h("span.pv-name", theme === "light" ? "Light" : "Dark"),
    h("div.pv-row",
      h("button.primary", { type: "button", tabindex: "-1" }, "Show photos"),
      h("a", { href: "#/admin/appearance", tabindex: "-1", onclick: (e) => e.preventDefault() }, "See all"),
      h("span.pv-admin", "Admin", h("span.count-badge", "3")),
      h("span.pv-chip", "9 need info")));
  for (const role of ROLES) {
    const r = roleColors(colors[role], theme);
    for (const [k, prop] of TOKENS) el.style.setProperty(`--${role}-${k}`, r[prop]);
  }
  return el;
}

export async function renderAppearance(body) {
  const s = await api("/api/admin/settings");
  const c = s.colors;
  const defaults = { action: c.default_action, attention: c.default_attention };
  let saved = { action: c.action || defaults.action, attention: c.attention || defaults.attention };
  const cur = { ...saved };

  const notes = { action: h("div.set-extra"), attention: h("div.set-extra") };
  const preview = h("div.pv-pair");
  const cancel = h("button", { type: "button", onclick: () => { set(saved); } }, "Cancel");
  const reset = h("button", { type: "button", title: `Action back to ${c.default_is_icon ? "the site's icon colour" : "the app's blue"}, attention back to amber`, onclick: () => set(defaults) },
    c.default_is_icon ? "Reset to icon colour" : "Reset to default colours");
  const save = h("button.primary", { type: "button", onclick: () => store() }, "Save");

  const pickers = {};
  const picker = (role, label) => {
    const color = h("input", { type: "color", value: cur[role], "aria-label": `${label}: pick` });
    const hex = h("input.hex", { type: "text", value: cur[role], maxlength: "7", spellcheck: "false", autocomplete: "off", "aria-label": `${label}: hex code` });
    color.addEventListener("input", () => set({ [role]: color.value }));
    hex.addEventListener("input", () => {
      const ok = /^#?[0-9a-f]{6}$/i.test(hex.value.trim());
      hex.toggleAttribute("aria-invalid", !ok && !/^#?[0-9a-f]{0,5}$/i.test(hex.value.trim()));
      if (ok) set({ [role]: normHex(hex.value) }, hex);
    });
    hex.addEventListener("change", () => { // "#abc" works too; anything else goes back to the colour in use
      const v = normHex(hex.value);
      hex.removeAttribute("aria-invalid");
      if (v) set({ [role]: v });
      else hex.value = cur[role];
    });
    pickers[role] = { color, hex };
    return [color, hex];
  };

  /** Change one or both colours and show them everywhere (notes, preview, the page itself). */
  function set(next, typing = null) {
    Object.assign(cur, next);
    for (const role of ROLES) {
      pickers[role].color.value = cur[role];
      if (pickers[role].hex !== typing) pickers[role].hex.value = cur[role];
    }
    clear(notes.action, adjustedNote("action", cur.action));
    clear(notes.attention, adjustedNote("attention", cur.attention), hueWarning(cur));
    clear(preview, previewPanel("light", cur), previewPanel("dark", cur));
    showOnPage(same(cur, saved) ? null : cur);
    const changed = !same(cur, saved);
    cancel.disabled = save.disabled = !changed;
    reset.disabled = same(cur, defaults);
  }

  async function store() {
    const value = (role) => (cur[role] === defaults[role] ? "" : cur[role]); // the default follows the icon colour if that changes
    try {
      save.disabled = true;
      await api("/api/admin/settings", { method: "POST", body: { color_action: value("action"), color_attention: value("attention") } });
      saved = { ...cur };
      keepOnPage(cur);
      toast("Saved. Everyone sees the new colours within a minute.");
      set({});
    } catch (e) { toast(e.message, { error: true }); set({}); }
  }

  // Leaving the page without saving puts the site's colours back.
  const leave = () => {
    if (location.hash.startsWith("#/admin/appearance")) return;
    showOnPage(null);
    window.removeEventListener("hashchange", leave);
  };
  window.addEventListener("hashchange", leave);

  clear(body,
    rowsCard(null,
      settingRow({ name: "Action colour", key: "action",
        hint: `Main buttons, links, selection. Starts as ${c.default_is_icon ? "the site's icon colour" : "the app's blue"}.`,
        more: "Any colour works: where it would be hard to read, the app uses the nearest shade that is readable, in light and in dark, and says so here. The app icon on phones takes this colour too.",
        control: picker("action", "Action colour") }),
      notes.action,
      settingRow({ name: "Attention colour", key: "attention", hint: "Counts, “look here” chips, questions.",
        control: picker("attention", "Attention colour") }),
      notes.attention),
    rowsCard("Preview",
      h("div.set-extra", preview, h("p.muted", "The whole app shows these colours while you choose. Cancel, or leaving this page, puts them back."))),
    h("div.appearance-actions", cancel, reset, save));
  set({});
}
