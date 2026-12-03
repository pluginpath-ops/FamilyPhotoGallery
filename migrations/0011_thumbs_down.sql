-- Thumbs down: "nobody needs this one" (strangers only the grandparents knew, near-duplicates, blurry shots).
-- Personal like stars (`who` = the voter's name in lower case); nothing is hidden or deleted by a vote. It gives
-- the admin a list to review and delete from. A person's star and thumbs down on one photo exclude each other.
CREATE TABLE downs (
  photo_id   INTEGER NOT NULL REFERENCES photos(id) ON DELETE CASCADE,
  who        TEXT NOT NULL,
  device_id  TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (photo_id, who)
);
CREATE INDEX downs_who ON downs(who);
ALTER TABLE photos ADD COLUMN downs INTEGER NOT NULL DEFAULT 0;
