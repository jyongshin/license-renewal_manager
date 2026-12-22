import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { migrateDatabase } from "../src/main/db/migrate.ts";
import { NoticeStore } from "../src/main/scheduler/notice-store.ts";
import { Scheduler } from "../src/main/scheduler/scheduler.ts";

const migrations = fileURLToPath(new URL("../src/main/db/migrations", import.meta.url));
const d30Due = new Date("2026-12-02T01:00:00Z");
// N06: both switches turned on well before every schedule used here.
const on = { customer: "2026-11-01 00:00:00", internal: "2026-11-01 00:00:00" };
const off = { customer: null, internal: null };

function seed(database) {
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

function fixture(t) {
  const database = new DatabaseSync(":memory:");
  t.after(() => database.close());
  return seed(database);
}

function status(database, id) {
  return database.prepare("SELECT send_status FROM RenewalNotice WHERE id = ?").get(id).send_status;
}

test("scheduling changes pending originals and preserves already claimed rows", (t) => {
  const { database, store } = fixture(t);
  assert.ok(store.claim(1, d30Due, false, on));
  database.exec(`
    UPDATE ContractTerm SET end_at = '2027-01-05';
    INSERT INTO Holiday (holiday_date, name, holiday_type) VALUES ('2026-12-21', '휴일', '회사 휴일');
  `);
  store.scheduleTermNotices(1);
  assert.deepEqual(
    database.prepare("SELECT scheduled_date FROM RenewalNotice ORDER BY id").all().map((row) => row.scheduled_date),
    ["2026-12-02", "2026-12-18", "2026-12-25"],
  );
});

test("an interrupted delivery lock survives reopening and blocks a second SQLite connection", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "renewal-claim-"));
  const filename = join(directory, "renewal.sqlite");
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const first = new DatabaseSync(filename);
  try {
    const { store } = seed(first);
    const errors = [];
    const scheduler = new Scheduler(store, {
      now: () => d30Due,
      switches: () => on,
      onReminder() {},
      onError(error) { errors.push(error); },
      async send() { throw new Error("Connection closed with an unknown delivery result"); },
    });
    await scheduler.check();
    assert.equal(errors.length, 1);
    const competing = new DatabaseSync(filename);
    try {
      assert.equal(new NoticeStore(competing).claim(1, d30Due, false, on), undefined);
    } finally {
      competing.close();
    }
  } finally {
    first.close();
  }
  const reopened = new DatabaseSync(filename);
  try {
    assert.equal(status(reopened, 1), "발송 중");
    const store = new NoticeStore(reopened);
    store.flagInterruptedAttempts(d30Due);
    assert.deepEqual(store.scan(d30Due, "startup", on).actions, []);
    store.resolveUncertain(1, true, d30Due);
    assert.equal(status(reopened, 1), "성공");
    assert.equal(reopened.prepare("SELECT resolved_at FROM AdminAlert").get().resolved_at, "2026-12-02 10:00:00");
  } finally {
    reopened.close();
  }
});

test("simultaneous checks share one delivery and record the result with delayed and D-10 alerts", async (t) => {
  const { database, store } = fixture(t);
  const now = new Date("2026-12-23T01:00:00Z");
  const calls = [];
  let release;
  const hold = new Promise((resolve) => { release = resolve; });
  const scheduler = new Scheduler(store, {
    now: () => now,
    switches: () => on,
    onReminder() {},
    onError(error) { assert.fail(error); },
    async send(notice) {
      calls.push(notice);
      assert.equal(status(database, notice.id), "발송 중");
      await hold;
      return { status: "accepted" };
    },
  });
  const first = scheduler.check();
  const second = scheduler.check();
  assert.equal(first, second);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].to, "sales@example.test");
  assert.equal(calls[0].cc, null);
  release();
  await first;
  await scheduler.check();
  assert.equal(calls.length, 1);
  assert.equal(status(database, 1), "건너뜀");
  assert.equal(status(database, 2), "건너뜀");
  assert.equal(status(database, 3), "성공");
  assert.equal(scheduler.lastCheck, "2026-12-23 10:00:00");
  assert.deepEqual(
    database.prepare("SELECT alert_type FROM AdminAlert WHERE notice_id = 3 ORDER BY id").all()
      .map((row) => row.alert_type),
    ["지연 발송", "D-10"],
  );
});

