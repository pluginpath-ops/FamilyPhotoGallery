// A small markdown subset for stories and biographies (docs/plans/attachments-stories-bios.md, section 6.1).
//
// Supported: # / ## / ### headings (drawn as h2 to h4: the page's own title is the h1), paragraphs (a new line is a line
// break), **bold**, *italic* / _italic_, - / * / + bullets and 1. numbered lists (one level of nesting, two or more
// spaces), > quotes, and [text](address) links.
//
// Safety, by construction: this is a parser, not a converter. It turns text into a tree of plain objects and never
// produces HTML, so there is no raw HTML and nothing to sanitise afterwards ("<" is just a character). The browser draws
// the tree with text nodes (markdown-dom.js). Link addresses are checked against an allow list: http(s) and mailto, plus the
// five internal kinds (photo:12, person:3, file:7, album:2, story:9). Anything else is shown as plain text. Images by
// address are not supported at all.
//
// Cost: one pass over the text. Each marker looks for its closing marker once and remembers when there is none, so a
// hostile "*a *a *a …" or "[[[[…" cannot make it quadratic. Nesting is capped, and the text is cut at MAX_LEN.
//
// Reserved for later (not v1): a line holding only {1}, {2}… will show that linked photo full width. For now such a line is
// ordinary text (test/markdown.test.mjs pins this, so no story changes meaning when it arrives).

export const MAX_LEN = 100_000;
const MAX_DEPTH = 4;
export const INTERNAL_KINDS = ["photo", "person", "file", "album", "story"];

/** Where an internal link goes in the app. */
export function internalHref(kind, id) {
  switch (kind) {
    case "photo": return `#/?photo=${id}`;
    case "person": return `#/?person=${id}`;
    case "album": return `#/?album=${id}`;
    case "story": return `#/story/${id}`;
    case "file": return `/api/files/${id}/download`;
    default: return null;
  }
}

/**
 * Check a link address. Returns { kind: "web" | "mail" | "photo" | …, href, id? } or null when it isn't allowed.
 * Only an explicit, allowed scheme passes: no relative or protocol-relative addresses, no javascript:, data:, vbscript:,
 * and nothing that only looks like a scheme once an entity or control character is decoded (we decode nothing).
 */
