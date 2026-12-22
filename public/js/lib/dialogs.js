// The rules of dialog() in ui.js that need no page to work out, so they can be tested (test/dialogs.test.mjs).

/**
 * What a key pressed in one of a dialog's boxes does: "main" (press the main button), "nothing" (swallow it) or null (leave it to the
 * browser). The browser's own answer to Enter is the first button of the form, which here is Cancel, Delete or Clear all.
 * A search box has already searched by the time Enter comes, so there it does nothing. `type` is the input's type, or null
 * when the key was pressed somewhere else (a textarea, a button, a list): those keep their own Enter. `main: false`: this dialog changes
 * so much at once that its main button has to be pressed, so Enter does nothing (`dialog(…, { enter: false })`).
 */
export function enterIn(type, { key, handled = false, composing = false, main = true } = {}) {
  if (key !== "Enter" || type === null || handled || composing || type === "file" || type === "color") return null;
  return type === "search" || !main ? "nothing" : "main";
}

/**
 * Whether a tap outside closes a dialog. One you only read or pick from: yes. One with something to fill in: never, a stray tap would
 * throw it away. `openFor`: ms since it opened; the second tap of a double tap on the button that opened it doesn't count.
 */
export const tapOutCloses = ({ allowed = true, hasBox = false, openFor = Infinity } = {}) => allowed && !hasBox && openFor > 400;

/**
 * Whether a dialog may close with `value`. `check(value)` gives [what is missing, the box to go back to], or null when all is well.
 * Cancel, Escape and a tap outside (no value) are never held up.
 */
export const missing = (check, value) => (value === null || value === false || value === undefined ? null : check?.(value) || null);