test("the reminder is stored once, and later response changes cancel a previously scanned notice", (t) => {
  const { database, store } = fixture(t);
  const reminderTime = new Date("2026-12-16T01:00:00Z");
  assert.deepEqual(store.scan(reminderTime, "startup", off).reminderIds, [2]);
  assert.deepEqual(store.scan(reminderTime, "poll", off).reminderIds, []);
  assert.equal(status(database, 1), "예정");
  const dueTime = new Date("2026-12-17T01:00:00Z");
  assert.ok(store.scan(dueTime, "poll", on).actions.some((action) => action.noticeId === 2));
  database.exec(`
    INSERT INTO ResponseLog (term_id, response, recorded_at) VALUES (1, '갱신', '2026-12-17 10:00:00');
  `);
  assert.equal(store.claim(2, dueTime, false, on), undefined);
  assert.equal(status(database, 2), "취소");
});

test("only confirmed connection failures wait 30 minutes and stop after the third attempt", (t) => {
  const { database, store } = fixture(t);
  const problem = { status: "connection", reason: "connection refused" };
  for (let index = 0; index < 3; index += 1) {
    const now = new Date(d30Due.getTime() + index * 30 * 60_000);
    assert.equal(store.scan(now, "poll", on).actions.length, 1);
    const claimed = store.claim(1, now, false, on);
    assert.equal(claimed.attempt, index + 1);
    assert.equal(store.complete(claimed, problem, now), index === 2);
    const before = new Date(now.getTime() + 30 * 60_000 - 1_000);
    assert.equal(store.claim(1, before, false, on), undefined);
  }
  assert.equal(status(database, 1), "실패");
  assert.equal(database.prepare("SELECT COUNT(*) AS count FROM MailAttempt").get().count, 3);
  assert.equal(database.prepare("SELECT alert_type FROM AdminAlert").get().alert_type, "발송 실패");
});

test("a bounce changes only a matching delivery and does not generate a duplicate alert", (t) => {
  const { database, store } = fixture(t);
  const notice = store.claim(1, d30Due, false, on);
  store.complete(notice, { status: "accepted" }, d30Due);
  assert.equal(store.recordBounce(notice.messageId, "unknown@example.test", d30Due), false);
  assert.equal(store.recordBounce(notice.messageId, notice.to, d30Due), true);
  assert.equal(store.recordBounce(notice.messageId, notice.to, d30Due), false);
  assert.equal(status(database, 1), "실패");
  assert.equal(database.prepare("SELECT COUNT(*) AS count FROM AdminAlert").get().count, 1);
});

test("manual resend is limited to the corrected recipient and can retry before 10 KST", (t) => {
  const { database, store } = fixture(t);
  const original = store.claim(1, d30Due, false, on);
  store.complete(original, { status: "accepted" }, d30Due);
  assert.equal(store.recordBounce(original.messageId, original.cc, d30Due), true);
  assert.throws(() => store.reserveResend(1, "fixed@example.test", d30Due, on), /재발송할 수 없습니다/);
  assert.equal(store.recordBounce(original.messageId, original.to, d30Due), true);
  const nextMorning = new Date("2026-12-02T23:00:00Z");
  const resend = store.reserveResend(1, "fixed@example.test", nextMorning, on);
  assert.equal(resend.to, "fixed@example.test");
  assert.equal(resend.cc, null);
  assert.throws(() => store.reserveResend(1, "fixed@example.test", nextMorning, on), /재발송할 수 없습니다/);
  store.complete(resend, { status: "connection", reason: "server offline" }, nextMorning);
  const retry = new Date(nextMorning.getTime() + 30 * 60_000);
  assert.ok(store.scan(retry, "poll", on).actions.some((action) => action.noticeId === resend.id));
  assert.equal(store.claim(resend.id, retry, false, on).to, "fixed@example.test");
  assert.equal(status(database, 1), "실패");
});
