-- Where a request to be linked to a person ("This is me") was made from, so an admin can tell whether it is really them: roughly where
-- ("Springfield, Oregon, US") and whose internet connection, as Cloudflare reports them. Never the IP address. Shown to admins only,
-- gone with the row when the request is answered or cancelled, and blanked after 30 days if nobody answers (src/alertme.js).
-- Additive: older code ignores it.
ALTER TABLE alert_me_requests ADD COLUMN place TEXT;
ALTER TABLE alert_me_requests ADD COLUMN network TEXT;
