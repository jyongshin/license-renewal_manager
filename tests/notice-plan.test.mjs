import assert from "node:assert/strict";
import { test } from "node:test";
import {
  isNoticeEligible,
  planNoticeActions,
  shouldShowReminderAlert,
} from "../src/main/scheduler/notice-plan.ts";

const term = { id: 1, endDate: "2027-01-01", status: "진행 중", reminderExcluded: false };
const d30 = { id: 1, type: "D-30 안내", scheduledDate: "2026-12-02", status: "예정", term };
const d15 = { id: 2, type: "D-15 리마인드", scheduledDate: "2026-12-17", status: "예정", term };
const d10 = { id: 3, type: "D-10 알림", scheduledDate: "2026-12-22", status: "예정", term };

test("D-15 and D-10 require an unknown response, and the exclusion applies only to D-15", () => {
  for (const notice of [d30, d15, d10]) assert.equal(isNoticeEligible(notice), true);
  for (const response of ["갱신", "미갱신"]) {
    const confirmed = { ...term, response };
    assert.equal(isNoticeEligible({ ...d30, term: confirmed }), true);
    assert.equal(isNoticeEligible({ ...d15, term: confirmed }), false);
    assert.equal(isNoticeEligible({ ...d10, term: confirmed }), false);
  }
  const excluded = { ...term, response: "미확인", reminderExcluded: true };
  assert.equal(isNoticeEligible({ ...d15, term: excluded }), false);
  assert.equal(isNoticeEligible({ ...d10, term: excluded }), true);
  assert.equal(isNoticeEligible({ ...d30, term: { ...term, status: "미갱신 종료" } }), false);
});

test("the pre-reminder appears when due or when the app reopens, once per persisted alert", () => {
  const monday = { ...d15, scheduledDate: "2026-12-21" };
  const holidays = new Set();
  const friday = new Date("2026-12-18T01:00:00Z");
  const saturday = new Date("2026-12-19T01:00:00Z");
  assert.equal(shouldShowReminderAlert(monday, new Date(friday.getTime() - 1), holidays, false), false);
  assert.equal(shouldShowReminderAlert(monday, friday, holidays, false), true);
  assert.equal(shouldShowReminderAlert(monday, saturday, holidays, false), true);
  assert.equal(shouldShowReminderAlert(monday, saturday, holidays, true), false);
  assert.equal(shouldShowReminderAlert({ ...monday, status: "성공" }, saturday, holidays, false), false);
  const excluded = { ...monday, term: { ...term, reminderExcluded: true } };
  assert.equal(shouldShowReminderAlert(excluded, friday, holidays, false), false);
});

test("polling never sends before 10 KST and never reclaims an already locked notice", () => {
  const locked = { ...d30, status: "발송 중" };
  const now = new Date("2026-12-17T01:00:00Z");
  assert.deepEqual(planNoticeActions([locked, d15], new Date(now.getTime() - 1), "poll").actions, []);
  assert.deepEqual(planNoticeActions([locked, d15, d10], now, "poll").actions, [
    { noticeId: 2, action: "send", isDelayed: false },
  ]);
});

test("startup keeps the newest eligible past stage, leaves future stages alone, and works per term", () => {
  const other = { ...d30, id: 4, term: { ...term, id: 2 } };
  assert.deepEqual(planNoticeActions([d30, d15, d10, other], new Date("2026-12-18T01:00:00Z"), "startup"), {
    actions: [
      { noticeId: 1, action: "skip", reason: "superseded" },
      { noticeId: 2, action: "send", isDelayed: true },
      { noticeId: 4, action: "send", isDelayed: true },
    ],
    expiredTermIds: [],
  });
});

test("startup prioritizes D-10 when holidays move it onto the same date as D-15", () => {
  const moved = { ...d10, scheduledDate: d15.scheduledDate };
  const scheduledTime = new Date("2026-12-17T01:00:00Z");
  assert.deepEqual(planNoticeActions([moved, d15], scheduledTime, "startup").actions, [
    { noticeId: 2, action: "skip", reason: "superseded" },
    { noticeId: 3, action: "send", isDelayed: false },
  ]);
});

test("startup cancels ineligible stages before picking the latest eligible notice", () => {
  const confirmed = { ...term, response: "갱신" };
  const notices = [d30, d15, d10].map((notice) => ({ ...notice, term: confirmed }));
  assert.deepEqual(planNoticeActions(notices, new Date("2026-12-23T01:00:00Z"), "startup").actions, [
    { noticeId: 2, action: "cancel" },
    { noticeId: 3, action: "cancel" },
    { noticeId: 1, action: "send", isDelayed: true },
  ]);
});

test("expired notices are skipped and request just one delayed alert per term", () => {
  const lastMoment = new Date("2027-01-01T14:59:59.999Z");
  const nextDay = new Date("2027-01-01T15:00:00.000Z");
  assert.deepEqual(planNoticeActions([d10], lastMoment, "startup").actions, [
    { noticeId: 3, action: "send", isDelayed: true },
  ]);
  assert.deepEqual(planNoticeActions([d30, d15, d10], nextDay, "startup"), {
    actions: [1, 2, 3].map((noticeId) => ({ noticeId, action: "skip", reason: "expired" })),
    expiredTermIds: [1],
  });
});
