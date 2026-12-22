import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { ContractStore } from "../src/main/contracts.ts";
import { migrateDatabase } from "../src/main/db/migrate.ts";
import { NoticeStore } from "../src/main/scheduler/notice-store.ts";
import { buildTodayTasks, currentStage } from "../src/main/today.ts";

const migrations = fileURLToPath(new URL("../src/main/db/migrations", import.meta.url));
const none = new Set();
const example = {
  vendor: "Vendor", product: "Product", customer: "Customer", account: "admin-id",
  to: "contact@example.test", salesName: "Sales", cc: "sales@example.test", start: "2026-01-01", years: 1, quantity: 5,
};

function row(id, values) {
  return {
    id, termId: id, end: "2027-03-01", start: "2026-03-01", response: "미확인", nextContact: null,
    salesRepId: 1, account: "admin", to: "a@example.test", ...values,
  };
}

function setup(t) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  migrateDatabase(db, migrations);
  return { db, store: new ContractStore(db, new NoticeStore(db)) };
}

test("N02: the current stage follows the D-30/D-15/D-10 business-day schedule", () => {
  // 2026-01-01 start, 1 year: D-30 2026-12-02, D-15 2026-12-17, D-10 2026-12-22.
  assert.equal(currentStage("2027-01-01", "2026-12-01", none), null);
  assert.equal(currentStage("2027-01-01", "2026-12-02", none), "D-30");
  assert.equal(currentStage("2027-01-01", "2026-12-17", none), "D-15");
  assert.equal(currentStage("2027-01-01", "2026-12-22", none), "D-10");
  assert.equal(currentStage("2027-01-01", "2027-01-01", none), "D-10");
  assert.equal(currentStage("2027-01-01", "2027-01-02", none), null);
  // 2027-01-11 - 30 = 2026-12-12 (Sat) moves to Friday, and further back past a registered holiday.
  assert.equal(currentStage("2027-01-11", "2026-12-11", none), "D-30");
  assert.equal(currentStage("2027-01-11", "2026-12-10", new Set(["2026-12-11"])), "D-30");
  assert.equal(currentStage("2027-01-11", "2026-12-10", none), null);
});

test("N02: each term appears once, under its earliest group, with every reason", () => {
  const today = "2026-12-22";
  const tasks = buildTodayTasks([
    row(1, { end: "2027-01-15" }),                                              // ③ D-30
    row(2, { end: "2027-01-01", nextContact: today, salesRepId: null }),        // ② + ③ D-10 + ④
    row(3, { end: "2026-12-20", nextContact: "2026-12-01" }),                   // ① + ②
    row(4, { end: "2027-01-01", response: "갱신" }),                             // nothing
    row(5, { end: "2027-01-01", response: "갱신", start: null, to: null }),       // ④ only
    row(6, { end: "2027-03-01" }),                                              // not yet in a stage
    row(7, { end: "2027-03-01", nextContact: "2026-12-23" }),                   // contact date in the future
    row(8, { end: "2026-12-10", response: "미갱신" }),                           // ended but answered
    row(9, { end: "2027-01-10", nextContact: "2026-12-21", response: "미갱신" }), // ② only
  ], today, none);
  assert.deepEqual(tasks.map((task) => [task.row.id, task.group, task.reasons]), [
    [3, 1, ["종료일 지남 (2026-12-20) · 응답 미확인", "연락할 날 지남 (2026-12-01)"]],
    [2, 2, ["오늘 연락할 날", "D-10 단계 · 응답 미확인", "정보 누락: 담당 영업자"]],
    [9, 2, ["연락할 날 지남 (2026-12-21)"]],
    [1, 3, ["D-30 단계 · 응답 미확인"]],
    [5, 4, ["정보 누락: 시작일, 수신 이메일"]],
  ]);
});

test("N01: a 미갱신 answer needs a listed reason, and 기타 needs a description", (t) => {
  const { store } = setup(t);
  const id = store.register(example);
  assert.throws(() => store.recordProgress(id, { response: "미갱신" }), /미갱신 사유를 선택/);
  assert.throws(() => store.recordProgress(id, { response: "미갱신", reasonCode: "할인" }), /미갱신 사유를 선택/);
  assert.throws(() => store.recordProgress(id, { response: "미갱신", reasonCode: "기타", reasonText: "  " }), /설명을 입력/);
  assert.throws(() => store.recordProgress(id, { response: "모름" }), /응답을 선택/);
  store.recordProgress(id, { response: "미갱신", reasonCode: "기타", reasonText: "고객사 합병" });
  const saved = store.get(id);
  assert.equal(saved.reasonCode, "기타");
  assert.equal(saved.reasonText, "고객사 합병");
  // A reason is dropped when the answer is no longer 미갱신.
  store.recordProgress(id, { response: "갱신", reasonCode: "가격" });
  assert.equal(store.get(id).reasonCode, null);
});

