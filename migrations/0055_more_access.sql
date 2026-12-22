-- "Ask for more": a browser approved as View only (Request access) can ask to add and edit too, and keeps looking at the photos
-- meanwhile. more_access: NULL = hasn't asked, 'requested' = waiting for an admin, 'denied' = the admin kept it at View only.
-- Only means anything while status is 'viewonly'. Additive: older code ignores it.
ALTER TABLE devices ADD COLUMN more_access TEXT;
ALTER TABLE devices ADD COLUMN more_at TEXT; -- when it asked
