// Tiny changelog metadata kept separate from changelog.js (35 KB) so boot only checks the latest id.
// Must equal CHANGELOG[0].id in ../changelog.js, or a new entry never raises its dot (test/marks.test.mjs checks).
export const LATEST_CHANGE = 65;
// The newest entry from before the changelog existed: a browser that has never opened it counts later ones as new.
export const CHANGELOG_START = 5;
