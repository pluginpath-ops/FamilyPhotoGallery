-- Family suggestions (issue #20): "Not related" answers to a suggested pair, per site, so the pair isn't asked again.
-- a < b, one row a pair. Like relations, a row is never deleted: each answer is an edit (entity 'dismissal', field
-- 'dismissed', true or null), and live follows the latest edit not reverted, so the admin can take an answer back.
CREATE TABLE family_dismissals (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  a          INTEGER NOT NULL REFERENCES people(id),
  b          INTEGER NOT NULL REFERENCES people(id),
  live       INTEGER NOT NULL DEFAULT 1,
  created_by TEXT REFERENCES devices(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (a, b)
);
