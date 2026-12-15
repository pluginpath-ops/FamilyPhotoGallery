-- Groups of people who aren't blood or marriage family (issue #20, docs/plans/non-tree-relations.md): "The Smiths" ·
-- neighbours, "St Mary's" · church. On screen they are "groups"; "circle" is only the code's name, so they aren't
-- confused with person_groups (saved photo filters). Members are ordinary people, so their own parent and partner
-- links (a friend family tree) are ordinary relations rows.
--
-- Like relations, a row is never deleted: removing sets live = 0, and each change is an edit (entity 'circle' field
-- 'circle' { n, l } | null; 'circle_member' field 'member' { r } | null; 'circle_tie' field 'tie' { h } | null), so
-- the edit log can bring it back. Ending a group or a membership never touches the people, their photos or tags.
CREATE TABLE circles (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT,     -- "The Smiths" (optional: a label alone can do)
  label      TEXT,     -- "neighbours", "church", "friends"
  live       INTEGER NOT NULL DEFAULT 1,
  created_by TEXT REFERENCES devices(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Who is in a group. role: free text for this one member ("babysitter"), else NULL.
CREATE TABLE circle_members (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  circle_id  INTEGER NOT NULL REFERENCES circles(id),
  person_id  INTEGER NOT NULL REFERENCES people(id),
  role       TEXT,
  live       INTEGER NOT NULL DEFAULT 1,
  created_by TEXT REFERENCES devices(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (circle_id, person_id)
);
CREATE INDEX circle_members_person ON circle_members(person_id);

-- Whom a group is tied to in the family: member_id NULL = the whole group, else one member ("Mrs Smith babysat Ann");
-- household 1 = that person's household (worked out from the links in the browser, never stored).
CREATE TABLE circle_ties (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  circle_id  INTEGER NOT NULL REFERENCES circles(id),
  member_id  INTEGER REFERENCES people(id),
  person_id  INTEGER NOT NULL REFERENCES people(id),
  household  INTEGER NOT NULL DEFAULT 0,
  live       INTEGER NOT NULL DEFAULT 1,
  created_by TEXT REFERENCES devices(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
-- NULLs are distinct in a plain UNIQUE, so the whole-group tie needs this expression index to stay one row.
CREATE UNIQUE INDEX circle_ties_key ON circle_ties(circle_id, IFNULL(member_id, 0), person_id);
CREATE INDEX circle_ties_person ON circle_ties(person_id);
