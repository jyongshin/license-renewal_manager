import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import ExcelJS from "exceljs";
import { ContractStore } from "../src/main/contracts.ts";
import { migrateDatabase } from "../src/main/db/migrate.ts";
import { summarizeMonth } from "../src/main/report.ts";
import { NoticeStore } from "../src/main/scheduler/notice-store.ts";
import { writeExport } from "../src/main/workbook.ts";

// Fictional data only.
const migrations = fileURLToPath(new URL("../src/main/db/migrations", import.meta.url));
function setup(t) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  migrateDatabase(db, migrations);
  return { db, store: new ContractStore(db, new NoticeStore(db)) };
}
const contract = (store, customer, start, product = "가상제품") =>
  store.register({ vendor: "가상벤더", product, customer, start, years: 1, quantity: 3 });

test("N05: rate = 갱신 / terms ending in the month; 미확인 and reasons are counted", () => {
  const row = (response, end, reasonCode = null, reasonText = null) => ({
    contractId: 1, termId: Math.random(), termNo: 1, customer: "가", vendor: "나", product: "다", end, termStatus: "진행 중",
    salesName: null, response, reasonCode, reasonText, memo: null,
  });
  const report = summarizeMonth("2027-01", [
    row("갱신", "2027-01-01"), row("갱신", "2027-01-31"), row("미갱신", "2027-01-10", "가격"),
    row("미갱신", "2027-01-11", "기타", "조직 개편"), row("미갱신", "2027-01-12"), row("미확인", "2027-01-20"),
    row("갱신", "2027-02-01"), row("갱신", "2026-12-31"),
  ]);
  assert.equal(report.total, 6);
  assert.equal(report.renewed, 2);
  assert.equal(report.notRenewed, 3);
  assert.equal(report.unknown, 1);
  assert.equal(report.rate, 2 / 6);
  assert.deepEqual(report.reasons.map((r) => [r.code, r.count]),
    [["가격", 1], ["타사 전환", 0], ["사용 종료", 0], ["예산", 0], ["기타", 1], ["사유 미입력", 1]]);
  assert.deepEqual(report.otherReasons, ["조직 개편"]);
  const empty = summarizeMonth("2027-05", []);
  assert.equal(empty.rate, null);
  assert.equal(empty.reasons.some((r) => r.code === "사유 미입력"), false);
  assert.throws(() => summarizeMonth("2027-13", []), /달을 선택/);
});

test("N05: the monthly report uses each term's latest response and includes closed or renewed terms", (t) => {
  const { store } = setup(t);
  const a = contract(store, "가상고객A", "2026-01-15");
  const b = contract(store, "가상고객B", "2026-01-20");
  const c = contract(store, "가상고객C", "2026-01-25");
  contract(store, "가상고객D", "2026-02-01");
  store.recordProgress(a, { response: "미갱신", reasonCode: "가격" });
  store.recordProgress(a, { response: "갱신" });
  store.renew(a, "2027-01-15", "", 3, true, true);
  store.recordProgress(b, { response: "미갱신", reasonCode: "타사 전환", memo: "가상 메모" });
  store.close(b, "타사 전환", true);
  const report = store.monthlyReport("2027-01");
  assert.equal(report.total, 3);
  assert.equal(report.renewed, 1);
  assert.equal(report.notRenewed, 1);
  assert.equal(report.unknown, 1);
  assert.deepEqual(report.rows.map((r) => r.customer), ["가상고객A", "가상고객B", "가상고객C"]);
  assert.equal(report.rows[1].memo, "가상 메모");
  assert.equal(report.reasons.find((r) => r.code === "타사 전환").count, 1);
  assert.equal(store.monthlyReport("2028-01").total, 1);
  assert.equal(c > 0, true);
});

test("N05: the export holds contracts, terms, licenses and every response row", async (t) => {
  const { store } = setup(t);
  const id = contract(store, "가상고객A", "2026-01-15");
  store.addLicense(id, "2026-06-01", 2);
  store.recordProgress(id, { response: "미갱신", reasonCode: "기타", reasonText: "가상 사유", memo: "첫 메모" });
  store.recordProgress(id, { response: "갱신", memo: "두번째 메모" });
  const data = store.exportData();
  assert.equal(data.contracts.length, 1);
  assert.equal(data.terms[0].response, "갱신");
  assert.equal(data.terms[0].quantity, 5);
  assert.equal(data.licenses.length, 2);
  assert.deepEqual(data.responses.map((r) => r.memo), ["첫 메모", "두번째 메모"]);

  const directory = await mkdtemp(join(tmpdir(), "renewal-export-"));
  t.after(() => rm(directory, { force: true, recursive: true }));
  const path = join(directory, "export.xlsx");
  await writeExport(path, data);
  const book = new ExcelJS.Workbook();
  await book.xlsx.readFile(path);
  assert.deepEqual(book.worksheets.map((s) => s.name), ["계약", "회차", "라이선스", "응답 이력"]);
  const history = book.getWorksheet("응답 이력");
  assert.equal(history.rowCount, 3);
  assert.equal(history.getRow(1).getCell(6).text, "미갱신 사유");
  assert.equal(history.getRow(2).getCell(6).text, "기타");
  assert.equal(history.getRow(2).getCell(7).text, "가상 사유");
  assert.equal(book.getWorksheet("회차").getRow(2).getCell(14).text, "갱신");
});
