// Text edits for the story editor's toolbar, as pure functions: (text, selection) -> { value, start, end }. After a
// toolbar button the caret is left where typing should carry on (after the formatting, or between an empty pair of
// markers), never with the text selected, so the next key doesn't replace what was just made.

/** Bold or italic. No selection: an empty pair with the caret between. A selection: wrapped, caret after it; already wrapped: unwrapped. */
export function wrapText(value, a, b, marker) {
  const m = marker.length;
  if (a === b) return { value: value.slice(0, a) + marker + marker + value.slice(b), start: a + m, end: a + m };
  const sel = value.slice(a, b);
  if (a >= m && value.slice(a - m, a) === marker && value.slice(b, b + m) === marker && !(m === 1 && (value[a - 2] === "*" || value[b + 1] === "*"))) {
    const at = a - m + sel.length;
    return { value: value.slice(0, a - m) + sel + value.slice(b + m), start: at, end: at };
  }
  const at = b + 2 * m;
  return { value: value.slice(0, a) + marker + sel + marker + value.slice(b), start: at, end: at };
}

/** A marker at the start of each line the selection touches (or taken off again), the caret at the end of those lines. */
export function prefixText(value, a, b, make) {
  const start = value.lastIndexOf("\n", a - 1) + 1;
  let end = value.indexOf("\n", b); if (end < 0) end = value.length;
  const block = value.slice(start, end).split("\n").map((ln, i) => make(ln, i)).join("\n");
  const at = start + block.length;
  return { value: value.slice(0, start) + block + value.slice(end), start: at, end: at };
}

/** A web link. No selection: [](https://) with the caret in the brackets. A selection: it becomes the label, and the address is selected for typing over. */
export function linkText(value, a, b) {
  if (a === b) return { value: value.slice(0, a) + "[](https://)" + value.slice(b), start: a + 1, end: a + 1 };
  const sel = value.slice(a, b);
  const at = a + sel.length + 3;
  return { value: `${value.slice(0, a)}[${sel}](https://)${value.slice(b)}`, start: at, end: at + 8 };
}
