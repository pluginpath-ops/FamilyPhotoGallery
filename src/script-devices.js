// The names the admin scripts give the browser (device) they sign in as (scripts/script-login.mjs). One place, so the
// scripts and Admin → Browsers & devices' "Remove duplicate script browsers…" (src/admin.js) agree on them.
export const SCRIPT_DEVICE_NAMES = Object.freeze({
  archive: "Archive script",
  rawArchive: "Raw archive script",
  seedSite: "Seed script",
  seedNames: "Names seed script (test)",
  smoke: "Smoke test script",
});
export const SCRIPT_DEVICE_NAME_LIST = Object.freeze(Object.values(SCRIPT_DEVICE_NAMES));
