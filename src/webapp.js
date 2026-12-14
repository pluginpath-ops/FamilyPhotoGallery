// The installable app (PWA) for this site: its manifest and icons, made per site so every deployment installs as its own
// app with its own name (SITE_TITLE, and SITE_SHORT_NAME under the icon) and colour (the Action colour set in Admin →
// Site → Appearance, else SITE_COLOR, or one worked out from the title). The manifest's share_target puts the app in
// Android's Share Sheet (see public/sw.js and src/share.js). Also the site's own action and attention colours for the page.
// Public, like /api/site: browsers fetch the manifest and icons without the sign-in cookie.
import { ACCEPT, shortName } from "../public/js/lib/sharing.js";
import { ROLE_DEFAULTS, siteColorCss } from "../public/js/lib/colors.js";

// Colours the white picture stands out on, different enough to tell apart on a home screen.
const PALETTE = ["#2f5fd0", "#0f766e", "#2e7d32", "#6d3fc0", "#a21caf", "#c0392b", "#b45309", "#3730a3", "#475569", "#be123c"];

/** "#rrggbb" for this site: SITE_COLOR if it is one, otherwise one of PALETTE picked by the title (so sites differ by default). */
export function siteColor(env) {
  const c = String(env.SITE_COLOR || "").trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(c)) return c;
  let h = 0x811c9dc5; // FNV-1a
  for (const ch of String(env.SITE_TITLE || "Family Photos")) h = Math.imul(h ^ ch.codePointAt(0), 0x01000193) >>> 0;
  return PALETTE[h % PALETTE.length];
}

const HEX = /^#[0-9a-f]{6}$/;
/** A stored colour setting if it is a "#rrggbb", else "" (not set). */
export const colorSetting = (v) => (HEX.test(String(v || "").trim().toLowerCase()) ? String(v).trim().toLowerCase() : "");

/** The action colour a site has before anyone picks one: its icon colour (SITE_COLOR), else the app's own blue. */
export const defaultAction = (env) => colorSetting(env.SITE_COLOR) || ROLE_DEFAULTS.action;

/**
 * The colours the page uses: { action, attention } from the stored settings (`stored`, as saved in Admin → Site →
 * Appearance), falling back to the site's icon colour and the default amber. Picked colours, never fitted ones: the
 * fitting (public/js/lib/colors.js) happens where they're drawn.
 */
export const siteColors = (env, stored = {}) => ({
  action: colorSetting(stored.action) || defaultAction(env),
  attention: colorSetting(stored.attention) || ROLE_DEFAULTS.attention,
});

const styleCache = new Map(); // "action/attention" -> the <style> element (fitting takes a few ms; a site has one pair)
/**
 * The <style id="site-colors"> the Worker puts into index.html's <head>, after app.css, so the page is drawn in the
 * site's colours from the first paint (no flash of the default blue). "" when both are app.css's defaults.
 */
export function siteColorsStyle(colors) {
  const key = `${colors.action}/${colors.attention}`;
  if (!styleCache.has(key)) {
    if (styleCache.size > 20) styleCache.clear();
    const css = siteColorCss(colors);
    styleCache.set(key, css ? `<style id="site-colors">\n${css}\n</style>` : "");
  }
  return styleCache.get(key);
}
/** A short tag for the colours, for the shell's ETag ("" for the defaults), so a new colour is a new page. */
export const siteColorsTag = (colors) => (siteColorsStyle(colors) ? `${colors.action.slice(1)}${colors.attention.slice(1)}` : "");

/** The app's name under its icon on the home screen and in Android's Share Sheet: SITE_SHORT_NAME if set (keep it to
 * about 12 characters, or Android cuts it off), otherwise worked out from the title (its first word if it is long). */
export function appShortName(env) {
  const set = String(env.SITE_SHORT_NAME || "").trim().slice(0, 30);
  return set || shortName(String(env.SITE_TITLE || "Family Photos"));
}

