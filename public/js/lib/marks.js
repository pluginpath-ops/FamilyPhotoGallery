// The marks on the navigation: which button has a dot or a number, where a tap then goes, and what a screen reader says.
// One rule: a dot is a promise. Tap it and you see what it was about, and seeing it clears it. A number is work: it clears
// when the work is done. Pure, and the only place that decides, so a dot can't point one way and be described another.
import { waitingLabel } from "./waiting.js";

const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Is there a weekly streak to lose, not yet safe this week, that hasn't been looked at this week? `score` is provisional.js getScore(). */
export const streakAtRisk = (score, week, seenWeek) => !!score && !score.muted && score.streakLen >= 1 && score.week < score.threshold && !(seenWeek && seenWeek >= week);

/** What the last button (and the page behind it) is called: it goes by the browser, so an admin's phone can still say Profile. */
export const circleName = (me) => (me?.is_admin ? "Admin" : "Profile");
/**
 * What is in the circle: your face, only if you are linked to a person who has a face picture and you said yes to showing it;
 * else the first letter of your name, or the person icon before you have one. `person`: the linked person's row in the people list.
 */
export function circlePicture(me, person = null) {
  if (person?.cover && person.id === me?.person_id && me.show_face === 1) return { kind: "face", key: person.cover };
  const first = [...String(me?.name || "").trim()][0];
  return first ? { kind: "initial", text: first.toUpperCase() } : { kind: "icon" };
}
/** Should the question "Show your face on your circle?" be asked? Once linked, until it is answered, and only if there is a face to show. */
export const askFace = (me, person) => !!(person?.cover && person.id === me?.person_id && (me.show_face ?? null) === null);

/** The address of the new photos: everything others added after photo `since`. It keeps its starting point, so reload and Back show the same ones. */
export const newPhotosHref = (since) => `#/?newer=${since}&uploaded=others`;
/** "3", or "999+" (the server stops counting at 1,000). */
export const freshLabel = (n) => (n > 999 ? "999+" : String(n));

/**
 * me: who this browser is (state.me). fresh: how many photos it hasn't looked at (true: some, not counted). since: newer than
 * which photo. change: an unseen What's new entry?
 * points: streakAtRisk(). Returns { photos, needs, about, circle }, each with { dot, href, label } (the label is the spoken one).
 */
export function navMarks({ me, fresh = 0, since = 0, change = false, points = false }) {
  const answered = me?.viewer ? 0 : me?.answered || 0, asked = me?.viewer ? 0 : me?.new_questions || 0;
  const waiting = me?.is_admin ? me.admin_waiting?.total || 0 : 0;
  const news = !!(change || points);
  return {
    photos: { dot: !!fresh, href: fresh ? newPhotosHref(since) : "#/", label: !fresh ? "Photos" : fresh === true ? "Photos, new photos" : `Photos, ${freshLabel(fresh)} new` },
    // Answers to your own questions first; new questions are at the top of the usual list, and the dot stays for them until it is opened.
    needs: { dot: answered + asked > 0, href: answered ? "#/?asked=answered" : "#/?needs=1",
      label: ["Needs info", answered ? `${count(answered, "answer")} to your questions` : null, asked ? count(asked, "new question") : null].filter(Boolean).join(", ") },
    about: { dot: !!change, href: change ? "#/about" : null, label: change ? "About this site, something new" : "About this site" },
    // One mark at a time: work (the admin's number) wins over news (the dot). The menu shows both.
    circle: {
      count: waiting ? waitingLabel(me.admin_waiting) : "", dot: !waiting && news, change: !!change, points: !!points,
      label: [circleName(me), me?.name || null, waiting ? `${waiting} waiting for you` : news ? "something new" : null].filter(Boolean).join(", "),
    },
  };
}
