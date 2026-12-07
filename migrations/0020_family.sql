-- Family tree (issue #20): links between people, and the dates a tree needs. Kept apart from faces and photo_people, so
-- face grouping, crops and photo counts never see them (as with photo_points).
--
-- relations: one row per link. kind 'parent': a is the parent, b the child (at most two live parents per child, checked
-- in src/family.js). kind 'partner' and 'friend': a < b, so a pair has one row. A row is never deleted: removing a link
-- sets live = 0, so its edits (entity 'relation', field 'link') keep pointing at it and a revert can bring it back.
CREATE TABLE relations (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  kind       TEXT NOT NULL CHECK (kind IN ('parent', 'partner', 'friend')),
  a          INTEGER NOT NULL REFERENCES people(id),
  b          INTEGER NOT NULL REFERENCES people(id),
  subtype    TEXT,     -- parent: birth | adopted | step | foster; partner: married | partner | former | widowed
  label      TEXT,     -- friend: free text ("neighbor", "hunting buddy")
  start_text TEXT,     -- partner: when it began ("June 1952", "about 1970")
  end_text   TEXT,     -- partner: when it ended
  live       INTEGER NOT NULL DEFAULT 1,
  created_by TEXT REFERENCES devices(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (kind, a, b)
);
CREATE INDEX relations_b ON relations(b, kind);

-- Life dates as typed ("about 1890", "1902", "before 1950"), with the span they cover for sorting and generations.
ALTER TABLE people ADD COLUMN born_text TEXT;
ALTER TABLE people ADD COLUMN born_from TEXT;
ALTER TABLE people ADD COLUMN born_to TEXT;
ALTER TABLE people ADD COLUMN died_text TEXT;
ALTER TABLE people ADD COLUMN died_from TEXT;
ALTER TABLE people ADD COLUMN died_to TEXT;
-- 'F', 'M' or NULL: only to say mother or father, and to write GEDCOM later. The tree works without it.
ALTER TABLE people ADD COLUMN sex TEXT;
-- 0 for names tagged in photos that aren't people of the tree (pets, cattle, "the old house").
ALTER TABLE people ADD COLUMN in_tree INTEGER NOT NULL DEFAULT 1;
-- Where an imported person came from: "<file tag>:<GEDCOM id>", so importing an updated file finds them again.
ALTER TABLE people ADD COLUMN ext_ref TEXT;
CREATE INDEX people_ext_ref ON people(ext_ref);

-- Edits made together (one GEDCOM import) share a batch id, so the whole import can be undone at once.
ALTER TABLE edits ADD COLUMN batch TEXT;
CREATE INDEX edits_batch ON edits(batch);
