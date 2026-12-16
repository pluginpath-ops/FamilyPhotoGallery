-- Biographies (#74, docs/plans/attachments-stories-bios.md §3): a property of the person, not a story. The text is a markdown
-- field saved through the edit log (entity 'person', field 'bio'), exactly like a name or a life date, so history, Undo, revert and
-- provisional edits work as they do for people. What the text links to is in text_links (src_kind 'person'); a person's documents are
-- their files (file_links, target 'person').
ALTER TABLE people ADD COLUMN bio TEXT;                                -- markdown subset, up to 100,000 characters; NULL = none
ALTER TABLE people ADD COLUMN bio_ver INTEGER NOT NULL DEFAULT 0;      -- moves when the text does, so two people editing at once are told
ALTER TABLE people ADD COLUMN bio_viewers INTEGER NOT NULL DEFAULT 0;  -- 1 = shown on view-only links (set by the admin; used from the share-link PR)
-- Search: one document per person with a biography (rowid = person id): the words of the text and the names it links to.
CREATE VIRTUAL TABLE bios_fts USING fts5(body, tokenize = 'unicode61 remove_diacritics 2');
