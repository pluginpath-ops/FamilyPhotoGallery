-- Files that aren't photos (#8): PDFs, documents, scans, archives, and RAW files kept beside a photo. Stored as uploaded in
-- the same bucket under a/<sha256>.<ext>, never processed on the server, and served only by a route that checks the
-- database (never /img/). One row per distinct file (sha256): the same file in two places is one row with two links.
CREATE TABLE files (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  sha256          TEXT NOT NULL UNIQUE,
  key             TEXT NOT NULL,                     -- a/<sha256>.<ext>
  bytes           INTEGER NOT NULL,
  ext             TEXT NOT NULL,                     -- from the allow-list in src/files.js
  kind            TEXT NOT NULL,                     -- raw | pdf | document | sheet | text | image | archive
  name            TEXT NOT NULL,                     -- shown and downloaded name (a change is an edit)
  note            TEXT,                              -- one line ("Grandpa's discharge papers, 1946")
  status          TEXT NOT NULL DEFAULT 'live' CHECK (status IN ('pending', 'live')),  -- pending: an untrusted uploader's, waits for the admin
  viewers         INTEGER NOT NULL DEFAULT 0,        -- 1 = downloadable from view-only links (set by the admin; used by the share-link step)
  uploaded_by     TEXT REFERENCES devices(id),
  uploaded_at     TEXT NOT NULL DEFAULT (datetime('now')),
  deleted_at      TEXT,                              -- in the trash (nothing links to it any more, or the admin deleted it)
  delete_flagged_by TEXT,                            -- an untrusted browser asked for it to be deleted
  purge_marked_at TEXT,                              -- queued for permanent deletion (a replaced file); cleared if anything links to it again
  provisional_json TEXT NOT NULL DEFAULT '{}',       -- field -> author name, as for photos
  rev             INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX files_status ON files(status, deleted_at);

-- Where a file belongs. A story or a person gets it as an attachment; a photo gets its RAW (role 'raw', with the RAW step).
-- A row is never deleted: removing a link sets live = 0, so the edit (entity 'file_link', field 'link') can bring it back.
CREATE TABLE file_links (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  file_id     INTEGER NOT NULL REFERENCES files(id),
  target_kind TEXT NOT NULL CHECK (target_kind IN ('photo', 'person', 'story')),
  target_id   INTEGER NOT NULL,
  role        TEXT NOT NULL DEFAULT 'attachment' CHECK (role IN ('attachment', 'raw')),
  live        INTEGER NOT NULL DEFAULT 1,
  added_by    TEXT REFERENCES devices(id),
  added_at    TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (file_id, target_kind, target_id)
);
CREATE INDEX file_links_target ON file_links(target_kind, target_id);
