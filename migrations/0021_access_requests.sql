-- "Request access" (see src/access.js): a visitor with no password can ask to be let in. The browser becomes a device
-- with status 'requested' (waiting), 'denied' (the admin said no; stays denied so it can't ask again) or, once approved
-- at the "view only" level, 'viewonly'. Approved at the other levels it is 'trusted' as usual (can_upload says whether it
-- may upload). The statuses are plain text, so the only new column is the short note the visitor may leave.
ALTER TABLE devices ADD COLUMN note TEXT;