/**
 * The iPhone Shortcut's name, as it appears in the Share Sheet: SITE_SHORTCUT_NAME if set (each site its own, e.g.
 * "Send to Grandma's Album"), otherwise "Share to <title>". Shortcuts names a Shortcut after its file, so this is also
 * the file name the site serves it under (src/share.js) and the one scripts/build-shortcut.mjs writes.
 */
export function shortcutName(env) {
  const clean = (s) => String(s || "").replace(/[^\p{L}\p{N} '’._&!-]/gu, "").replace(/\s+/g, " ").trim().slice(0, 40);
  return clean(env.SITE_SHORTCUT_NAME) || clean(`Share to ${env.SITE_TITLE || "Family Photos"}`) || "Share to Photos";
}

// 180: iPhone home screen; 192 and 512: Android (manifest); 16 and 32: the browser tab's favicon and the page header's logo.
export const ICON_SIZES = [16, 32, 180, 192, 512];

/**
 * A site's own icon (optional): PNGs in its bucket at app/icon-<size>.png, made and uploaded by scripts/build-icons.mjs.
 * They are used only when SITE_ICON is set (any short tag, e.g. "1"; change it after uploading a new set so phones
 * fetch the new picture). Without it, or for a size that is missing or not a PNG of that size, the drawn icon is used.
 */
export const iconKey = (size) => `app/icon-${size}.png`;
export const iconTag = (env) => String(env.SITE_ICON || "").trim().replace(/[^A-Za-z0-9._-]/g, "").slice(0, 20);
/** The app's colour (home-screen icon, splash, title bar): the Action colour set in Appearance (`action`), else siteColor. */
export const appColor = (env, action) => colorSetting(action) || siteColor(env);
const iconVersion = (env, action) => appColor(env, action).slice(1) + (iconTag(env) ? `-${iconTag(env)}` : "");

/** The manifest; `action` is the stored Action colour setting ("" or missing: SITE_COLOR, as before). */
export function manifest(env, action) {
  const title = String(env.SITE_TITLE || "Family Photos");
  const color = appColor(env, action);
  const v = iconVersion(env, action); // in the icon address, so a new colour or icon set is a new icon for the phone
  return {
    id: "/",
    name: title,
    short_name: appShortName(env),
    description: `Share photos into ${title}`,
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: color, // the splash screen while the app opens: the icon on its own colour, not a white flash
    theme_color: color,
    icons: [192, 512].flatMap((s) => ["any", "maskable"].map((purpose) => ({ src: `/api/app/icon-${s}.png?v=${v}`, sizes: `${s}x${s}`, type: "image/png", purpose }))),
    share_target: {
      action: "/api/share-upload",
      method: "POST",
      enctype: "multipart/form-data",
      params: { files: [{ name: "photos", accept: ACCEPT }] },
    },
  };
}

/** GET /api/app/manifest.webmanifest */
export const manifestResponse = (env, action) => new Response(JSON.stringify(manifest(env, action), null, 1), {
  headers: { "content-type": "application/manifest+json; charset=utf-8", "cache-control": "public, max-age=3600" },
});

/**
 * The icon: the site's colour edge to edge (so Android can cut it to any shape), with a white sun and hills inside the
 * middle 60%, the same picture as the favicon. Everything stays inside the "maskable" safe circle (80% of the width).
 * Returns RGBA pixels. Edges are smoothed with 2×2 samples; cheap enough for a Worker (≈1 M point tests at 512 px).
 */
export function drawIcon(size, color) {
  const bg = [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16));
  const px = new Uint8Array(size * size * 4);
  const sun = { x: 0.40, y: 0.40, r: 0.075 };
  const hills = [[0.20, 0.72], [0.40, 0.50], [0.53, 0.63], [0.63, 0.54], [0.80, 0.72]];
  const ridge = (x) => { // the hills' top edge at x (0..1), or null outside them
    for (let i = 0; i < hills.length - 1; i++) {
      const [x0, y0] = hills[i], [x1, y1] = hills[i + 1];
      if (x >= x0 && x <= x1) return y0 + ((y1 - y0) * (x - x0)) / (x1 - x0);
    }
    return null;
  };
  const white = (x, y) => (x - sun.x) ** 2 + (y - sun.y) ** 2 <= sun.r * sun.r || (y <= 0.72 && (ridge(x) ?? 2) <= y);
  for (let j = 0; j < size; j++) for (let i = 0; i < size; i++) {
    let cover = 0;
    for (const [dx, dy] of [[0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]]) if (white((i + dx) / size, (j + dy) / size)) cover++;
    const o = (j * size + i) * 4, t = cover / 4;
    for (let k = 0; k < 3; k++) px[o + k] = Math.round(bg[k] * (1 - t) + 255 * t);
    px[o + 3] = 255;
  }
  return px;
}

let crcTable;
function crc32(parts) {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crcTable[n] = c >>> 0; }
  }
  let c = 0xffffffff;
  for (const u8 of parts) for (let i = 0; i < u8.length; i++) c = crcTable[(c ^ u8[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
const be32 = (n) => new Uint8Array([n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);
const ascii = (s) => new TextEncoder().encode(s);
function chunk(type, data) {
  const t = ascii(type);
  return [be32(data.length), t, data, be32(crc32([t, data]))];
}
const concat = (parts) => { const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0)); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out; };

/** RGBA pixels as a PNG (8-bit RGBA, no filtering, zlib from CompressionStream). */
export async function encodePng(px, w, h) {
  const raw = new Uint8Array(h * (w * 4 + 1));
  for (let y = 0; y < h; y++) raw.set(px.subarray(y * w * 4, (y + 1) * w * 4), y * (w * 4 + 1) + 1); // filter byte 0
  const z = new Uint8Array(await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream("deflate"))).arrayBuffer());
  const ihdr = concat([be32(w), be32(h), new Uint8Array([8, 6, 0, 0, 0])]);
  return concat([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), ...chunk("IHDR", ihdr), ...chunk("IDAT", z), ...chunk("IEND", new Uint8Array(0))]);
}

