// "A photo was uploaded" listeners, kept apart from upload.js so the gallery can listen without loading the whole
// Upload page (upload.js is only fetched when someone opens it).
export const listeners = new Set();
export const onUploaded = (fn) => listeners.add(fn);
