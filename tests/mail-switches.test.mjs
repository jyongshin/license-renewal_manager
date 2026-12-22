import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { migrateDatabase } from "../src/main/db/migrate.ts";
import { nextSwitches, readSwitches, switchesOf, switchesOff } from "../src/main/mail/switches.ts";
import { NoticeStore } from "../src/main/scheduler/notice-store.ts";
import { Scheduler } from "../src/main/scheduler/scheduler.ts";

// N06: mail is optional and off by default; turning a switch on never flushes past schedules.
const migrations = fileURLToPath(new URL("../src/main/db/migrations", import.meta.url));
const off = { customer: null, internal: null };
// 2026-01-01 ~ 2027-01-01: D-30 2026-12-02, D-15 2026-12-17 (pre-share 12-16), D-10 2026-12-22.
const kst = (text) => new Date(`${text.replace(" ", "T")}+09:00`);

function fixture(t) {
  const database = new DatabaseSync(":memory:");
  t.after(() => database.close());
  migrateDatabase(database, migrations);
  database.exec(`
    INSERT INTO Vendor VALUES (1, 'Vendor');
    INSERT INTO Solution VALUES (1, 1, 'Product');
    INSERT INTO Party VALUES (1, 'Customer', '고객사');
    INSERT INTO Contact VALUES (1, 1, 'Contact', 'customer@example.test', 1, 1);
    INSERT INTO SalesRep VALUES (1, 'Sales', 'sales@example.test', 1);
    INSERT INTO Contract (
      id, solution_id, representative_account, recipient_party_id, to_contact_id,
      end_customer_id, route_type, source
    ) VALUES (1, 1, 'admin', 1, 1, 1, '직접 계약', '직접 등록');
    INSERT INTO ContractTerm (id, contract_id, term_no, start_at, end_at, sales_rep_id)
    VALUES (1, 1, 1, '2026-01-01', '2027-01-01', 1);
  `);
  const store = new NoticeStore(database);
  store.scheduleTermNotices(1);
  return { database, store };
}

function statuses(database) {
  return database.prepare("SELECT send_status FROM RenewalNotice ORDER BY id").all().map((row) => row.send_status);
}

function recorder(store, clock, switches) {
  const sent = [];
  const options = {
    now: () => clock.now,
    onReminder() {},
    onError(error) { assert.fail(error); },
    async send(notice) { sent.push(notice); return { status: "accepted" }; },
    async shareReminders(share) { sent.push(share); return { status: "accepted" }; },
  };
  if (switches) options.switches = () => switches.value;
  return { sent, scheduler: new Scheduler(store, options) };
}

test("with both switches off, or no switch setting at all, nothing is sent but alerts still appear", async (t) => {
  const { database, store } = fixture(t);
  const clock = { now: kst("2026-12-23 11:00:00") };
  for (const switches of [{ value: off }, undefined]) {
    const { sent, scheduler } = recorder(store, clock, switches);
    await scheduler.check();
    await scheduler.check();
    assert.equal(sent.length, 0);
  }
  assert.deepEqual(statuses(database), ["예정", "예정", "예정"]);
  assert.equal(database.prepare("SELECT COUNT(*) AS count FROM MailAttempt").get().count, 0);
  assert.equal(database.prepare("SELECT alert_type FROM AdminAlert").get().alert_type, "D-15 전날");
});

test("turning a switch on right after due dates passed does not send the missed mail all at once", async (t) => {
  const { database, store } = fixture(t);
  const clock = { now: kst("2026-12-23 11:00:00") };
  const switches = { value: { customer: "2026-12-20 10:30:00", internal: null } };
  const { sent, scheduler } = recorder(store, clock, switches);
  await scheduler.check();
  assert.equal(sent.length, 0);
  assert.deepEqual(statuses(database), ["건너뜀", "건너뜀", "예정"]);

  switches.value = { ...switches.value, internal: "2026-12-23 11:00:00" };
  await scheduler.check();
  assert.equal(sent.length, 0);
  assert.deepEqual(statuses(database), ["건너뜀", "건너뜀", "건너뜀"]);
});

test("the D-15 pre-share to sales is not sent when its 10:00 slot passed before the internal switch was on", async (t) => {
  const { database, store } = fixture(t);
  const clock = { now: kst("2026-12-16 11:00:00") };
  const { sent, scheduler } = recorder(store, clock, { value: { customer: null, internal: "2026-12-16 10:30:00" } });
  await scheduler.check();
  assert.equal(sent.length, 0);
  assert.equal(database.prepare("SELECT sales_share_state FROM AdminAlert WHERE alert_type = 'D-15 전날'")
    .get().sales_share_state, "취소");
});

test("after a switch is on, later schedules send, and each switch covers only its own recipients", async (t) => {
  const { database, store } = fixture(t);
  const clock = { now: kst("2026-12-02 10:00:00") };
  const switches = { value: { customer: "2026-11-30 09:00:00", internal: null } };
  const { sent, scheduler } = recorder(store, clock, switches);
  await scheduler.check();
  clock.now = kst("2026-12-16 10:00:00");
  await scheduler.check();
  clock.now = kst("2026-12-17 10:00:00");
  await scheduler.check();
  clock.now = kst("2026-12-22 10:00:00");
  await scheduler.check();
  assert.deepEqual(sent.map((notice) => notice.type), ["D-30 안내", "D-15 리마인드"]);
  assert.equal(sent[0].to, "customer@example.test");
  assert.equal(sent[0].cc, "sales@example.test");
  assert.deepEqual(statuses(database), ["성공", "성공", "예정"]);
  assert.equal(store.claim(3, clock.now, false, switches.value), undefined);
});

test("a manual resend needs the matching switch", (t) => {
  const { store } = fixture(t);
  const on = { customer: "2026-11-30 09:00:00", internal: null };
  const now = kst("2026-12-02 10:00:00");
  const notice = store.claim(1, now, false, on);
  store.complete(notice, { status: "accepted" }, now);
  assert.equal(store.recordBounce(notice.messageId, notice.to, now), true);
  assert.throws(() => store.reserveResend(1, "fixed@example.test", now, off), /스위치가 꺼져/);
  assert.equal(store.reserveResend(1, "fixed@example.test", now, on).to, "fixed@example.test");
});

test("switch settings: the legacy flag reads as off and the on-time is kept while a switch stays on", () => {
  assert.deepEqual(readSwitches({ enabled: true }), switchesOff);
  assert.deepEqual(readSwitches({ customerEnabled: true }), switchesOff);
  const first = nextSwitches({ customerEnabled: true }, switchesOff, kst("2026-12-16 09:00:00"));
  assert.deepEqual(switchesOf(first), { customer: "2026-12-16 09:00:00", internal: null });
  const kept = nextSwitches({ customerEnabled: true, internalEnabled: true }, first, kst("2026-12-18 09:00:00"));
  assert.deepEqual(switchesOf(kept), { customer: "2026-12-16 09:00:00", internal: "2026-12-18 09:00:00" });
  const offAgain = nextSwitches({ internalEnabled: true }, kept, kst("2026-12-19 09:00:00"));
  assert.deepEqual(switchesOf(offAgain), { customer: null, internal: "2026-12-18 09:00:00" });
  const again = nextSwitches({ customerEnabled: true, internalEnabled: true }, offAgain, kst("2026-12-20 09:00:00"));
  assert.equal(again.customerEnabledAt, "2026-12-20 09:00:00");
});
