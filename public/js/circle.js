// The circle that stands for you: last in both bars, and at the top of the menu it opens (lib/marks.js says what is in it).
import { state, imgUrl } from "./api.js";
import { h, clear, icon } from "./ui.js";
import { circlePicture } from "./lib/marks.js";

/** The person in the family this browser's owner is linked to, from the people list the page already holds; null if none. */
export const myPerson = () => (state.me?.person_id && state.people.find((p) => p.id === state.me.person_id)) || null;

/** Draw one circle. A face that doesn't load gives way to the initial. */
function fill(el, me = state.me) {
  const person = myPerson(), pic = circlePicture(me, person), other = () => { const p = circlePicture(me); return p.kind === "initial" ? p.text : icon("person"); };
  clear(el, pic.kind === "face" ? h("img", { src: imgUrl(pic.key), alt: "", onerror: (e) => e.target.replaceWith(other()) }) : other());
  return el;
}
/** What the circle would look like with this answer about the face, for the question itself. */
export const circlePreview = (showFace) => fill(h("span.you-face.big", { "aria-hidden": "true" }), { ...state.me, show_face: showFace ? 1 : 0 });
/** A circle that follows changes (drawCircles). `big` for the menu. */
export const circle = ({ big = false } = {}) => fill(h(`span.you-face${big ? ".big" : ""}`, { "data-circle": "", "aria-hidden": "true" }));
/** Redraw every circle on the page: the name, the person or the answer about the face changed. */
export const drawCircles = () => document.querySelectorAll("[data-circle]").forEach((el) => fill(el));
