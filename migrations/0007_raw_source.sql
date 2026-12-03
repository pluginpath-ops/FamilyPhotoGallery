-- Where each upload came from, so a photo can be traced back to its raw file for a re-edit. Admin only, like
-- original_filename; never written into downloads. Read from the export's XMP in the uploading browser before stripping.
ALTER TABLE photos ADD COLUMN raw_filename TEXT;   -- e.g. IMG_1234.CR2 (Lightroom's crs:RawFileName / PreservedFileName)
ALTER TABLE photos ADD COLUMN source_json TEXT;    -- { document_id, original_document_id }: Adobe ids that match the raw in a catalog
