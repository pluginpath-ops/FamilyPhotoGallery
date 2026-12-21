// The circle that stands for you: last in both bars, and at the top of the menu it opens (lib/marks.js says what is in it).
import { state } from "./api.js";
import { h, clear, icon } from "./ui.js";
import { circlePicture } from "./lib/marks.js";

/** The person in the family this browser's owner is linked to, from the people list the page already holds; null if none. */
export const myPerson = () => (state.me?.person_id && state.people.find((p) => p.id === state.me.person_id)) || null;

function fill(el) {
  const pic = circlePicture(state.me);
  clear(el, pic.kind === "initial" ? pic.text : icon("person"));
  return el;
}
/** A circle that follows changes (drawCircles). `big` for the menu. */
export const circle = ({ big = false } = {}) => fill(h(`span.you-face${big ? ".big" : ""}`, { "data-circle": "", "aria-hidden": "true" }));
/** Redraw every circle on the page: the name changed. */
export const drawCircles = () => document.querySelectorAll("[data-circle]").forEach(fill);
