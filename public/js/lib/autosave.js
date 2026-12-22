// Text that saves itself a few seconds after the last keystroke, one save at a time (a story, a biography). No page in here: what it
// needs from the editor comes in as functions, so the rules can be tested (test/autosave.test.mjs). The editor is text-editor.js.

/**
 * changed()  what differs from what is saved, or null
 * ready()    a line saying what is missing before it can be saved ("Add a headline…"), or null
 * send(change, { keepalive })  stores it; an error with status 409 means someone else saved meanwhile
 * show(kind, text)  "idle", "counting", "saving", "saved" or "error"
 * onConflict()  asked to sort out a 409; saving is held until release()
 */
export function createAutosave({ changed, ready = () => null, send, show, onConflict, onError = () => {}, delay = 10_000, setTimer = setTimeout, clearTimer = clearTimeout }) {
  let timer = null, saving = null, held = false, status = "idle";
  const say = (kind, text = "") => { status = kind; show(kind, text); };

  /** Something was typed: start the wait again. */
  function touch() {
    clearTimer(timer);
    if (held) return;
    if (!changed()) { if (status === "counting") say("idle"); return; }
    const lack = ready();
    if (lack) { say("idle", lack); return; }
    say("counting", `Saving in ${delay / 1000} seconds`);
    timer = setTimer(() => save(), delay);
  }

  /** Save now, if there is anything to save. Never two at once: what was typed during a save goes in the next one. */
  async function save({ keepalive = false } = {}) {
    clearTimer(timer);
    if (saving) { await saving; return save({ keepalive }); }
    const change = held || ready() ? null : changed();
    if (!change) return;
    say("saving", "Saving…");
    saving = (async () => {
      try {
        await send(change, { keepalive });
        say("saved", "✓ Saved");
        touch(); // typed meanwhile
      } catch (e) {
        if (e.status === 409 && onConflict) { held = true; clearTimer(timer); await onConflict(); }
        else { say("error", `Not saved: ${e.message}`); onError(e); }
      }
    })();
    try { await saving; } finally { saving = null; }
  }

  return { touch, save, say, hold() { held = true; clearTimer(timer); }, release() { held = false; }, dirty: () => !!changed(), stop: () => clearTimer(timer) };
}
