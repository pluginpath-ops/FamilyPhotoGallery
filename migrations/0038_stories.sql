-- Stories (#74, docs/plans/attachments-stories-bios.md): a family anecdote with one headline and a body in a small markdown
-- subset. A story is its own item, not a property of any photo; it links out to photos, people (and later files, albums and
-- other stories). A biography is NOT a story: it is a field on the person (a later migration).
--
-- Like photos, a story's current values come from the edit log (entity 'story', fields title, body, when, draft, deleted,
-- viewers, created); the columns below are what the latest edits say, rebuilt by src/stories.js (recomputeStories).
CREATE TABLE stories (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  title             TEXT NOT NULL,                  -- one headline, up to 120 characters
  body              TEXT NOT NULL DEFAULT '',       -- markdown subset, up to 100,000 characters
  date_text         TEXT,                           -- "when it happened", as typed ("summer 1978"); optional
  date_from         TEXT,
  date_to           TEXT,
  draft             INTEGER NOT NULL DEFAULT 1,     -- 1 = only its author's browsers (sync group) and the admin see it
  viewers           INTEGER NOT NULL DEFAULT 0,     -- 1 = shown on view-only links (set by the admin; used from the share-link PR)
  provisional_json  TEXT NOT NULL DEFAULT '{}',     -- field -> author name, for values the admin hasn't accepted yet
  deleted_at        TEXT,                           -- deleted (accepted)
  delete_flagged_by TEXT,                           -- a provisional delete: still visible, flagged
  hidden            INTEGER NOT NULL DEFAULT 0,     -- 1 = its creation was reverted
  created_by        TEXT REFERENCES devices(id),
  created_at        TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at        TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX stories_list ON stories(hidden, deleted_at, updated_at);
CREATE INDEX stories_author ON stories(created_by);

-- What a story (src_kind 'story') or, later, a person's biography (src_kind 'person') links to. A row is never deleted:
-- removing a link sets live = 0, so its edit (entity 'text_link', field 'link') can bring it back, as for relations.
-- inline = 1: added because the text itself mentions it ([Ann](person:12)); such a link goes when the mention does.
CREATE TABLE text_links (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  src_kind    TEXT NOT NULL CHECK (src_kind IN ('story', 'person')),
  src_id      INTEGER NOT NULL,
  target_kind TEXT NOT NULL CHECK (target_kind IN ('photo', 'person', 'file', 'album', 'story')),
  target_id   INTEGER NOT NULL,
  inline      INTEGER NOT NULL DEFAULT 0,
  live        INTEGER NOT NULL DEFAULT 1,
  added_by    TEXT REFERENCES devices(id),
  added_at    TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (src_kind, src_id, target_kind, target_id)
);
CREATE INDEX text_links_target ON text_links(target_kind, target_id);

-- Search: one document per story (rowid = story id): its title, the plain text of its body and the names of the people it links to.
CREATE VIRTUAL TABLE stories_fts USING fts5(body, tokenize = 'unicode61 remove_diacritics 2');
