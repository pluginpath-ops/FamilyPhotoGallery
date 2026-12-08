// The gallery order this browser last chose, kept in local storage so the gallery opens in it next time.
export const SORT_STORE = "gallery-sort";

/** The saved order if it is one of `valid` (a list of values); null if nothing is saved, it's no longer offered, or storage is unavailable. */
export function savedSort(storage, valid) {
  try {
    const v = storage?.getItem(SORT_STORE);
    return valid.includes(v) ? v : null;
  } catch { return null; }
}

export function saveSort(storage, value) {
  try { storage?.setItem(SORT_STORE, value); } catch { /* private mode, storage full: just not remembered */ }
}
