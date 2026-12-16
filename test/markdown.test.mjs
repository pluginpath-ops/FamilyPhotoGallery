// The markdown subset (public/js/lib/markdown.js): every element, links, the text that is never HTML, and linear time.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseMarkdown, plainText, internalLinks, firstParagraph, safeLink, MAX_LEN } from "../public/js/lib/markdown.js";

const first = (s) => parseMarkdown(s)[0];

test("headings become h2 to h4 (the page title is the h1)", () => {
  assert.deepEqual(parseMarkdown("# One\n## Two\n### Three").map((b) => b.level), [2, 3, 4]);
  assert.equal(parseMarkdown("#### Four")[0].t, "p"); // only three levels
  assert.equal(first("#NoSpace").t, "p");
});

test("paragraphs split on blank lines; a new line inside one is a line break", () => {
  const b = parseMarkdown("one\ntwo\n\nthree");
  assert.equal(b.length, 2);
  assert.deepEqual(b[0].c.map((x) => x.t), ["text", "br", "text"]);
});

test("bold and italic, including nested and with underscores", () => {
  const p = first("a **bold *and italic*** b _it_ c");
  assert.deepEqual(p.c.map((x) => x.t), ["text", "strong", "text", "em", "text"]);
  assert.equal(p.c[1].c[1].t, "em");
});

test("snake_case and a lone star stay as they are", () => {
  assert.equal(plainText("my_file_name and 2 * 3 = 6"), "my_file_name and 2 * 3 = 6");
  assert.equal(plainText("**unclosed"), "**unclosed");
});

test("lists: bullets, numbers, one level of nesting, a switch starts a new list", () => {
  const b = parseMarkdown("- a\n- b\n  - b1\n  - b2\n- c\n1. one\n2. two");
  assert.equal(b[0].t, "ul");
  assert.equal(b[0].items.length, 3);
  assert.equal(b[0].items[1].sub.items.length, 2);
  assert.equal(b[1].t, "ol");
  assert.equal(b[1].items.length, 2);
  assert.equal(first("* star bullet").t, "ul");
  assert.equal(first("*not a bullet*").t, "p");
});

test("quotes hold paragraphs but don't nest", () => {
  const q = first("> Grandma always said\n> wash your hands\n>\n> and mean it");
  assert.equal(q.t, "quote");
  assert.equal(q.blocks.length, 2);
  assert.equal(q.blocks[0].t, "p");
  assert.equal(parseMarkdown("> > inner")[0].blocks[0].t, "p");
});

test("web, mail and gallery links pass; everything else is shown as text", () => {
  assert.deepEqual(safeLink("https://example.com/a?b=1"), { kind: "web", href: "https://example.com/a?b=1" });
  assert.equal(safeLink("http://example.com").kind, "web");
  assert.equal(safeLink("mailto:ann@example.com").kind, "mail");
  assert.deepEqual(safeLink("photo:345"), { kind: "photo", id: 345, href: "#/?photo=345" });
  assert.equal(safeLink("PERSON:12").kind, "person");
  assert.equal(safeLink("story:9").href, "#/story/9");
  assert.equal(safeLink("file:7").href, "/api/files/7/download");
  assert.equal(safeLink("album:0"), null);
  for (const bad of ["javascript:alert(1)", "JaVaScRiPt:alert(1)", "java\tscript:alert(1)", " javascript:alert(1)", "java&#x73;cript:alert(1)", "data:text/html,<script>alert(1)</script>",
    "vbscript:x", "//evil.example.com", "/relative", "#frag", "ftp://example.com", "https://", "mailto:", "photo:abc", "photo:12 34", "https://a b.com", "https://x.com/\"onmouseover=\"x"]) {
    assert.equal(safeLink(bad), null, bad);
  }
});

test("a link renders only when its address is allowed", () => {
  const p = first("see [the cabin](photo:345) and [here](https://example.com) and [bad](javascript:alert(1))");
  assert.deepEqual(p.c.map((x) => x.t), ["text", "link", "text", "link", "text"]);
  assert.match(plainText("[bad](javascript:alert(1))"), /\[bad\]\(javascript:alert\(1\)\)/);
  assert.equal(p.c[1].link.kind, "photo");
});

test("an empty label shows the address", () => {
  assert.equal(plainText("[ ](https://example.com)"), "https://example.com");
});

test("raw HTML is only text", () => {
  const src = '<script>alert(1)</script><img src=x onerror=alert(1)> <b>x</b>';
  const b = parseMarkdown(src);
  assert.equal(b.length, 1);
  assert.equal(b[0].c.length, 1);
  assert.equal(b[0].c[0].v, src);
  assert.equal(plainText(src), src);
});

test("no images by address: the markdown image form is a link at most", () => {
  const p = first("![alt](https://example.com/x.png)");
  assert.equal(p.c[0].v, "!");
  assert.equal(p.c[1].t, "link"); // an ordinary link to the picture, drawn as text
});

