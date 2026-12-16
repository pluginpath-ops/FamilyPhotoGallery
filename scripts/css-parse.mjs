// A small CSS reader shared by the CSS checks (check-tokens.mjs, check-edges.mjs): no dependency, no build step.

/** Parse into blocks: { prelude, parents, decls, line }. Comments are dropped; strings are kept whole. */
export function parse(text) {
  const blocks = [], stack = [{ prelude: "", decls: "", line: 1, parents: [] }];
  let buf = "", line = 1, bufLine = 1;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "/" && text[i + 1] === "*") { const end = text.indexOf("*/", i + 2); line += (text.slice(i, end).match(/\n/g) || []).length; i = end + 1; continue; }
    if (c === '"' || c === "'") { const end = text.indexOf(c, i + 1); buf += text.slice(i, end + 1); i = end; continue; }
    if (c === "\n") line++;
    if (!buf.trim()) bufLine = line;
    if (c === "{") {
      const top = stack.at(-1);
      stack.push({ prelude: buf.trim(), decls: "", line: bufLine, parents: [...top.parents, top.prelude].filter(Boolean) });
      buf = "";
    } else if (c === "}") {
      const b = stack.pop(); b.decls += buf; buf = ""; blocks.push(b);
    } else if (c === ";") { stack.at(-1).decls += buf + ";"; buf = ""; } else buf += c;
  }
  return blocks;
}
