-- File sizes (performance). Opening a photo asked R2 for the size of its display and phone-size copies every time, only to
-- show sizes on the download buttons. A file's name never stands for different bytes, so each size is looked up once and kept
-- here by file name. Additive: one table, filled as photos are opened.
CREATE TABLE IF NOT EXISTS file_sizes (key TEXT PRIMARY KEY, bytes INTEGER NOT NULL) WITHOUT ROWID;
