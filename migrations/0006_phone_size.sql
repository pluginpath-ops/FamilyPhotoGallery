-- Phone-size copies: a smaller JPEG (by default 1024 px on the long edge at quality 0.75, about 100 KB) that the viewer
-- shows first; the 2048 px display copy is used when zoomed, on big windows, in HD mode, and for finding faces.
-- The size and quality are site settings (Admin → Settings → Phone-size copies), and each photo records the ones its
-- copy was made with, so copies made at an older setting keep working and can be remade whenever the admin likes.
-- mid_key NULL = not made yet: the viewer falls back to the display copy.
ALTER TABLE photos ADD COLUMN mid_key TEXT;
ALTER TABLE photos ADD COLUMN mid_edge INTEGER;   -- long edge in pixels it was made for
ALTER TABLE photos ADD COLUMN mid_quality REAL;   -- JPEG quality it was made with
CREATE INDEX photos_no_mid ON photos(id) WHERE mid_key IS NULL;
