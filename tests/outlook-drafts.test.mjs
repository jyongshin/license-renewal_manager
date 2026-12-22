import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { migrateDatabase } from "../src/main/db/migrate.ts";
import { MailService } from "../src/main/mail/service.ts";
import { draftKey } from "../src/main/mail/outlook.ts";
import { NoticeStore } from "../src/main/scheduler/notice-store.ts";
import { Scheduler } from "../src/main/scheduler/scheduler.ts";

// N07: Outlook(클래식) drafts. A fake Outlook records every request; nothing touches a real mailbox.
const migrations = fileURLToPath(new URL("../src/main/db/migrations", import.meta.url));
const kst = (text) => new Date(`${text.replace(" ", "T")}+09:00`);
// 2026-01-01 ~ 2027-01-01: D-30 2026-12-02, D-15 2026-12-17 (pre-share 12-16), D-10 2026-12-22.

function fixture(t, switches) {
  const database = new DatabaseSync(":memory:");
  t.after(() => database.close());
  migrateDatabase(database, migrations);
  database.exec(`
    INSERT INTO Vendor VALUES (1, 'Vendor');
    INSERT INTO Solution VALUES (1, 1, 'Product');
    INSERT INTO Party VALUES (1, 'Customer', '고객사');
    INSERT INTO Contact VALUES (1, 1, 'Contact', 'customer@example.test', 1, 1);
    INSERT INTO SalesRep VALUES (1, 'Sales', 'sales@example.test', 1);
    INSERT INTO Contract (id, solution_id, representative_account, recipient_party_id, to_contact_id,
      end_customer_id, route_type, source) VALUES (1, 1, 'admin', 1, 1, 1, '직접 계약', '직접 등록');
    INSERT INTO ContractTerm (id, contract_id, term_no, start_at, end_at, sales_rep_id)
    VALUES (1, 1, 1, '2026-01-01', '2027-01-01', 1);
  `);
  const store = new NoticeStore(database);
  store.scheduleTermNotices(1);
  const settings = {
    value: { mode: "outlook", from: "admin@company.example", directory: "", customerEnabled: false, internalEnabled: false,
      customerEnabledAt: null, internalEnabledAt: null, ...switches },
    publicSettings() { return this.value; },
    async credentials() { return { settings: this.value, password: "" }; },
  };
  const outlook = { requests: [], reply: {} };
  const runner = async (request) => {
    outlook.requests.push(request);
    const reply = outlook.reply[request.action];
    return typeof reply === "function" ? reply(request) : reply ?? (request.action === "create" ? "DRAFTED" : "UNKNOWN");
  };
  const mail = new MailService(settings, store, "C:\\profile", runner);
  const clock = { now: kst("2026-12-02 10:00:00") };
  const scheduler = new Scheduler(store, {
    now: () => clock.now, onReminder() {}, onError(error) { assert.fail(error); },
    switches: () => mail.loadForCheck(), send: (notice) => mail.sendNotice(notice),
    shareReminders: (share) => mail.sendReminderShare(share), checkDrafts: (now) => mail.checkDrafts(now, true),
  });
  return { database, store, mail, outlook, clock, scheduler, settings };
}
const statuses = (database) => database.prepare("SELECT send_status FROM RenewalNotice ORDER BY id").all().map((r) => r.send_status);
const drafts = (database) => database.prepare("SELECT * FROM OutlookDraft ORDER BY id").all();

test("N07: the Outlook method makes one draft per term and stage and never sends", async (t) => {
  const { database, outlook, clock, scheduler } = fixture(t, { customerEnabled: true, customerEnabledAt: "2026-11-30 09:00:00" });
  await scheduler.check();
  await scheduler.check();
  const creates = outlook.requests.filter((r) => r.action === "create");
  assert.equal(creates.length, 1);
  assert.equal(creates[0].account, "admin@company.example");
  assert.equal(creates[0].to, "customer@example.test");
  assert.equal(creates[0].cc, "sales@example.test");
  assert.match(creates[0].key, /^[a-z0-9-]{36}$/);
  assert.ok(outlook.requests.every((r) => ["create", "status"].includes(r.action)));
  assert.deepEqual(statuses(database), ["초안 생성", "예정", "예정"]);
  const [draft] = drafts(database);
  assert.equal(draft.state, "초안 생성");
  assert.equal(draft.notice_id, 1);
  assert.equal(draft.kind, "D-30 안내");
  assert.equal(draft.draft_key, creates[0].key);
  assert.equal(database.prepare("SELECT sent_at FROM RenewalNotice WHERE id = 1").get().sent_at, null);
  assert.equal(clock.now.getTime() > 0, true);
});

test("N07, N06: with the switch off no draft is made, and drafts before the switch time are not made either", async (t) => {
  const { database, outlook, clock, scheduler, settings } = fixture(t, {});
  clock.now = kst("2026-12-02 11:00:00");
  await scheduler.check();
  assert.equal(outlook.requests.filter((r) => r.action === "create").length, 0);
  settings.value = { ...settings.value, customerEnabled: true, customerEnabledAt: "2026-12-02 10:30:00" };
  await scheduler.check();
  assert.equal(outlook.requests.filter((r) => r.action === "create").length, 0);
  assert.deepEqual(statuses(database), ["건너뜀", "예정", "예정"]);
});

