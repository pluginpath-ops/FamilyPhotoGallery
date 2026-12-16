// Draws parseMarkdown's tree with the app's h() helper: text nodes and elements only, never innerHTML.
import { h } from "../ui.js";
import { parseMarkdown } from "./markdown.js";

/**
 * Draw a markdown text. Returns an element (div.md). `onInternal(link, event)` may take over a click on a link to
 * something inside the gallery (photo, person, file, album, story); it returns true if it handled it.
 */
export function renderMarkdown(text, { onInternal = null } = {}) {
  const drawInline = (nodes) => nodes.map((x) => {
    switch (x.t) {
      case "text": return x.v;
      case "br": return h("br");
      case "strong": return h("strong", drawInline(x.c));
      case "em": return h("em", drawInline(x.c));
      case "link": return x.link.id
        ? h("a", { href: x.link.href, "data-kind": x.link.kind, onclick: onInternal ? (e) => { if (onInternal(x.link, e)) e.preventDefault(); } : null }, drawInline(x.c))
        : h("a", { href: x.link.href, rel: "noopener noreferrer nofollow", target: "_blank" }, drawInline(x.c), h("span.sr-only", " (opens in a new tab)"));
      default: return null;
    }
  });
  const drawList = (l) => h(l.t, l.items.map((it) => h("li", drawInline(it.c), it.sub ? drawList(it.sub) : null)));
  const draw = (b) => {
    switch (b.t) {
      case "h": return h(`h${b.level}`, drawInline(b.c));
      case "p": return h("p", drawInline(b.c));
      case "ul": case "ol": return drawList(b);
      case "quote": return h("blockquote", b.blocks.map(draw));
      default: return null;
    }
  };
  return h("div.md", parseMarkdown(text).map(draw));
}
