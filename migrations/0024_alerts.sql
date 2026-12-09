-- Alerts (issue #6), PR 2: the tables for settings, follows, state and events, so later PRs only add code.
-- Nothing reads or writes them yet. Additive only (CREATE TABLE / CREATE INDEX / INSERT OR IGNORE); old code ignores them.
-- Never joined by the admin device list, the edit log, the export or the archive and local-copy scripts (see docs/PRE-DEPLOY-CHECKLIST.md).

-- Everything off by default (all 0), no row = all off. Settings belong to the sync group (0023).
CREATE TABLE alert_prefs (
  sync_id      TEXT PRIMARY KEY REFERENCES device_syncs(id) ON DELETE CASCADE,
  email_on     INTEGER NOT NULL DEFAULT 0,   -- the channel switches
  push_on      INTEGER NOT NULL DEFAULT 0,
  me_person_id INTEGER REFERENCES people(id), -- optional "this is me"; needed for the two "about me" switches
  a_photos     INTEGER NOT NULL DEFAULT 0,   -- all new photos
  a_me_tagged  INTEGER NOT NULL DEFAULT 0,   -- I was newly tagged (needs me_person_id)
  a_tags       INTEGER NOT NULL DEFAULT 0,   -- someone in a group I follow was tagged
  a_answers    INTEGER NOT NULL DEFAULT 0,   -- (a) answers to my questions and requests
  a_about_me   INTEGER NOT NULL DEFAULT 0,   -- (b) questions and requests on photos I am in (needs me_person_id)
  a_mine       INTEGER NOT NULL DEFAULT 0,   -- (c) questions and requests on photos I uploaded
  a_admin      INTEGER NOT NULL DEFAULT 0,   -- admins only: other admin news, debounced
  a_urgent     INTEGER NOT NULL DEFAULT 0,   -- admins only: security events and access requests, quickly
  a_all_asks   INTEGER NOT NULL DEFAULT 0,   -- (d) every new question and request (any member)
  updated_at   TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Who a sync group follows. kind: person | group | rule. ref: person id, saved-group id, or JSON rule (cleanRule form).
CREATE TABLE alert_follows (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  sync_id    TEXT NOT NULL REFERENCES device_syncs(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL CHECK (kind IN ('person', 'group', 'rule')),
  ref        TEXT NOT NULL,
  label      TEXT,                           -- "Jill and her descendants", for the screen only
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX alert_follows_sync ON alert_follows(sync_id);

-- What each sync group has already been told about (the cursors behind the debounce and "collect what was missed").
CREATE TABLE alert_state (
  sync_id       TEXT PRIMARY KEY REFERENCES device_syncs(id) ON DELETE CASCADE,
  event_cursor  INTEGER NOT NULL DEFAULT 0,  -- last alert_events.id handled
  photo_cursor  INTEGER NOT NULL DEFAULT 0,  -- last photos.id handled
  last_alert_at TEXT,                        -- when we last sent anything
  consecutive   INTEGER NOT NULL DEFAULT 0   -- alerts sent without a visit in between (a gentle give-up)
);

-- Quick alerts for admins: one row per sync group and class: the cursor, the coalescing window and the daily cap.
CREATE TABLE alert_urgent_state (
  sync_id TEXT NOT NULL REFERENCES device_syncs(id) ON DELETE CASCADE,
  class   TEXT NOT NULL CHECK (class IN ('security', 'access')),
  cursor  INTEGER NOT NULL DEFAULT 0,
  last_at TEXT,
  day     TEXT,
  count   INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (sync_id, class)
);

-- Facts, not recipients. Written by the hooks of later PRs; pruned after 60 days.
-- device_id is the device that caused the event or, for an answer, the asking device; it is mapped to its sync group at send time.
CREATE TABLE alert_events (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  kind       TEXT NOT NULL,       -- tag | ask | answer | access | admin | newdev | elevate | badlogin
  detail     TEXT,                -- urgent events only: a coarse class such as 'Android phone'; never an IP or user agent
  sent_at    TEXT,                -- urgent events only: NULL until sent (the sweep retries)
  photo_id   INTEGER,
  person_id  INTEGER,             -- for tag
  device_id  TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX alert_events_id_kind ON alert_events(kind, id);

-- Site-wide switches live in `settings`: off by default; debounce days 1 to 30. (The last mail result,
-- `alerts_mail_status`, is written by src/mail.js as { code, at } and never holds an address.)
INSERT OR IGNORE INTO settings (key, value) VALUES ('alerts_enabled', 'off'), ('alerts_debounce_days', '7');