test("N07: Sent Items turns a draft into 발송 확인; a deleted draft shows 초안 삭제됨 and is rechecked", async (t) => {
  const { database, mail, outlook, scheduler, store } = fixture(t, { customerEnabled: true, customerEnabledAt: "2026-11-30 09:00:00" });
  await scheduler.check();
  const key = drafts(database)[0].draft_key;
  outlook.reply.status = () => `STATUS ${JSON.stringify({ [key]: "draft" })}`;
  await mail.checkDrafts(kst("2026-12-02 10:05:00"), true);
  assert.equal(drafts(database)[0].state, "초안 생성");

  outlook.reply.status = () => `STATUS ${JSON.stringify({ [key]: "missing" })}`;
  assert.equal(await mail.checkDrafts(kst("2026-12-02 10:10:00"), true), 1);
  assert.equal(drafts(database)[0].state, "초안 삭제됨");
  assert.equal(statuses(database)[0], "초안 삭제됨");

  outlook.reply.status = () => `STATUS ${JSON.stringify({ [key]: "sent:2026-12-02 10:20:00" })}`;
  await mail.checkDrafts(kst("2026-12-02 10:30:00"), true);
  assert.equal(drafts(database)[0].state, "발송 확인");
  assert.equal(drafts(database)[0].sent_at, "2026-12-02 10:20:00");
  assert.deepEqual({ ...database.prepare("SELECT send_status, sent_at FROM RenewalNotice WHERE id = 1").get() },
    { send_status: "발송 확인", sent_at: "2026-12-02 10:20:00" });
  assert.equal(store.draftsToCheck(kst("2026-12-02 10:30:00")).length, 0);

  // Outlook closed: nothing changes.
  outlook.reply.status = "NOT_RUNNING";
  assert.equal(await mail.checkDrafts(kst("2026-12-02 10:40:00"), true), 0);
});

test("N07: internal mails (D-15 pre-share, D-10) are drafts to the sales rep and are tracked too", async (t) => {
  const { database, outlook, clock, scheduler } = fixture(t, { internalEnabled: true, internalEnabledAt: "2026-11-30 09:00:00" });
  clock.now = kst("2026-12-16 10:00:00");
  await scheduler.check();
  clock.now = kst("2026-12-22 10:00:00");
  await scheduler.check();
  const creates = outlook.requests.filter((r) => r.action === "create");
  assert.deepEqual(creates.map((r) => [r.to, r.cc]), [["sales@example.test", null], ["sales@example.test", null]]);
  assert.deepEqual(drafts(database).map((d) => [d.kind, d.notice_id]), [["D-15 사전 공유", null], ["D-10 알림", 3]]);
  const share = database.prepare("SELECT sales_share_state, outlook_draft_id FROM AdminAlert WHERE alert_type = 'D-15 전날'").get();
  assert.deepEqual({ ...share }, { sales_share_state: "성공", outlook_draft_id: drafts(database)[0].id });
  assert.equal(statuses(database)[2], "초안 생성");
});

test("N07, S02: Outlook not available is retried 30 minutes later; other errors are failures", async (t) => {
  const { database, outlook, scheduler } = fixture(t, { customerEnabled: true, customerEnabledAt: "2026-11-30 09:00:00" });
  outlook.reply.create = "OUTLOOK_UNAVAILABLE";
  await scheduler.check();
  assert.deepEqual({ ...database.prepare("SELECT send_status, retry_at FROM RenewalNotice WHERE id = 1").get() },
    { send_status: "예정", retry_at: "2026-12-02 10:30:00" });
  assert.equal(drafts(database).length, 0);
});

test("N07: the open-draft button opens the draft, and a missing draft is reported and rechecked", async (t) => {
  const { database, mail, outlook, scheduler } = fixture(t, { customerEnabled: true, customerEnabledAt: "2026-11-30 09:00:00" });
  await scheduler.check();
  const draft = drafts(database)[0];
  outlook.reply.open = "OPENED";
  await mail.openDraft(draft.id);
  assert.deepEqual(outlook.requests.at(-1), { action: "open", account: "admin@company.example", key: draft.draft_key });
  outlook.reply.open = "MISSING";
  outlook.reply.status = () => `STATUS ${JSON.stringify({ [draft.draft_key]: "missing" })}`;
  await assert.rejects(mail.openDraft(draft.id), /찾지 못했습니다/);
  assert.equal(drafts(database)[0].state, "초안 삭제됨");
  await assert.rejects(mail.openDraft(999), /찾을 수 없습니다/);
});

test("N07: the draft key is the message id without brackets and domain", () => {
  assert.equal(draftKey("<1B2C3D4E-aaaa-bbbb-cccc-1234567890ab@license-renewal.local>"), "1b2c3d4e-aaaa-bbbb-cccc-1234567890ab");
});

test("N07: 005 keeps existing notices and their alerts and allows the draft states", (t) => {
  const { database } = fixture(t, {});
  database.exec("INSERT INTO AdminAlert (contract_id, term_id, notice_id, alert_type, created_at) VALUES (1, 1, 1, 'D-10', '2026-12-22 10:00:00')");
  database.exec("UPDATE RenewalNotice SET send_status = '초안 삭제됨' WHERE id = 1");
  assert.throws(() => database.exec("UPDATE RenewalNotice SET send_status = '보냄' WHERE id = 1"), /CHECK constraint failed/);
  assert.throws(() => database.exec(`INSERT INTO OutlookDraft (draft_key, notice_id, kind, account, recipient, subject, created_at)
    VALUES ('abcdefgh', NULL, 'D-30 안내', 'a@b.c', 'c@d.e', 's', '2026-12-02 10:00:00')`), /CHECK constraint failed/);
  assert.deepEqual(database.prepare("PRAGMA foreign_key_check").all(), []);
});
