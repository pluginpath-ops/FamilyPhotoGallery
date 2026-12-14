// Only the newest load may touch the page. `start()` returns a function that says whether this load is still the
// current one; `cancel()` (leaving the view the load was for) makes every load in flight stale.
export function loadGate() {
  let n = 0;
  return { start() { const id = ++n; return () => id === n; }, cancel() { n++; } };
}
