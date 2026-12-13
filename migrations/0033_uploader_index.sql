-- The "uploaded by me" filter (src/photos.js) looks photos up by the devices that uploaded them, instead of reading every photo.
CREATE INDEX photos_uploaded_by ON photos(uploaded_by);
