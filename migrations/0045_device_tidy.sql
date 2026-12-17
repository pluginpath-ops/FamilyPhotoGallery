-- Browsers & devices: tidying and "Not now".
-- hidden_at: the admin removed this idle browser (no name, no edits). It is never deleted (edits, uploads, share links and the like point at device ids);
--   it simply leaves the list, and shows again if that browser is seen after it was hidden.
-- snoozed_until / snoozed_prov: "Not now" on a browser waiting for review. The badge ignores it until that time, or until the browser makes more provisional edits than snoozed_prov.
ALTER TABLE devices ADD COLUMN hidden_at TEXT;
ALTER TABLE devices ADD COLUMN snoozed_until TEXT;
ALTER TABLE devices ADD COLUMN snoozed_prov INTEGER NOT NULL DEFAULT 0;
