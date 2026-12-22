import assert from "node:assert/strict";
import { test } from "node:test";
import {
  calculateEndDate,
  calculateNoticeDates,
  calculateReminderAlertDate,
  getKstDate,
  getNoticeTime,
} from "../src/shared/renewal-dates.ts";

test("a one-year term ends on the anniversary and produces the three required schedule dates", () => {
  const end = calculateEndDate("2026-01-01", 1);
  assert.equal(end, "2027-01-01");
  assert.deepEqual(calculateNoticeDates(end, new Set()), {
    "D-30 안내": "2026-12-02",
    "D-15 리마인드": "2026-12-17",
    "D-10 알림": "2026-12-22",
  });
});

test("a three-year term only produces notices for the final expiry", () => {
  const end = calculateEndDate("2026-01-01", 3);
  assert.equal(end, "2029-01-01");
  assert.deepEqual(calculateNoticeDates(end, new Set()), {
    "D-30 안내": "2028-12-01",
    "D-15 리마인드": "2028-12-15",
    "D-10 알림": "2028-12-22",
  });
});

test("leap-day anniversaries move to March 1 only in non-leap years", () => {
  assert.equal(calculateEndDate("2024-02-29", 1), "2025-03-01");
  assert.equal(calculateEndDate("2024-02-29", 4), "2028-02-29");
  assert.equal(calculateEndDate("2026-03-01", 1), "2027-03-01");
  assert.throws(() => calculateEndDate("2026-02-29", 1), RangeError);
  assert.throws(() => calculateEndDate("2026-03-01", 0), RangeError);
  assert.throws(() => calculateEndDate("2026-03-01", 1.5), RangeError);
});

test("weekends and consecutive registered holidays roll back to the previous business day", () => {
  const holidays = new Set(["2026-12-03", "2026-12-04", "2026-12-21"]);
  const end = "2027-01-05";
  assert.deepEqual(calculateNoticeDates(end, holidays), {
    "D-30 안내": "2026-12-02",
    "D-15 리마인드": "2026-12-18",
    "D-10 알림": "2026-12-25",
  });
  assert.equal(calculateNoticeDates(end, new Set())["D-15 리마인드"], "2026-12-21");
});

test("the D-15 alert is scheduled on the business day before the adjusted send date", () => {
  assert.equal(calculateReminderAlertDate("2026-12-21", new Set()), "2026-12-18");
  const holidays = new Set(["2026-12-18", "2026-12-21"]);
  const sendDate = calculateNoticeDates("2027-01-05", holidays)["D-15 리마인드"];
  assert.equal(sendDate, "2026-12-17");
  assert.equal(calculateReminderAlertDate(sendDate, holidays), "2026-12-16");
});

test("send time and calendar-day boundaries are always KST", () => {
  assert.equal(getNoticeTime("2026-12-02"), Date.parse("2026-12-02T01:00:00Z"));
  assert.equal(getKstDate(new Date("2026-12-31T14:59:59.999Z")), "2026-12-31");
  assert.equal(getKstDate(new Date("2026-12-31T15:00:00.000Z")), "2027-01-01");
});
