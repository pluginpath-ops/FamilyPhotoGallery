-- Alerts (issue #6), PR 3: an optional email address for a sync group, held apart and encrypted.
-- Additive only (CREATE TABLE / CREATE INDEX); old code ignores these tables. Never joined by the admin device list, the edit log,
-- the export or the archive and local-copy scripts (see docs/PRE-DEPLOY-CHECKLIST.md).

-- A CONFIRMED address: at most one per sync group, and an address belongs to one group at a time (unique keyed hash).
-- email_enc is AES-GCM under ALERTS_KEY (a database dump alone reveals nothing); email_hash is an HMAC under the same key,
-- used only to find the address again (joining a group by email, "never email this address").
CREATE TABLE alert_email (
  sync_id      TEXT PRIMARY KEY REFERENCES device_syncs(id) ON DELETE CASCADE,
  email_enc    TEXT NOT NULL,
  email_hash   TEXT NOT NULL,
  confirmed_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX alert_email_hash ON alert_email(email_hash);

-- An address waiting for its confirmation link. One per sync group (a new request replaces it). Only a keyed hash of the
-- link's token is stored (single use, 24 hours). Nothing is ever sent to this address except that one link message.
CREATE TABLE alert_email_pending (
  sync_id    TEXT PRIMARY KEY REFERENCES device_syncs(id) ON DELETE CASCADE,
  device_id  TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,   -- the browser that asked (it is the one that joins a group when the link is used)
  email_enc  TEXT NOT NULL,
  email_hash TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX alert_email_pending_expires ON alert_email_pending(expires_at);

-- "Never email this address" (from the link in the confirmation message). Only the keyed hash is kept, so the address can't be read back.
CREATE TABLE alert_suppressed (
  email_hash TEXT PRIMARY KEY,
  reason     TEXT NOT NULL,
  at         TEXT NOT NULL DEFAULT (datetime('now'))
);
