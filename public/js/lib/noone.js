// "No one to name": the answer to "who is in this photo?" when there is nobody to name (scenery, or only strangers).
// It is one built-in entry in People with a fixed id, the same on every site (migration 0058), shown on the photo like
// a name and listed on the People page so those photos can be found again. The entry is marked hidden, which keeps it
// out of everywhere a person is listed or picked (name boxes, faces, the map and family tree, groups, "this is me",
// merging and removing); the few places that do show it ask for it by this id. Shared by the browser and the Worker.

/** Real people are numbered from 1. Not 0: "is there a person?" tests would read it as nobody. */
export const NO_ONE = -1;
export const NO_ONE_NAME = "No one to name";

/** Whether a typed name is the reserved one (nobody else may be called it). */
export const isNoOneName = (name) => String(name ?? "").trim().replace(/\s+/g, " ").toLowerCase() === NO_ONE_NAME.toLowerCase();

/** A photo's people with "No one to name" kept only when it is alone: a real name answers "who" better. */
export const keepNoOneAlone = (ids) => (ids.length > 1 ? ids.filter((id) => id !== NO_ONE) : ids);

/**
 * Whether to offer "No one to name" for a photo (shaped like GET /api/photos/:id, waiting changes included):
 * null when somebody is on it, someone is asking who is, or a face has a suggested name to answer first; else
 * { faces: the unnamed faces' ids (the offer marks them "Not a face"), noneFound: the face finder looked and found nothing }.
 */
export function noOneOffer(photo) {
  if (!photo || photo.deleted_at || photo.people?.length) return null;
  if ((photo.questions || []).some((q) => q.state === "open" && q.field === "people")) return null;
  const faces = photo.faces || [];
  if (faces.some((f) => (f.status ?? "named") !== "detected" || f.suggest_name)) return null;
  return { faces: faces.map((f) => f.id), noneFound: !!photo.faces_scanned && !faces.length && !photo.faces_set_aside };
}