test("backslash escapes", () => {
  assert.equal(plainText("\\*not italic\\* and \\[x\\](photo:1)"), "*not italic* and [x](photo:1)");
});

test("internal links, once each, in order, from every block", () => {
  const md = "Intro [Ann](person:3)\n\n- [cabin](photo:345)\n  - [again](photo:345)\n\n> [Tahoe](album:2) and [sequel](story:9) and [web](https://example.com)";
  assert.deepEqual(internalLinks(md), [{ kind: "person", id: 3 }, { kind: "photo", id: 345 }, { kind: "album", id: 2 }, { kind: "story", id: 9 }]);
});

test("{1} on a line of its own is ordinary text for now (reserved for linked photos later)", () => {
  const b = parseMarkdown("before\n\n{1}\n\nafter");
  assert.equal(b.length, 3);
  assert.equal(plainText([b[1]]), "{1}");
  assert.deepEqual(internalLinks("{1}"), []);
});

test("plain text and the first paragraph for lists", () => {
  const md = "# Summer\n\nWe drove up **every** August.\n\nSecond paragraph.";
  assert.equal(plainText(md), "Summer\nWe drove up every August.\nSecond paragraph.");
  assert.equal(firstParagraph("# Title\n\nWe drove up **every** August.\n\nMore."), "We drove up every August.");
  assert.ok(firstParagraph("word ".repeat(100), 60).endsWith("…"));
  assert.equal(firstParagraph(""), "");
  assert.equal(firstParagraph(null), "");
});

test("hostile input stays fast: unclosed markers, many brackets, deep nesting, a huge text", () => {
  const cases = ["*a ".repeat(30000), "**a ".repeat(25000), "_a ".repeat(30000), "[a ".repeat(30000), "[a](".repeat(20000), "[a]".repeat(30000), "* ".repeat(45000), "***".repeat(30000),
    "*".repeat(MAX_LEN * 2), "> ".repeat(40000) + "x", "- a\n".repeat(20000), "**" + "*a ".repeat(25000) + "**", "[[[[[[[[" + "](x".repeat(20000)];
  for (const c of cases) {
    const t0 = performance.now();
    const blocks = parseMarkdown(c);
    plainText(blocks); internalLinks(blocks);
    const ms = performance.now() - t0;
    assert.ok(ms < 1500, `${c.slice(0, 12)}… took ${Math.round(ms)} ms`);
  }
});

test("the text is cut at the cap", () => {
  const out = plainText("x".repeat(MAX_LEN + 5000));
  assert.equal(out.length, MAX_LEN);
});

test("non-text input is harmless", () => {
  assert.deepEqual(parseMarkdown(null), []);
  assert.deepEqual(parseMarkdown(undefined), []);
  assert.deepEqual(parseMarkdown(42).map((b) => b.t), ["p"]);
});

test("the app never writes HTML: no innerHTML, outerHTML, insertAdjacentHTML or document.write in public/js", async () => {
  const { readdirSync, readFileSync, statSync } = await import("node:fs");
  const dir = new URL("../public/js/", import.meta.url);
  const bad = [];
  const walk = (d) => {
    for (const name of readdirSync(d)) {
      const u = new URL(name + (statSync(new URL(name, d)).isDirectory() ? "/" : ""), d);
      if (name.endsWith("/") || statSync(u).isDirectory()) { walk(u); continue; }
      if (name.endsWith(".js") && /\b(innerHTML|outerHTML|insertAdjacentHTML|document\.write)\b/.test(readFileSync(u, "utf8").replace(/\/\/.*$/gm, ""))) bad.push(name);
    }
  };
  walk(dir);
  assert.deepEqual(bad, []);
});

test("the story editor's people box is made once and updated in place, so typing a name isn't interrupted by a re-render", async () => {
  const { readFileSync } = await import("node:fs");
  const page = readFileSync(new URL("../public/js/stories-page.js", import.meta.url), "utf8");
  const ui = readFileSync(new URL("../public/js/ui.js", import.meta.url), "utf8");
  assert.equal((page.match(/chipInput\(/g) || []).length, 1, "one chipInput, built once");
  const draw = page.slice(page.indexOf("function drawLinks()"), page.indexOf("const toolbar = markdownToolbar(ta)"));
  assert.ok(!/chipInput\(|clear\(linkBox/.test(draw), "drawLinks must not rebuild the box");
  assert.ok(/peopleBox\.refresh\(\)/.test(draw), "it refreshes the chips in place");
  assert.ok(/typeof peopleBox\.refresh === "function"/.test(draw), "an older cached ui.js must not break saving");
  assert.ok(/el\.refresh = /.test(ui) && /had\) \{ input\.focus\(\)/.test(ui), "chipInput's refresh keeps the focus");
});
