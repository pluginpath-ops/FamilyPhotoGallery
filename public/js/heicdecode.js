// Decoding a HEIC in the browser, so the copies the site shows (2048 px, phone-size, thumbnail) can be made from it.
// Safari (and any browser with an operating-system HEIC decoder) opens it natively; everywhere else libheif, a WebAssembly
// build of the HEIC decoder (about 2 MB, vendored in /vendor/libheif/, fetched only when a HEIC is first dropped).
// Nothing is sent anywhere: the picture is decoded on this computer or phone, like every other step of an upload.

const LIB = "/vendor/libheif/libheif-bundle.mjs";
let lib = null;

// One decode at a time: a 12-megapixel photo is about 48 MB of pixels while it's being converted (and libheif has its
// own memory on top), which three at once could push a phone over its limit. The rest of an upload carries on meanwhile.
let tail = Promise.resolve();
const alone = (fn) => { const run = tail.then(fn, fn); tail = run.catch(() => {}); return run; };

async function native(bytes) {
  if (!globalThis.createImageBitmap) return null;
  try {
    // No imageOrientation option: HEIC says how it's turned in the container, which the decoder applies by default.
    const bmp = await createImageBitmap(new Blob([bytes], { type: "image/heic" }));
    if (bmp.width > 0 && bmp.height > 0) return bmp;
    bmp.close?.();
  } catch (e) { if (/memory|allocat/i.test(`${e?.name} ${e?.message}`)) throw e; }
  return null;
}

async function viaLibheif(bytes) {
  if (!lib) {
    try { lib = await (await import(LIB)).default(); }
    catch { throw Object.assign(new Error("This browser can't open HEIC photos. Use Safari, or export them as JPEG first."), { final: true }); }
  }
  try {
    const [image] = new lib.HeifDecoder().decode(bytes);
    if (!image) throw Object.assign(new Error("Couldn't read this HEIC photo."), { final: true });
    const w = image.get_width(), h = image.get_height();
    const canvas = document.createElement("canvas");
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext("2d");
    const pixels = ctx.createImageData(w, h);
    await new Promise((res, rej) => image.display(pixels, (r) => (r ? res() : rej(Object.assign(new Error("Couldn't read this HEIC photo."), { final: true })))));
    ctx.putImageData(pixels, 0, 0);
    image.free?.();
    return canvas;
  } catch (e) {
    lib = null; // a decoder that ran out of memory can't be trusted again: the next try starts a fresh one
    throw e;
  }
}

/** The decoded picture, upright (an ImageBitmap or canvas): { source, width, height }. Throws a readable error if it can't. */
export function decodeHeic(bytes) {
  return alone(async () => {
    const source = (await native(bytes)) || (await viaLibheif(bytes));
    return { source, width: source.width, height: source.height };
  });
}
