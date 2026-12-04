// Questions about a photo's details: which details can be asked about, what they're called, and which saved field
// answers which question. Shared by the browser and the Worker.

/** The details someone can ask about, in the order they're shown. */
export const Q_FIELDS = ["date", "people", "place", "caption", "tags"];

/** Short names, as in the photo's details. */
export const Q_LABELS = { date: "When", people: "Who", place: "Where", caption: "Caption", tags: "Tags" };

/** The question a saved field answers ("city" answers "where"), or null. */
export function questionFor(editField) {
  if (editField === "date_text") return "date";
  if (editField === "people" || editField === "caption" || editField === "tags") return editField;
  if (["place", "city", "state", "country", "geo"].includes(editField)) return "place";
  return null;
}

/** Whether a newly saved value counts as an answer: clearing a detail doesn't answer anything. */
export function isAnswer(value) {
  if (value === null || value === undefined) return false;
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === "object") return Object.values(value).some((v) => v !== null && v !== "");
  return String(value).trim() !== "";
}

/** "date,people" (photos.asked) -> ["date", "people"], known fields only, in the usual order. */
export function parseAsked(asked) {
  const set = new Set(String(asked || "").split(","));
  return Q_FIELDS.filter((f) => set.has(f));
}

/** "When + Who" for a photo's label in the grid. */
export const askedLabel = (asked) => parseAsked(asked).map((f) => Q_LABELS[f]).join(" + ");
