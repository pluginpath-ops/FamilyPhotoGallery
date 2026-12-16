// Files that aren't photos (docs/plans/attachments-stories-bios.md §5): which kinds are allowed, how big, and a check of a file's
// first bytes so a renamed program can't pass as a PDF. An allow-list, not a deny-list: anything not listed is refused.
// Shared by the Worker (which checks what was stored) and the browser (which refuses before uploading a big file for nothing).

export const MAX_FILE_BYTES = 90 * 1024 * 1024; // Cloudflare's 100 MB request body limit, with room for the headers

const RAW = ["cr2", "cr3", "crw", "nef", "nrw", "arw", "srf", "sr2", "dng", "raf", "orf", "rw2", "pef", "srw", "x3f", "3fr", "iiq", "mrw"];
const ZIPLIKE = ["zip", "docx", "xlsx", "odt", "ods"];

/** ext -> { kind, mime, sig }: `sig` names the check of the first bytes (see SIGNATURES). */
export const FILE_TYPES = Object.fromEntries([
  ...RAW.map((e) => [e, { kind: "raw", mime: "application/octet-stream", sig: "raw" }]),
  ["pdf", { kind: "pdf", mime: "application/pdf", sig: "pdf" }],
  ["doc", { kind: "document", mime: "application/msword", sig: "ole" }],
  ["docx", { kind: "document", mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", sig: "zip" }],
  ["odt", { kind: "document", mime: "application/vnd.oasis.opendocument.text", sig: "zip" }],
  ["rtf", { kind: "document", mime: "application/rtf", sig: "rtf" }],
  ["xls", { kind: "sheet", mime: "application/vnd.ms-excel", sig: "ole" }],
  ["xlsx", { kind: "sheet", mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", sig: "zip" }],
  ["ods", { kind: "sheet", mime: "application/vnd.oasis.opendocument.spreadsheet", sig: "zip" }],
  ["csv", { kind: "sheet", mime: "text/csv", sig: "text" }],
  ["txt", { kind: "text", mime: "text/plain", sig: "text" }],
  ["md", { kind: "text", mime: "text/markdown", sig: "text" }],
  ["tif", { kind: "image", mime: "image/tiff", sig: "tiff" }],
  ["tiff", { kind: "image", mime: "image/tiff", sig: "tiff" }],
  ["psd", { kind: "image", mime: "image/vnd.adobe.photoshop", sig: "psd" }],
  ["zip", { kind: "archive", mime: "application/zip", sig: "zip" }],
]);

export const KIND_LABEL = { raw: "RAW", pdf: "PDF", document: "Document", sheet: "Spreadsheet", text: "Text", image: "Image", archive: "Archive" };

const at = (b, i, s) => [...s].every((c, k) => b[i + k] === (typeof c === "number" ? c : c.charCodeAt(0)));
const starts = (b, ...parts) => at(b, 0, parts.join(""));
const tiff = (b) => (starts(b, "II") && ((b[2] === 0x2a && b[3] === 0) || (b[2] === 0x52 && (b[3] === 0x4f || b[3] === 0x53)) || (b[2] === 0x55 && b[3] === 0))) || (starts(b, "MM") && b[2] === 0 && b[3] === 0x2a);
const SIGNATURES = {
  pdf: (b) => { const s = String.fromCharCode(...b.slice(0, 1024)); return s.includes("%PDF-"); }, // viewers allow a little junk before it
  zip: (b) => b[0] === 0x50 && b[1] === 0x4b && (b[2] === 3 || b[2] === 5) && (b[3] === 4 || b[3] === 6),
  ole: (b) => [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1].every((x, i) => b[i] === x),
  rtf: (b) => starts(b, "{\\rtf"),
  tiff,
  psd: (b) => starts(b, "8BPS"),
  text: (b) => b.length > 0 && !b.slice(0, 4096).includes(0), // no NUL bytes: not a program or a picture under a text name
  raw: (b) => tiff(b) || starts(b, "FUJIFILMCCD-RAW") || starts(b, "FOVb") || at(b, 0, [0x49, 0x49, 0x1a, 0, 0, 0, "H", "E", "A", "P", "C", "C", "D", "R"]) || b[0] === 0 && at(b, 1, "MRM") || at(b, 4, "ftypcrx "),
};

export const fileExt = (name) => { const m = /\.([A-Za-z0-9]{1,5})$/.exec(String(name || "")); return m ? m[1].toLowerCase() : ""; };

/** null if these first bytes fit the type, else a sentence saying why not. */
export function checkFile(ext, head) {
  const t = FILE_TYPES[ext];
  if (!t) return "That kind of file isn't allowed here.";
  if (!head?.length) return "The file is empty.";
  if (!SIGNATURES[t.sig](head)) return `This doesn't look like a real .${ext} file, so it was refused.`;
  return null;
}

/** A name that is safe to show and to download as: no folders, no control characters, at most 120 characters, the extension kept. */
export function cleanFileName(name, ext) {
  let n = String(name ?? "").split(/[\\/]/).pop().replace(/[\u0000-\u001f\u007f<>:"|?*]/g, "").replace(/\s+/g, " ").trim().replace(/^\.+/, "");
  if (!n) n = `file.${ext}`;
  if (fileExt(n) !== ext) n = `${n}.${ext}`;
  if (n.length > 120) n = `${n.slice(0, 120 - ext.length - 1)}.${ext}`;
  return n;
}

export const humanBytes = (n) => (n < 1024 ? `${n} B` : n < 1024 ** 2 ? `${Math.round(n / 1024)} KB` : n < 1024 ** 3 ? `${(n / 1024 ** 2).toFixed(n < 10 * 1024 ** 2 ? 1 : 0)} MB` : `${(n / 1024 ** 3).toFixed(1)} GB`);
export { ZIPLIKE, RAW };
