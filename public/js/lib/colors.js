// Colour roles: from one chosen colour (a site's action or attention colour, or a fixed semantic one) work out the
// shades actually drawn, each checked against what it sits on (WCAG 2.x contrast). For the page, the Worker and
// scripts/gen-role-css.mjs alike, so no DOM APIs here. The rule is docs/plans/design-pass.md, part 1a; it is the
// design pass's tools/oklch.mjs, except that ratios are compared unrounded (so a 2.995 no longer passes as 3).
//
// A colour is made readable by moving its OKLCH lightness in 0.01 steps (darker on the light theme, lighter on the dark
// one), keeping its hue and chroma (chroma drops only to stay inside sRGB), until it reaches the target. Yellows
// (80–115°) lean toward amber (65°) as they darken, since a darkened yellow reads as olive.

/** The two backgrounds the roles are fitted against. */
export const THEME_BG = { light: "#ffffff", dark: "#16171a" };
/** The grey surface (--bg-2: cards, panels, fields) in each theme. Text and lines must pass on it as well as on the page. */
export const THEME_BG2 = { light: "#f3f4f6", dark: "#202227" };
/** Dark text on light fills (white is the other choice). */
export const ON_DARK = "#14161a";
/** Every ratio is fitted to this, a little over WCAG's 4.5:1, so rounding never lands a pair just under it. */
export const TEXT_MIN = 4.6;
/** Rings, outlines and shapes with no text (WCAG 1.4.11). */
export const LINE_MIN = 3;
/** The colour each role is made from, as baked into public/app.css. A site can change action and attention (Admin → Site →
 * Appearance); the Worker then inlines the difference (siteColorCss). Action's default for a site is its icon colour, SITE_COLOR. */
export const ROLE_DEFAULTS = { action: "#3a6ff7", attention: "#f5a524", danger: "#d33a2c", success: "#1f9d55" };
/** Action and attention hues closer than this (degrees, OKLCH) look alike: buttons and alerts would blur together. */
export const HUE_MIN_GAP = 30;