/** The site's uploaded icon for this size, if SITE_ICON is set and the object is a PNG of exactly that size (≤ 1 MB); else null. */
async function uploadedIcon(env, size) {
  if (!iconTag(env) || !env.BUCKET) return null;
  const obj = await env.BUCKET.get(iconKey(size)).catch(() => null);
  if (!obj) return null;
  const b = new Uint8Array(await new Response(obj.body).arrayBuffer()).slice();
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (b.length < 24 || b.length > 1 << 20 || sig.some((x, i) => b[i] !== x)) return null; // a PNG, by its bytes
  const dv = new DataView(b.buffer);
  if (String.fromCharCode(...b.subarray(12, 16)) !== "IHDR" || dv.getUint32(16) !== size || dv.getUint32(20) !== size) return null;
  return b;
}

/** GET /api/app/icon-<size>.png (`action`: the stored Action colour, as for the manifest) — kept in the edge cache, as drawing one takes a few milliseconds. */
export async function iconResponse(env, size, request, action) {
  if (!ICON_SIZES.includes(size)) return new Response("Not found", { status: 404 });
  const color = appColor(env, action);
  const cache = globalThis.caches?.default;
  const key = new Request(`${new URL(request.url).origin}/api/app/icon-${size}.png?c=${iconVersion(env, action)}`);
  const hit = await cache?.match(key).catch(() => null);
  if (hit) return hit;
  const png = (await uploadedIcon(env, size)) || (await encodePng(drawIcon(size, color), size, size));
  const res = new Response(png, {
    headers: { "content-type": "image/png", "cache-control": "public, max-age=604800", "x-content-type-options": "nosniff" },
  });
  await cache?.put(key, res.clone()).catch(() => {});
  return res;
}
