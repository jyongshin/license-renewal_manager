import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { ContractStore } from "../src/main/contracts.ts";
import { migrateDatabase } from "../src/main/db/migrate.ts";
import { parseDate, parseRow, suggestMapping } from "../src/main/import-match.ts";
import { NoticeStore } from "../src/main/scheduler/notice-store.ts";

// Fictional data only. Column names follow the marketplace file layout the user described.
const migrations = fileURLToPath(new URL("../src/main/db/migrations", import.meta.url));
const headers = ["벤더", "고객사명", "파트너사명", "제품명", "수량", "이전 구매가격", "트라이얼 여부", "만료일", "갱신여부"];
const mapping = {
  vendor: "벤더", customer: "고객사명", partner: "파트너사명", product: "제품명", quantity: "수량",
  price: "이전 구매가격", end: "만료일", response: "갱신여부",
};
const line = (o = {}) => {
  const v = { vendor: "가상벤더", customer: "가상고객", partner: "", product: "가상제품", quantity: "5", price: "0",
    trial: "N", end: "2027-03-31", response: "갱신 도래", ...o };
  return [v.vendor, v.customer, v.partner, v.product, v.quantity, v.price, v.trial, v.end, v.response];
};
const sheet = (...rows) => ({ fileName: "가상.xlsx", headers, rows: rows.map((cells, i) => ({ rowNo: i + 2, cells })) });

function setup(t) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  migrateDatabase(db, migrations);
  return { db, store: new ContractStore(db, new NoticeStore(db)) };
}
const count = (db, table) => db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;

test("N03: row values follow the mapping; 0 price is 'not entered'; 갱신여부 maps to responses", () => {
  const ok = parseRow(line({ price: "1,200,000", response: "갱신완료", partner: "가상파트너" }), headers, mapping);
  assert.deepEqual(ok.errors, []);
  assert.equal(ok.data.price, 1_200_000);
  assert.equal(ok.data.response, "갱신");
  assert.equal(ok.data.partner, "가상파트너");
  assert.equal(parseRow(line(), headers, mapping).data.price, null);
  assert.equal(parseRow(line(), headers, mapping).data.response, "미확인");
  assert.equal(parseRow(line({ response: "미갱신" }), headers, mapping).data.response, "미갱신");
  assert.equal(parseRow(line({ partner: "자사" }), headers, mapping).data.partner, null);
  const bad = parseRow(line({ end: "언젠가", quantity: "0", response: "보류", customer: "" }), headers, mapping);
  assert.equal(bad.data, null);
  assert.equal(bad.errors.length, 4);
  assert.equal(parseDate("2027.3.31"), "2027-03-31");
  assert.equal(parseDate("2027/03/31 00:00:00"), "2027-03-31");
  assert.equal(parseDate("46477"), "2027-03-31");
  assert.equal(parseDate("2027-02-30"), null);
});

test("N03: the saved mapping is reused and column names are only guessed, never required", () => {
  assert.equal(suggestMapping(headers).price, "이전 구매가격");
  assert.equal(suggestMapping(headers).customer, "고객사명");
  assert.equal(suggestMapping(headers).trial, undefined);
  assert.equal(suggestMapping(["고객", "회사"], { customer: "회사" }).customer, "회사");
  assert.equal(suggestMapping(["고객"], { customer: "회사" }).customer, undefined);
});

test("N03: importing the same file twice does not create duplicate contracts", (t) => {
  const { db, store } = setup(t);
  const file = sheet(line(), line({ customer: "다른고객", price: "300000" }));
  const first = store.importPreview(file, mapping);
  assert.deepEqual(first.rows.map((r) => r.status), ["신규", "신규"]);
  assert.equal(store.importApply(file, mapping).created, 2);
  assert.equal(count(db, "Contract"), 2);
  assert.equal(store.list()[0].source, "마켓플레이스");
  assert.equal(store.list().find((c) => c.customer === "다른고객").price, 300000);
  assert.equal(store.list().find((c) => c.customer === "가상고객").price, null);
  assert.equal(store.list()[0].salesRepId, null);

  const again = store.importPreview(file, mapping);
  assert.deepEqual(again.rows.map((r) => r.status), ["변경 없음", "변경 없음"]);
  assert.equal(store.importApply(file, mapping).applied, 0);
  assert.equal(count(db, "Contract"), 2);
  assert.equal(count(db, "ImportBatch"), 1);
  assert.deepEqual(JSON.parse(db.prepare("SELECT value FROM AppSetting WHERE key='import.mapping'").get().value), mapping);
});

test("N03: contracts missing from the file are listed, not deleted or closed", (t) => {
  const { db, store } = setup(t);
  store.importApply(sheet(line(), line({ customer: "다른고객" })), mapping);
  const preview = store.importPreview(sheet(line()), mapping);
  assert.deepEqual(preview.missing.map((m) => m.customer), ["다른고객"]);
  store.importApply(sheet(line()), mapping);
  assert.equal(count(db, "Contract"), 2);
  assert.ok(store.list().every((c) => c.status === "진행 중"));
});

test("N03: different values are not overwritten unless the administrator picks them", (t) => {
  const { store } = setup(t);
  store.importApply(sheet(line()), mapping);
  const id = store.list()[0].id;
  const changed = sheet(line({ quantity: "8", price: "500000", response: "갱신완료" }));
  const preview = store.importPreview(changed, mapping);
  assert.equal(preview.rows[0].status, "변경");
  assert.deepEqual(preview.rows[0].diffs.map((d) => d.field), ["quantity", "price", "response"]);
  assert.equal(store.importApply(changed, mapping).applied, 0);
  assert.equal(store.get(id).quantity, 5);

  store.importApply(changed, mapping, { 2: { fields: ["quantity", "response"] } });
  const after = store.get(id);
  assert.equal(after.quantity, 8);
  assert.equal(after.price, null);
  assert.equal(after.response, "갱신");
  // P01: 갱신 기록 뒤 남은 D-15, D-10 일정은 취소된다.
  assert.ok(store.detail(id).mail.filter((n) => n.notice_type !== "D-30 안내").every((n) => n.send_status === "취소"));
});