const parse = (hex) => {
  let h = String(hex).trim().replace(/^#/, "");
  if (h.length === 3) h = [...h].map((c) => c + c).join("");
  if (!/^[0-9a-f]{6}$/i.test(h)) throw new Error(`Not a colour: ${hex}`);
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
};
const toHex = (rgb) => "#" + rgb.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("");
const norm = (hex) => toHex(parse(hex));
/** "#rrggbb" (lower case) for "#RGB", "rrggbb", " #RrGgBb " and the like; null if it isn't a colour. */
export const normHex = (hex) => { try { return norm(hex); } catch { return null; } };

const luminance = (rgb) => {
  const [r, g, b] = rgb.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

/** WCAG 2.x contrast ratio of two "#rrggbb" colours (1 to 21). */
export function contrast(a, b) {
  const [x, y] = [luminance(parse(a)), luminance(parse(b))].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

const lin = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
const unlin = (v) => { const x = v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055; return Math.round(Math.min(1, Math.max(0, x)) * 255); };

/** "#rrggbb" → [L, C, h] in OKLCH, h in radians. */
export function toOklch(hex) {
  const [r, g, b] = parse(hex).map(lin);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return [L, Math.hypot(A, B), Math.atan2(B, A)];
}

/** [L, C, h] → "#rrggbb", lowering the chroma until the colour fits in sRGB. */
export function fromOklch([L, C, H]) {
  for (let c = C; c >= 0; c -= 0.005) {
    const A = c * Math.cos(H), B = c * Math.sin(H);
    const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
    const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
    const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
    const rgb = [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];
    if (rgb.every((v) => v >= -0.001 && v <= 1.001)) return "#" + rgb.map((v) => unlin(v).toString(16).padStart(2, "0")).join("");
  }
  return "#000000";
}

/**
 * The nearest shade of `hex` that reaches `minRatio` against `bgHex`: the colour itself if it already does, otherwise
 * its OKLCH lightness moved down (`darker`) or up in 0.01 steps, same hue (yellows lean to amber as they darken).
 */
export function fitColor(hex, bgHex, minRatio, darker) {
  hex = norm(hex);
  if (contrast(hex, bgHex) >= minRatio) return hex;
  const [L, C, H] = toOklch(hex);
  const deg = (H * 180 / Math.PI + 360) % 360, yellow = darker && deg > 80 && deg < 115;
  for (let d = 0.01; d <= 1; d += 0.01) {
    const h = yellow ? (deg - Math.min(1, d / 0.35) * (deg - 65)) * Math.PI / 180 : H;
    const x = fromOklch([darker ? L - d : L + d, C, h]);
    if (contrast(x, bgHex) >= minRatio) return x;
  }
  return darker ? "#000000" : "#ffffff";
}

/** `p` of `a` over `b` (both "#rrggbb"), in sRGB. */
const mix = (a, b, p) => toHex(parse(a).map((v, i) => v * p + parse(b)[i] * (1 - p)));

/**
 * The shades of one role colour for a theme ("light" or "dark"):
 * - text: on the page background and the grey surface (--bg-2), ≥4.6:1
 * - fill + on: a filled button or badge and its label (white or near-black, whichever contrasts more); the fill keeps
 *   the chosen colour unless its label needs it moved, since only the label has to pass
 * - tint + onTint: a 13% (light) / 20% (dark) wash and text fitted to ≥4.6:1 on it
 * - line: rings, outlines and shapes with no text, ≥3:1 on the page background and the grey surface
 */
export function roleColors(hex, theme = "light") {
  hex = norm(hex);
  const bg = THEME_BG[theme] || THEME_BG.light, darker = bg === THEME_BG.light;
  // --bg-2 is the harder of the two surfaces in both themes (darker in light, lighter in dark), so fitting to it covers --bg.
  const bg2 = darker ? THEME_BG2.light : THEME_BG2.dark;
  const text = fitColor(hex, bg2, TEXT_MIN, darker);
  let fill = hex;
  const on = contrast("#ffffff", fill) >= contrast(ON_DARK, fill) ? "#ffffff" : ON_DARK;
  if (contrast(on, fill) < TEXT_MIN) fill = fitColor(fill, on, TEXT_MIN, on === "#ffffff");
  const tint = mix(hex, bg, darker ? 0.13 : 0.2);
  const onTint = fitColor(text, tint, TEXT_MIN, darker);
  const line = fitColor(hex, bg2, LINE_MIN, darker);
  return { text, fill, on, tint, onTint, line };
}

/** The CSS custom properties for one role, e.g. roleCss("action", "#3a6ff7", "light") → "--action-text: …; …". */
export function roleCss(name, hex, theme) {
  const r = roleColors(hex, theme);
  return [["text", r.text], ["fill", r.fill], ["on", r.on], ["tint", r.tint], ["on-tint", r.onTint], ["line", r.line]]
    .map(([k, v]) => `--${name}-${k}: ${v};`).join(" ");
}

/**
 * The CSS that gives a site its own action and attention colours: the role lines for the light theme, dark by the system
 * (unless the page is set to light) and dark by choice, with the same selectors as app.css's three token blocks, so the
 * same precedence holds. Placed after app.css, it wins. Roles at their app.css default are left out (all = true keeps
 * them, for a preview that has to override a site's own block); "" when nothing differs.
 */
export function siteColorCss({ action, attention } = {}, all = false) {
  const roles = Object.entries({ action, attention }).map(([name, hex]) => [name, normHex(hex)])
    .filter(([name, hex]) => hex && (all || hex !== ROLE_DEFAULTS[name]));
  if (!roles.length) return "";
  const lines = (theme) => roles.map(([name, hex]) => roleCss(name, hex, theme)).join(" ");
  const dark = lines("dark");
  return `:root { ${lines("light")} }\n@media (prefers-color-scheme: dark) { :root:not([data-theme="light"]) { ${dark} } }\n:root[data-theme="dark"] { ${dark} }`;
}

/** How far apart two colours' hues are, in degrees (0 to 180, OKLCH); null if either is too grey to have a hue. */
export function hueGap(a, b) {
  const [, ca, ha] = toOklch(norm(a)), [, cb, hb] = toOklch(norm(b));
  if (ca < 0.04 || cb < 0.04) return null;
  const d = Math.abs(ha - hb) * 180 / Math.PI % 360;
  return Math.min(d, 360 - d);
}