test("N01: changes are kept as history; saving the same values adds nothing", (t) => {
  const { store } = setup(t);
  const id = store.register(example);
  const first = new Date("2026-12-10T01:00:00Z");
  const later = new Date("2026-12-11T01:00:00Z");
  store.recordProgress(id, { response: "미확인", memo: "1차 통화" }, first);
  store.recordProgress(id, { response: "미확인", memo: "1차 통화", nextContact: "2026-12-15" }, later);
  assert.equal(store.detail(id).responses.length, 1, "next contact date alone is not response history");
  assert.equal(store.get(id).nextContact, "2026-12-15");
  store.recordProgress(id, { response: "미갱신", reasonCode: "가격", memo: "1차 통화", nextContact: "2026-12-15" }, later);
  store.recordProgress(id, { response: "미갱신", reasonCode: "가격", memo: "가격 재협의 요청", nextContact: "" }, later);
  const history = store.detail(id).responses;
  assert.deepEqual(history.map((r) => [r.response, r.not_renew_reason_code, r.memo]), [
    ["미갱신", "가격", "가격 재협의 요청"],
    ["미갱신", "가격", "1차 통화"],
    ["미확인", null, "1차 통화"],
  ]);
  assert.equal(history[2].recorded_at, "2026-12-10 10:00:00");
  assert.equal(store.get(id).nextContact, null);
});

test("N01: a final answer cancels the remaining D-15 and D-10 schedules", (t) => {
  const { store } = setup(t);
  const id = store.register(example);
  store.recordProgress(id, { response: "미갱신", reasonCode: "예산" });
  const statuses = Object.fromEntries(store.detail(id).mail.map((n) => [n.notice_type, n.send_status]));
  assert.deepEqual(statuses, { "D-30 안내": "예정", "D-15 리마인드": "취소", "D-10 알림": "취소" });
});

test("N01: the sales rep is chosen per term and carried into the next term", (t) => {
  const { db, store } = setup(t);
  const id = store.register(example);
  store.saveCatalog("Vendor", "Product", "Second", "second@example.test");
  const second = store.salesReps().find((rep) => rep.name === "Second").id;
  assert.throws(() => store.recordProgress(id, { response: "갱신", salesRepId: 999 }), /담당 영업자를 확인/);
  store.recordProgress(id, { response: "갱신", salesRepId: second });
  assert.equal(store.get(id).salesName, "Second");
  store.renew(id, "2027-01-01", "", 5, true, true);
  const terms = db.prepare("SELECT term_no, sales_rep_id FROM ContractTerm WHERE contract_id = ? ORDER BY term_no").all(id);
  assert.deepEqual(terms.map((term) => [term.term_no, term.sales_rep_id]), [[1, second], [2, second]]);
});

test("N02 ④: a contract can be saved without account, start, e-mail or sales rep and is listed as missing", (t) => {
  const { store } = setup(t);
  const id = store.register({ vendor: "Vendor", product: "Product", customer: "New Customer", years: 1, quantity: 3,
    end: "2027-06-30" });
  const saved = store.get(id);
  assert.deepEqual([saved.account, saved.start, saved.to, saved.salesName], [null, null, null, null]);
  assert.throws(() => store.register({ ...example, start: "", end: "" }), /시작일이나 종료일/);
  const [task] = store.todayTasks("2026-12-22");
  assert.equal(task.row.id, id);
  assert.equal(task.group, 4);
  assert.deepEqual(task.reasons, ["정보 누락: 담당 영업자, 대표 계정, 시작일, 수신 이메일"]);
  // Filling the information through the edit form removes it from the list.
  store.edit(id, { ...example, customer: "New Customer", start: "2026-06-30", end: "2027-06-30", quantity: 3 });
  assert.deepEqual(store.todayTasks("2026-12-22"), []);
});