test("N03: a directly registered contract is linked only after confirmation and keeps its response and memo", (t) => {
  const { db, store } = setup(t);
  const id = store.register({ vendor: "가상벤더", product: "가상제품", customer: "가상고객", start: "2026-03-31", years: 1, quantity: 5 });
  store.recordProgress(id, { response: "미갱신", reasonCode: "예산", memo: "내년 예산 확인 중" });
  const file = sheet(line({ quantity: "6" }));
  const preview = store.importPreview(file, mapping);
  assert.equal(preview.rows[0].status, "중복 의심");
  assert.ok(preview.rows[0].candidates[0].fullMatch);
  assert.throws(() => store.importApply(file, mapping), /처리 방법을 선택/);
  assert.equal(store.get(id).source, "직접 등록");

  const linked = store.importPreview(file, mapping, { 2: { action: "link", contractId: id } });
  // 갱신 도래 (= 미확인) differs from the recorded 미갱신, but nothing changes unless it is picked.
  assert.deepEqual(linked.rows[0].diffs.map((d) => d.field), ["quantity", "response"]);
  assert.equal(store.importApply(file, mapping, { 2: { action: "link", contractId: id } }).linked, 1);
  const after = store.get(id);
  assert.equal(after.source, "마켓플레이스");
  assert.equal(after.response, "미갱신");
  assert.equal(after.reasonCode, "예산");
  assert.equal(after.memo, "내년 예산 확인 중");
  assert.equal(after.quantity, 5);
  assert.equal(count(db, "Contract"), 1);
  assert.equal(store.importPreview(file, mapping).rows[0].status, "변경");
});

test("N03: a partial match is only 중복 의심; it can become the next term or a separate contract", (t) => {
  const { db, store } = setup(t);
  store.importApply(sheet(line({ end: "2026-03-31" })), mapping);
  const id = store.list()[0].id;
  const next = sheet(line({ end: "2027-03-31", price: "700000" }));
  const preview = store.importPreview(next, mapping);
  assert.equal(preview.rows[0].status, "중복 의심");
  assert.equal(preview.rows[0].candidates[0].canNext, true);
  assert.equal(store.importApply(next, mapping, { 2: { action: "next", contractId: id } }).next, 1);
  const after = store.detail(id);
  assert.equal(after.termNo, 2);
  assert.equal(after.start, "2026-03-31");
  assert.equal(after.end, "2027-03-31");
  assert.equal(after.price, 700000);
  assert.equal(after.terms[1].status, "갱신 완료");
  assert.equal(count(db, "Contract"), 1);
  // The old term in the file again changes nothing in history.
  assert.equal(store.importPreview(sheet(line({ end: "2026-03-31" })), mapping).rows[0].status, "변경 없음");

  const other = sheet(line({ customer: "가상고객 본사" }));
  assert.equal(store.importPreview(other, mapping).rows[0].status, "중복 의심");
  store.importApply(other, mapping, { 2: { action: "new" } });
  assert.equal(count(db, "Contract"), 2);
});

test("N03: error rows are not saved, and one failing row rolls back the whole import", (t) => {
  const { db, store } = setup(t);
  const file = sheet(line(), line({ end: "언젠가" }), line());
  const preview = store.importPreview(file, mapping);
  assert.deepEqual(preview.rows.map((r) => r.status), ["신규", "오류", "중복 의심"]);
  assert.throws(() => store.importApply(file, mapping, { 4: { action: "link", contractId: 999 } }), /다시 선택/);
  assert.equal(count(db, "Contract"), 0);
  assert.equal(count(db, "ImportBatch"), 0);
  assert.equal(store.importApply(file, mapping, { 4: { action: "skip" } }).created, 1);
  assert.equal(count(db, "Contract"), 1);
});

test("N03: same marketplace contract number means the same contract; start + 1 year mismatch needs confirmation", (t) => {
  const { db, store } = setup(t);
  const numbered = { ...mapping, marketplaceNo: "계약번호", start: "시작일" };
  const cols = [...headers, "계약번호", "시작일"];
  const file = (o, no, start) => ({ fileName: "가상.xlsx", headers: cols, rows: [{ rowNo: 2, cells: [...line(o), no, start] }] });
  const odd = file({}, "MP-1", "2026-03-01");
  assert.equal(store.importPreview(odd, numbered).rows[0].needsConfirm, true);
  assert.throws(() => store.importApply(odd, numbered), /종료일을 확인/);
  store.importApply(odd, numbered, { 2: { action: "new" } });
  assert.equal(store.list()[0].marketplaceNo, "MP-1");
  const renamed = file({ customer: "이름 바뀐 고객" }, "MP-1", "");
  const preview = store.importPreview(renamed, numbered);
  assert.equal(preview.rows[0].status, "변경");
  assert.deepEqual(preview.rows[0].diffs.map((d) => d.field), ["customer"]);
  store.importApply(renamed, numbered, { 2: { fields: ["customer"] } });
  assert.equal(store.list()[0].customer, "이름 바뀐 고객");
  assert.equal(count(db, "Contract"), 1);
});