export function safeLink(raw) {
  const s = String(raw ?? "").trim();
  if (!s || s.length > 2000 || /[\u0000-\u001f\u007f\s<>"'`\\]/.test(s)) return null;
  const internal = /^(photo|person|file|album|story):(\d{1,9})$/i.exec(s);
  if (internal) { const kind = internal[1].toLowerCase(), id = Number(internal[2]); return id > 0 ? { kind, id, href: internalHref(kind, id) } : null; }
  if (/^mailto:[^@\s]+@[^@\s]+$/i.test(s)) return { kind: "mail", href: s };
  if (/^https?:\/\//i.test(s)) {
    try { const u = new URL(s); if ((u.protocol === "https:" || u.protocol === "http:") && u.hostname) return { kind: "web", href: u.href }; } catch { /* not a link */ }
  }
  return null;
}

const isWordChar = (c) => c !== undefined && /[\p{L}\p{N}]/u.test(c);

/** Inline markup in one run of text -> nodes: { t: "text", v } | { t: "br" } | { t: "strong" | "em", c } | { t: "link", c, link }. */
function inline(src, depth = 0) {
  const out = [];
  let text = "";
  const flush = () => { if (text) { out.push({ t: "text", v: text }); text = ""; } };
  const none = new Set();            // markers with no closing marker anywhere after this point (so later ones needn't look)
  let nextBracket = -2;              // the first "]" at or after the last place we looked
  let nextParen = -2;
  const closeOf = (marker, from) => {
    if (none.has(marker)) return -1;
    const single = marker.length === 1;
    for (let j = from; j < src.length; j++) {
      const c = src[j];
      if (c === "\\") { j++; continue; }
      if (c !== marker[0]) continue;
      if (single) {
        if (src[j + 1] === marker) { j++; continue; }                 // a ** inside *…*
        if (marker === "_" && isWordChar(src[j + 1])) continue;       // snake_case
        return j;
      }
      if (src[j + 1] === marker[1]) return src[j + 2] === c ? j + 1 : j;   // ***x*** closes the em first, then the strong
    }
    none.add(marker);
    return -1;
  };

  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === "\\" && i + 1 < src.length && /[\\*_\[\]()#>`-]/.test(src[i + 1])) { text += src[++i]; continue; }
    if (c === "\n") { flush(); out.push({ t: "br" }); continue; }
    if (depth < MAX_DEPTH && (c === "*" || c === "_")) {
      const double = src[i + 1] === c && c === "*";
      const marker = double ? "**" : c;
      const start = i + marker.length;
      const canOpen = c === "*" || !isWordChar(src[i - 1]);
      const k = canOpen && src[start] !== undefined && !/\s/.test(src[start]) ? closeOf(marker, start) : -1;
      if (k > start) {
        flush();
        out.push({ t: double ? "strong" : "em", c: inline(src.slice(start, k), depth + 1) });
        i = k + marker.length - 1;
        continue;
      }
    }
    if (c === "[" && depth < MAX_DEPTH) {
      if (nextBracket < i) nextBracket = src.indexOf("]", i + 1);
      const j = nextBracket;
      if (j > i && src[j + 1] === "(") {
        if (nextParen < j + 2) nextParen = src.indexOf(")", j + 2);
        const k = nextParen;
        if (k > j + 1) {
          const link = safeLink(src.slice(j + 2, k));
          if (link) {
            flush();
            const label = src.slice(i + 1, j);
            out.push({ t: "link", link, c: label.trim() ? inline(label, MAX_DEPTH) : [{ t: "text", v: src.slice(j + 2, k).trim() }] });
            i = k;
            continue;
          }
        }
      }
    }
    text += c;
  }
  flush();
  return out;
}

const LIST_ITEM = /^(\s*)([-*+]|\d{1,3}[.)])\s+(.*)$/;

/** Text -> blocks: { t: "h", level, c } | { t: "p", c } | { t: "ul" | "ol", items: [{ c, sub?: { t, items } }] } | { t: "quote", blocks }. */
export function parseMarkdown(text, { quotes = true } = {}) {
  const lines = String(text ?? "").slice(0, MAX_LEN).replace(/\r\n?/g, "\n").split("\n");
  const blocks = [];
  let para = [];
  const endPara = () => { if (para.length) { blocks.push({ t: "p", c: inline(para.join("\n")) }); para = []; } };
  for (let n = 0; n < lines.length; n++) {
    const line = lines[n];
    if (!line.trim()) { endPara(); continue; }
    const head = /^(#{1,3})\s+(.+?)\s*#*\s*$/.exec(line);
    if (head) { endPara(); blocks.push({ t: "h", level: head[1].length + 1, c: inline(head[2]) }); continue; }
    if (quotes && /^\s{0,3}>/.test(line)) {
      endPara();
      const inner = [];
      for (; n < lines.length && /^\s{0,3}>/.test(lines[n]); n++) inner.push(lines[n].replace(/^\s{0,3}>\s?/, ""));
      n--;
      blocks.push({ t: "quote", blocks: parseMarkdown(inner.join("\n"), { quotes: false }) });
      continue;
    }
    const item = LIST_ITEM.exec(line);
    if (item) {
      endPara();
      const ordered = /\d/.test(item[2]);
      const list = { t: ordered ? "ol" : "ul", items: [] };
      let last = null;
      for (; n < lines.length; n++) {
        const m = LIST_ITEM.exec(lines[n]);
        if (!m) break;
        const nested = m[1].replace(/\t/g, "  ").length >= 2 && last;
        const kind = /\d/.test(m[2]) ? "ol" : "ul";
        if (nested) {
          if (!last.sub) last.sub = { t: kind, items: [] };
          last.sub.items.push({ c: inline(m[3]) });
        } else {
          if (kind !== list.t && list.items.length) break;          // a bullet list turning into a numbered one is a new list
          last = { c: inline(m[3]) };
          list.items.push(last);
        }
      }
      n--;
      blocks.push(list);
      continue;
    }
    para.push(line.trim());
  }
  endPara();
  return blocks;
}

const inlineText = (nodes) => nodes.map((x) => (x.t === "text" ? x.v : x.t === "br" ? " " : inlineText(x.c))).join("");

/** The words of a text without any markup, for search and previews. */
export function plainText(textOrBlocks) {
  const blocks = typeof textOrBlocks === "string" ? parseMarkdown(textOrBlocks) : textOrBlocks;
  const parts = [];
  const walk = (bs) => {
    for (const b of bs) {
      if (b.t === "quote") walk(b.blocks);
      else if (b.items) for (const it of b.items) { parts.push(inlineText(it.c)); if (it.sub) walk([it.sub]); }
      else parts.push(inlineText(b.c));
    }
  };
  walk(blocks);
  return parts.join("\n").trim();
}

/** The things a text links to inside the gallery, once each: [{ kind: "photo", id: 345 }, …] in the order they appear. */
export function internalLinks(textOrBlocks) {
  const blocks = typeof textOrBlocks === "string" ? parseMarkdown(textOrBlocks) : textOrBlocks;
  const seen = new Set(), out = [];
  const inl = (nodes) => {
    for (const x of nodes) {
      if (x.t === "link" && x.link.id) { const key = `${x.link.kind}:${x.link.id}`; if (!seen.has(key)) { seen.add(key); out.push({ kind: x.link.kind, id: x.link.id }); } }
      if (x.c) inl(x.c);
    }
  };
  const walk = (bs) => {
    for (const b of bs) {
      if (b.t === "quote") walk(b.blocks);
      else if (b.items) for (const it of b.items) { inl(it.c); if (it.sub) walk([it.sub]); }
      else inl(b.c);
    }
  };
  walk(blocks);
  return out;
}

/** The first paragraph's plain text, cut at a word, for list rows and a person's teaser. */
export function firstParagraph(text, max = 200) {
  const blocks = parseMarkdown(text);
  const p = blocks.find((b) => b.t === "p" || b.t === "quote" || b.items);
  const s = p ? plainText([p]).replace(/\s+/g, " ") : "";
  if (s.length <= max) return s;
  const cut = s.slice(0, max);
  return cut.slice(0, Math.max(cut.lastIndexOf(" "), max - 20)).trimEnd() + "…";
}
