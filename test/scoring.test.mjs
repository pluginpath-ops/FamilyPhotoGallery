// Pure scoring rules: week math, age bonus, streak escalation/reset, and daily upload bonus cap.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  POINTS,
  weekStart,
  weekStartSql,
  addWeeks,
  ageBonus,
  streakBonusFor,
  computeWeekStreak,
  applyUploadBonusCap,
} from "../public/js/lib/scoring.js";

test("weekStart: weeks start Monday 08:00 UTC (about 3 am in New York), named by their Monday", () => {
  assert.equal(weekStart("2026-12-18 23:59:59"), "2026-12-14"); // Friday -> Monday
  assert.equal(weekStart("2026-12-14 08:00:00"), "2026-12-14"); // Monday 08:00 starts it
  assert.equal(weekStart("2026-12-14 07:59:59"), "2026-12-07"); // Monday before 08:00 is still last week
  assert.equal(weekStart("2026-12-20 23:00:00"), "2026-12-14"); // Sunday evening (US) -> same week
  assert.equal(weekStart(new Date("2026-12-21T08:00:00Z")), "2026-12-21"); // Next Monday 08:00
  assert.equal(weekStartSql("2026-12-21"), "2026-12-21 08:00:00");
  assert.equal(addWeeks("2026-12-14", -2), "2026-11-30");
  assert.equal(addWeeks("2026-12-14", 1), "2026-12-21");
});

test("ageBonus awards +10 pts per full decade old", () => {
  assert.equal(ageBonus(null, 2026), 0);
  assert.equal(ageBonus("2026-01-01", 2026), 0);
  assert.equal(ageBonus("2020-06-01", 2026), 0);
  assert.equal(ageBonus("2016-12-31", 2026), 10);
  assert.equal(ageBonus("2014-05-01", 2026), 10);
  assert.equal(ageBonus("1984-01-01", 2026), 40);
  assert.equal(ageBonus("1964-08-15", 2026), 60);
  assert.equal(ageBonus("2030-01-01", 2026), 0);
});

test("streakBonusFor escalates +20 per week after week 1 and caps at +60", () => {
  assert.equal(streakBonusFor(0), 0);
  assert.equal(streakBonusFor(1), 0);
  assert.equal(streakBonusFor(2), 20);
  assert.equal(streakBonusFor(3), 40);
  assert.equal(streakBonusFor(4), 60);
  assert.equal(streakBonusFor(10), 60);
});

test("computeWeekStreak qualifies at threshold and resets on miss", () => {
  assert.deepEqual(computeWeekStreak(99, 3), { qualifies: false, streakLen: 0, streakBonus: 0 });
  assert.deepEqual(computeWeekStreak(POINTS.streakThreshold, 0), { qualifies: true, streakLen: 1, streakBonus: 0 });
  assert.deepEqual(computeWeekStreak(120, 1), { qualifies: true, streakLen: 2, streakBonus: 20 });
  assert.deepEqual(computeWeekStreak(150, 2), { qualifies: true, streakLen: 3, streakBonus: 40 });
  assert.deepEqual(computeWeekStreak(200, 3), { qualifies: true, streakLen: 4, streakBonus: 60 });
  assert.deepEqual(computeWeekStreak(200, 6), { qualifies: true, streakLen: 7, streakBonus: 60 });
});

test("applyUploadBonusCap leaves unlimited when cap is 0 and caps per person per day otherwise", () => {
  const items = [
    { day: "2026-12-18", who: "n:ann", bonus: 60 },
    { day: "2026-12-18", who: "n:ann", bonus: 60 },
    { day: "2026-12-19", who: "n:ann", bonus: 40 },
    { day: "2026-12-18", who: "n:bob", bonus: 50 },
  ];
  const unlimited = applyUploadBonusCap(items, 0);
  assert.equal(unlimited.get("n:ann"), 160);
  assert.equal(unlimited.get("n:bob"), 50);

  const capped = applyUploadBonusCap(items, 100);
  assert.equal(capped.get("n:ann"), 140); // 100 on Dec 18 + 40 on Dec 19
  assert.equal(capped.get("n:bob"), 50);
});
