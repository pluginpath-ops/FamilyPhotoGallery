// Picture files in storage are named after what is in them, so two photos (or two faces) can share one. Before files are deleted,
// this says which of them something else still needs.

/**
 * Of these keys (o/ s/ d/ m/ t/ f/), the ones nothing uses: no photo, no face's picture and no edit that can be undone.
 * `gone`: a photo that is about to be deleted for good, whose own uses don't count.
 */
export async function unusedKeys(db, keys, gone = null) {
  const list = [...new Set(keys.filter(Boolean))];
  if (!list.length) return [];
  // One lookup per key, each on an index (migration 0059; sha256 and source_sha256 have their own).
  const { results } = await db.prepare(`SELECT k.value AS key FROM json_each(?1) k WHERE NOT CASE substr(k.value, 1, 1)
      WHEN 'o' THEN EXISTS (SELECT 1 FROM photos WHERE sha256 = substr(k.value, 3, 64) AND id IS NOT ?2)
      WHEN 's' THEN EXISTS (SELECT 1 FROM photos WHERE source_sha256 = substr(k.value, 3, 64) AND id IS NOT ?2)
      WHEN 'd' THEN EXISTS (SELECT 1 FROM photos WHERE display_key = k.value AND id IS NOT ?2)
      WHEN 'm' THEN EXISTS (SELECT 1 FROM photos WHERE mid_key = k.value AND id IS NOT ?2)
      WHEN 't' THEN EXISTS (SELECT 1 FROM photos WHERE thumb_key = k.value AND id IS NOT ?2)
      WHEN 'f' THEN EXISTS (SELECT 1 FROM faces WHERE crop_key = k.value AND photo_id IS NOT ?2)
      ELSE 1 END
    AND (substr(k.value, 1, 1) = 'f' OR NOT EXISTS (SELECT 1 FROM edits WHERE entity = 'photo' AND field IN ('rotation', 'rotation_old', 'file')
      AND entity_id IS NOT ?2 AND (instr(old_value, k.value) OR instr(new_value, k.value))))`).bind(JSON.stringify(list), gone).all();
  return results.map((r) => r.key);
}
