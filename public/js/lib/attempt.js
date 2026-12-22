// A button that asks the server to do something: the rules, with no page in them (test/attempt.test.mjs). ui.js makes `attempt` from this.

/**
 * attempt(run, { done, button }): runs `run()`, says `done` (words, or a function of the answer) when it worked, and why when it didn't:
 * never nothing. `button` is held meanwhile, so a double tap sends it once, and gets the focus back if it had it.
 * Resolves whether it worked; `run` may resolve false for "didn't, and it has been said".
 */
export const createAttempt = (say, doc = globalThis.document) => async function attempt(run, { done = null, button = null } = {}) {
  if (button?.disabled) return false;
  const had = !!button && doc?.activeElement === button;
  if (button) button.disabled = true;
  try {
    const r = await run();
    if (r === false) return false;
    const words = typeof done === "function" ? done(r) : done;
    if (words) say(words);
    return true;
  } catch (e) {
    say(e.message, { error: true });
    return false;
  } finally {
    if (button) { button.disabled = false; if (had && button.isConnected && doc.activeElement === doc.body) button.focus(); }
  }
};
