-- Alerts (issue #6): when a person last really VISITED the site (opened it or came back to its tab), kept apart from
-- devices.last_seen, which any request refreshes (a tab left open polls in the background). Only this stamp cancels an alert.
-- Additive (one new table); old code ignores it. Holds no address and nothing about what was looked at.
CREATE TABLE device_visits (
  device_id TEXT PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE,
  at        TEXT NOT NULL
);
