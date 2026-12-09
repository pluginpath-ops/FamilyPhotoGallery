// The alerts secret (ALERTS_KEY): encrypts the one thing we must be able to read back (an email address, from PR 3 on)
// and keys the lookups (HMAC), so a database dump or backup alone carries no addresses and can't be used to guess them.
// Fails closed: with no usable key every function throws AlertsKeyError and nothing is stored or sent.
// ALERTS_KEY is set with `wrangler secret put ALERTS_KEY` (32 random bytes, base64: `openssl rand -base64 32`) and must
// stay the same: changing it makes stored addresses unreadable and old unsubscribe links stop working.
import { hex } from "./util.js";

export class AlertsKeyError extends Error {
  constructor(message = "ALERTS_KEY is missing or too short (it must be at least 32 random bytes, base64)") { super(message); this.name = "AlertsKeyError"; }
}

const te = new TextEncoder();
const b64 = (bytes) => btoa(String.fromCharCode(...bytes));
const unb64 = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

/** The raw key bytes, or a thrown AlertsKeyError. */
function rawKey(env) {
  const v = typeof env?.ALERTS_KEY === "string" ? env.ALERTS_KEY.trim() : "";
  if (!v) throw new AlertsKeyError();
  let bytes;
  try { bytes = unb64(v); } catch { throw new AlertsKeyError("ALERTS_KEY is not valid base64"); }
  if (bytes.length < 32) throw new AlertsKeyError();
  return bytes;
}

/** True when a usable key is set (never reveals it). */
export function alertsKeyOk(env) {
  try { rawKey(env); return true; } catch { return false; }
}

// Two independent sub-keys, derived with HKDF, so the encryption key and the lookup key are never the same bytes.
async function subKey(env, info, usage, algorithm) {
  const base = await crypto.subtle.importKey("raw", rawKey(env), "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info: te.encode(info) }, base, algorithm, false, usage);
}

/** AES-256-GCM. Output "v1.<base64 of 12-byte iv + ciphertext>". A fresh random iv each time. */
export async function encryptText(env, text) {
  const key = await subKey(env, "alerts-enc-v1", ["encrypt"], { name: "AES-GCM", length: 256 });
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, te.encode(String(text))));
  const out = new Uint8Array(12 + ct.length);
  out.set(iv); out.set(ct, 12);
  return `v1.${b64(out)}`;
}

/** The text back; throws if the key is missing or wrong, or the value was changed. */
export async function decryptText(env, stored) {
  const m = /^v1\.([A-Za-z0-9+/=_-]+)$/.exec(String(stored));
  if (!m) throw new Error("Not an encrypted value");
  const key = await subKey(env, "alerts-enc-v1", ["decrypt"], { name: "AES-GCM", length: 256 });
  const all = unb64(m[1]);
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: all.slice(0, 12) }, key, all.slice(12));
  return new TextDecoder().decode(pt);
}

/** Keyed hash (HMAC-SHA-256, hex) for lookups: the same input always gives the same value, and only the key holder can compute it. */
export async function hmacHex(env, text) {
  const key = await subKey(env, "alerts-mac-v1", ["sign"], { name: "HMAC", hash: "SHA-256" });
  return hex(await crypto.subtle.sign("HMAC", key, te.encode(String(text))));
}

/** Lookup hash of an address (already cleaned and lower-cased by cleanAddress in mail.js). */
export const addressHash = (env, address) => hmacHex(env, `addr:${address}`);
