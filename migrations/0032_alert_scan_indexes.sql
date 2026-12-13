-- Performance (survey 11): the hourly alert sweep and the "same event in the last minute" check look up rows by time.
-- Additive only (two indexes); old code ignores them.
-- alert_events(created_at): a quiet group starts its event scan at the first event after its last visit, not at its cursor; recordEvent's
--   duplicate check reads only the events of the last minute.
-- photos(uploaded_at): the same for the "new photos" count.
CREATE INDEX alert_events_created ON alert_events(created_at);
CREATE INDEX photos_uploaded ON photos(uploaded_at);
