// A list that follows a search box by asking the server: the rules, with no page in them (test/livesearch.test.mjs). ui.js wires it to a box.

/**
 * ask(text) gets the answer, show(answer, text) draws it, fail(error) says why it couldn't. typed(text) asks once the typing pauses,
 * now(text) at once. Only the newest question counts: a slow answer (or failure) to an older one is dropped. cancel() drops them all.
 */
export function createSearch({ ask, show, fail, wait = 300, setTimer = setTimeout, clearTimer = clearTimeout }) {
  let timer = null, newest = 0;
  const cancel = () => { clearTimer(timer); newest++; };
  async function now(text) {
    cancel();
    const mine = newest;
    try { const r = await ask(text); if (mine === newest) show(r, text); }
    catch (e) { if (mine === newest) fail(e); }
  }
  return { now, cancel, typed(text) { clearTimer(timer); timer = setTimer(() => now(text), wait); } };
}
