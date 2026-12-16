-- A living person's biography reaches view-only links only if the admin has marked it (bio_viewers) AND the person has agreed:
-- someone signed in as "this is me" for them turns this on. A biography of someone who has died needs only the admin's mark.
ALTER TABLE people ADD COLUMN bio_optin INTEGER NOT NULL DEFAULT 0;
