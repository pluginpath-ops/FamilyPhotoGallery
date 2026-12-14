// Saving a few switches in quick succession without them fighting each other (used by the Alerts page, tested in test/savequeue.test.mjs).
//   createSerial()      run(fn): functions run one at a time, in the order asked, whatever they return or throw.
//   createGuard()       next() hands out a number; isCurrent(n) is true only for the newest one, so a slow, older answer can be dropped.
//   createSaveQueue()   set(key, value, was): remember what the person chose, send changed keys one request at a time (rapid clicks on
//                       one key collapse to its last value), and on a failure put the keys that are not being changed again back to the
//                       last value the server confirmed.

export function createSerial() {
  let tail = Promise.resolve();
  return { run(fn) { const p = tail.then(fn); tail = p.catch(() => {}); return p; } };
}

export function createGuard() {
  let n = 0;
  return { next: () => ++n, isCurrent: (t) => t === n };
}

/**
 * send(batch) → promise: posts { key: value, ... }. subscribe(fn) gets { type: "saving" | "saved" | "error", reverted?: {key: value}, error? }.
 * `intent` is what the person last chose per key (for drawing); `confirmed` is the last value the server accepted.
 */
export function createSaveQueue({ send }) {
  const intent = {}, confirmed = {};
  let pending = {}, running = null, listener = () => {};
  const loop = async () => {
    while (Object.keys(pending).length) {
      const batch = pending; pending = {};
      listener({ type: "saving" });
      try {
        await send({ ...batch });
        Object.assign(confirmed, batch);
        if (!Object.keys(pending).length) listener({ type: "saved" });
      } catch (error) {
        const reverted = {};
        for (const k of Object.keys(batch)) if (!(k in pending)) { reverted[k] = confirmed[k]; intent[k] = confirmed[k]; } // a newer choice is still on its way
        listener({ type: "error", reverted, error });
      }
    }
    running = null;
  };
  return {
    set(key, value, was) {
      if (!(key in confirmed)) confirmed[key] = was;
      intent[key] = value; pending[key] = value;
      if (!running) running = loop();
    },
    intent: () => ({ ...intent }),
    busy: () => !!running,
    idle: async () => { while (running) await running; },
    subscribe: (fn) => { listener = fn || (() => {}); },
  };
}
