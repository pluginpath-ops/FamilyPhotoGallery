-- After the family password changes, a browser that no admin has approved needs the new one (src/auth.js, setting password_change).
-- approved_at: when an admin last let this browser in or gave it more (Trust, Approve, Allow uploads, Make admin, its access request).
-- password_at: when it last gave the right password (seconds). NULL: before this was kept.
ALTER TABLE devices ADD COLUMN approved_at TEXT;
ALTER TABLE devices ADD COLUMN password_at INTEGER;
-- What can be told from what is already there. In automatic trust, "trusted" alone says nothing; Admin -> Browsers & devices has Approve for those.
UPDATE devices SET approved_at = datetime('now') WHERE status IN ('trusted', 'untrusted', 'viewonly')
  AND (is_admin = 1 OR can_upload = 1 OR status = 'viewonly' OR note IS NOT NULL
    OR (status = 'trusted' AND (SELECT value FROM settings WHERE key = 'trust_mode') = 'manual'));
-- Things the server keeps for itself: never sent to a browser, an admin's included (settings are).
CREATE TABLE private_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
