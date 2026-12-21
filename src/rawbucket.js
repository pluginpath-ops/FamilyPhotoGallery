// The raw archive bucket (binding RAW_BUCKET), READ ONLY for the Worker. The files are put there by the offline script
// (scripts/raw-archive.mjs) with the admin's own wrangler login; nothing in the Worker may write to or delete from it.
// This is the only file in src/ that may name the binding, and it hands out just get and head (test/raw-bucket-readonly.test.mjs
// fails if anything else in src/ touches RAW_BUCKET, or if this file calls anything else on it).
import { FILE_TYPES } from "../public/js/lib/filetypes.js";

/** The binding's name, for messages (so no other file needs to spell it). */
export const RAW_BINDING = "RAW_BUCKET";

/** raw/<sha256>.<ext>, the ext a RAW kind from the allow-list. */
export const isRawArchiveKey = (key) => {
  const m = /^raw\/[0-9a-f]{64}\.([a-z0-9]{2,4})$/.exec(String(key || ""));
  return !!m && FILE_TYPES[m[1]]?.kind === "raw";
};

/** null when the site has no raw archive bucket; else an object with only get(key, opts) and head(key). */
export function rawBucket(env) {
  if (!env.RAW_BUCKET) return null;
  return Object.freeze({
    get: (key, opts) => env.RAW_BUCKET.get(key, opts),
    head: (key) => env.RAW_BUCKET.head(key),
  });
}
