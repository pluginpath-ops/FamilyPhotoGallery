// Browser-side image work: decode, orient, resize, encode JPEG, hash.
import { orientationParts, orientationFromParts, swapsAxes, stripJpeg } from "./lib/jpeg.js";
import { grid } from "./lib/phash.js";
import { state } from "./api.js";

export const THUMB_H = 480;     // thumbnail height (upright)
export const DISPLAY_MAX = 2048; // display copy long edge
const QUALITY = 0.82;        // display copy (and face crops)
const THUMB_QUALITY = 0.7;   // grid thumbnails: about 52 KB instead of 69 KB at 0.82, no visible difference at grid size.
                             // Appearance fingerprints are taken from the thumbnail before it's compressed, so this doesn't touch them.
// Phone-size copy (what the viewer shows first): a site setting, 1024 px at quality 0.75 (about 100 KB) unless the
// admin changed it in Admin → Library tools → Phone-size copies.
export const midSpec = () => ({ edge: 1024, quality: 0.75, ...(state.me?.mid || {}) });

export async function sha256Hex(data) {
  if (!globalThis.crypto?.subtle) throw new Error("Uploading needs a secure connection: open this site with https:// at the start of the address.");
  const buf = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Decode stripped JPEG bytes (no EXIF, so the browser won't rotate them). */
async function decode(bytes) {
  const blob = new Blob([bytes], { type: "image/jpeg" });
  if (window.createImageBitmap) {
    try { return await createImageBitmap(blob, { imageOrientation: "none" }); } catch {}
  }
  const img = new Image();
  img.src = URL.createObjectURL(blob);
  await img.decode();
  return img;
}

/** Draw `src` upright (applying EXIF `orientation`) into a canvas no larger than the given box. */
function drawOriented(src, orientation, maxW, maxH) {
  const [turns, mirror] = orientationParts(orientation);
  const sw = src.width, sh = src.height;
  const uprightW = swapsAxes(orientation) ? sh : sw, uprightH = swapsAxes(orientation) ? sw : sh;
  const scale = Math.min(1, maxW / uprightW, maxH / uprightH);
  const cw = Math.max(1, Math.round(uprightW * scale)), ch = Math.max(1, Math.round(uprightH * scale));
  const canvas = document.createElement("canvas");
  canvas.width = cw; canvas.height = ch;
  const ctx = canvas.getContext("2d");
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.translate(cw / 2, ch / 2);
  ctx.rotate((turns * Math.PI) / 2);
  if (mirror) ctx.scale(-1, 1);
  const dw = turns % 2 ? ch : cw, dh = turns % 2 ? cw : ch; // destination size before rotation
  ctx.drawImage(src, -dw / 2, -dh / 2, dw, dh);
  return canvas;
}

/** Halve repeatedly before the final draw, so large downscales stay sharp. */
function stepDown(src, targetLong) {
  let cur = src;
  while (Math.max(cur.width, cur.height) > targetLong * 2.5) {
    const c = document.createElement("canvas");
    c.width = Math.round(cur.width / 2); c.height = Math.round(cur.height / 2);
    const ctx = c.getContext("2d");
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(cur, 0, 0, c.width, c.height);
    cur = c;
  }
  return cur;
}

async function encode(canvas, quality = QUALITY) {
  const blob = await new Promise((res) => canvas.toBlob(res, "image/jpeg", quality));
  // Canvas encoders add a JFIF header; strip it so derived files carry no metadata either.
  const { bytes } = stripJpeg(new Uint8Array(await blob.arrayBuffer()));
  return { bytes, sha: await sha256Hex(bytes), w: canvas.width, h: canvas.height };
}

/**
 * The grey grid that appearance fingerprints are made from (lib/phash.js), from a canvas or decoded image.
 * Uploads use the thumbnail canvas and older photos their thumbnail file, so both see the same picture.
 */
export function appearanceGrid(src) {
  const scale = Math.min(1, 640 / Math.max(src.width, src.height));
  const w = Math.max(1, Math.round(src.width * scale)), h = Math.max(1, Math.round(src.height * scale));
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(src, 0, 0, w, h);
  return grid(ctx.getImageData(0, 0, w, h).data, w, h);
}

/** The phone-size copy of an upright image (a display copy canvas or decoded display file): { bytes, sha, w, h, edge, quality }. */
export async function renderMid(upright, { edge, quality } = midSpec()) {
  return { ...(await encode(drawOriented(stepDown(upright, edge), 1, edge, edge), quality)), edge, quality };
}

/** The phone-size copy and thumbnail made from an upright display canvas, plus the thumbnail's appearance grid. */
async function fromDisplay(display) {
  const thumb = drawOriented(stepDown(display, THUMB_H * 2), 1, THUMB_H * 4, THUMB_H);
  return { display: await encode(display), mid: await renderMid(display), thumb: await encode(thumb, THUMB_QUALITY), grid: appearanceGrid(thumb) };
}

/** Make the upright display, phone-size and thumbnail copies from stripped original bytes, and the thumbnail's appearance grid. */
export async function renderDerivatives(bytes, orientation) {
  return renderDerivativesFrom(await decode(bytes), orientation);
}

/** The same from an already decoded image (an ImageBitmap, image or canvas), which is closed afterwards. */
export async function renderDerivativesFrom(src, orientation) {
  const display = drawOriented(stepDown(src, DISPLAY_MAX), orientation, DISPLAY_MAX, DISPLAY_MAX);
  src.close?.();
  return fromDisplay(display);
}

/**
 * A decoded picture from a file the browser opens itself (HEIC in Safari, PNG, GIF, WebP, AVIF): an ImageBitmap, upright
 * (the browser applies the file's own rotation), or null if this browser can't open it. Only the first frame of a GIF.
 */
export async function decodeNative(bytes, mime) {
  if (!globalThis.createImageBitmap) return null;
  try {
    const bmp = await createImageBitmap(new Blob([bytes], { type: mime }));
    if (bmp.width > 0 && bmp.height > 0) return bmp;
    bmp.close?.();
  } catch (e) { if (/memory|allocat/i.test(`${e?.name} ${e?.message}`)) throw e; }
  return null;
}

/**
 * The copies for a photo whose 2048 px JPEG was made elsewhere (the Worker, for a HEIC this browser can't open): that file
 * is the display copy as it is (not recompressed), and the phone-size copy and thumbnail are made from it here.
 */
export async function renderFromDisplay(jpeg) {
  const { bytes } = stripJpeg(jpeg);
  const canvas = drawOriented(await decode(bytes), 1, DISPLAY_MAX, DISPLAY_MAX);
  const thumb = drawOriented(stepDown(canvas, THUMB_H * 2), 1, THUMB_H * 4, THUMB_H);
  return {
    display: { bytes, sha: await sha256Hex(bytes), w: canvas.width, h: canvas.height },
    mid: await renderMid(canvas), thumb: await encode(thumb, THUMB_QUALITY), grid: appearanceGrid(thumb),
  };
}

/**
 * Turn the copies the site shows by `delta` quarter turns clockwise, starting from the current display copy (an
 * upright decoded image, about 350 KB to download) rather than the original (often 4-12 MB). The original is never
 * changed: its orientation is metadata, written into downloads.
 */
export async function renderTurned(upright, delta) {
  return fromDisplay(drawOriented(upright, orientationFromParts(delta, false), DISPLAY_MAX, DISPLAY_MAX));
}

/** Crop a region (normalised to the upright display copy) into a small square JPEG. Used for face crops. */
export async function cropJpeg(source, box, size = 160) {
  const canvas = document.createElement("canvas");
  canvas.width = size; canvas.height = size;
  const ctx = canvas.getContext("2d");
  ctx.imageSmoothingQuality = "high";
  const W = source.width, H = source.height;
  const side = Math.max(box.w * W, box.h * H) * 1.3;
  const cx = (box.x + box.w / 2) * W, cy = (box.y + box.h / 2) * H;
  ctx.fillStyle = "#888";
  ctx.fillRect(0, 0, size, size);
  ctx.drawImage(source, cx - side / 2, cy - side / 2, side, side, 0, 0, size, size);
  return encode(canvas);
}
