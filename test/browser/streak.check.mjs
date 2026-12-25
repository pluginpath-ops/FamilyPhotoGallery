// The points dot: only for someone with a weekly streak to lose, and gone once the menu has been opened.
import { addWeeks, weekStart } from "../../public/js/lib/scoring.js";
// The week before last is kept as a total; last week is still worked out from the edits made in it.
const last = addWeeks(weekStart(), -1), before = addWeeks(weekStart(), -2), at = `datetime('${last}', '+3 days')`;
export const sql = `INSERT INTO devices (id, name, status, can_upload, ua, approved_at) VALUES ('streaker', 'Streaker', 'trusted', 0, '', datetime('now')), ('newcomer', 'Newcomer', 'trusted', 0, '', datetime('now'));
  INSERT INTO leaderboard_weeks (week_start, who, name, points, streak_len, streak_bonus) VALUES ('${before}', 'd:streaker', '', 150, 2, 40);
  INSERT INTO edits (entity, entity_id, field, old_value, new_value, device_id, author_name, status, created_at) VALUES ${[6, 7, 8].map((id) => `('photo', ${id}, 'date_text', 'null', '"1984"', 'streaker', 'Streaker', 'accepted', ${at})`).join()};
  INSERT OR REPLACE INTO settings (key, value) VALUES ('leaderboard_frozen_through', '${before}'), ('points_streak_threshold', '10');`;

export default async function (t) {
  const [streaker, newcomer] = await Promise.all(["streaker", "newcomer"].map((device) => t.open({ device })));
  const dot = (page) => page.eval(`document.querySelector("nav.side .you-face").classList.contains("has-dot")`);
  const read = async (page) => { await page.go("#/about"); await page.go("#/"); }; // What's new would be a dot of its own
  await t.step(streaker, "a streak to lose", async () => {
    await read(streaker);
    await streaker.until(`document.querySelector("nav.side .you-face").classList.contains("has-dot")`, 8000);
    t.ok("someone with a streak that isn't safe yet gets a dot", true);
    await streaker.click("button.you");
    t.ok("the menu starts with what it is about", (await streaker.text(".me-pts-card")).includes("3 wk streak"), await streaker.text(".me-pts-card"));
    await streaker.closeDialogs();
    t.ok("opening it clears the dot", !(await dot(streaker)));
    await streaker.send("Page.reload");
    await streaker.until(`document.querySelector("button.you")`, 10000);
    await new Promise((r) => setTimeout(r, 3500)); // the page asks for the points a moment after it opens
    t.ok("for the rest of the week", !(await dot(streaker)));
  });
  await t.step(newcomer, "no streak", async () => {
    await read(newcomer);
    await newcomer.comeBack();
    t.ok("someone without a streak never gets it", !(await dot(newcomer)));
  });
}
