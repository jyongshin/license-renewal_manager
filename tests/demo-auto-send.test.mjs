import assert from "node:assert/strict";
import { test } from "node:test";
import { createDemoAutoSender } from "../src/demo/auto-send.ts";
import { prepareDemoDelivery } from "../src/demo/mail.ts";

const from = "me@company.example";
const to = "tester@partner.example";

function testClock() {
  let due;
  let now = 0;
  return {
    now: () => now,
    after(callback, delay) {
      due = { callback, time: now + delay };
      return due;
    },
    clear(timer) {
      if (due === timer) due = undefined;
    },
    async advance(time) {
      now = time;
      if (due && due.time <= time) {
        const { callback } = due;
        due = undefined;
        callback();
      }
      await Promise.resolve();
    },
  };
}

test("demo sends exactly once after 60 seconds and blocks a duplicate reservation", async () => {
  const clock = testClock();
  const sent = [];
  const sender = createDemoAutoSender(async (mail) => {
    sent.push(mail);
    return { status: "submitted" };
  }, clock);
  assert.deepEqual(sender.schedule(prepareDemoDelivery(from, to, "D-15 리마인드")), {
    status: "scheduled", sender: from, recipient: to, dueAt: 60_000,
  });
  assert.throws(() => sender.schedule(prepareDemoDelivery(from, to, "D-30 안내")), /이미 예약/);
  await clock.advance(59_999);
  assert.equal(sent.length, 0);
  await clock.advance(60_000);
  await clock.advance(120_000);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].sender, from);
  assert.equal(sent[0].recipient, to);
  assert.match(sent[0].subject, /^\[데모\] D-15/);
  assert.equal(sender.getStatus().status, "submitted");
});

test("cancellation leaves nothing to send", async () => {
  const clock = testClock();
  const sender = createDemoAutoSender(async () => assert.fail("Unexpected delivery"), clock);
  sender.schedule(prepareDemoDelivery(from, to, "D-30 안내"));
  assert.equal(sender.cancel().status, "cancelled");
  await clock.advance(61_000);
  assert.equal(sender.getStatus().status, "cancelled");
});

test("an uncertain send result is neither retried nor replaceable in the same demo session", async () => {
  const clock = testClock();
  let attempts = 0;
  const sender = createDemoAutoSender(async () => {
    attempts += 1;
    return { status: "uncertain" };
  }, clock);
  sender.schedule(prepareDemoDelivery(from, to, "D-10 알림"));
  await clock.advance(60_000);
  await clock.advance(120_000);
  assert.equal(attempts, 1);
  assert.equal(sender.getStatus().status, "uncertain");
  assert.throws(() => sender.schedule(prepareDemoDelivery(from, to, "D-10 알림")), /이전 발송 결과/);
});
