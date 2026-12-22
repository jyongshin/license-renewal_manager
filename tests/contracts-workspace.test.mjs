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
import { readSheet } from "../src/main/workbook.ts";
import { NoticeStore } from "../src/main/scheduler/notice-store.ts";
import { seedPresentation } from "../src/main/seed.ts";

const migrations = fileURLToPath(new URL("../src/main/db/migrations", import.meta.url));
const example = {
  vendor: "Vendor", product: "Product", customer: "Customer", account: "admin-id",
  to: "contact@example.test", salesName: "Sales", cc: "sales@example.test", start: "2026-01-01", years: 1, quantity: 5,
};

function setup(t) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  migrateDatabase(db, migrations);
  return new ContractStore(db, new NoticeStore(db));
}

test("registration, local holiday adjustment, response and renewal share one persistent history", (t) => {
  const store = setup(t);
  const id = store.register(example);
  assert.throws(() => store.register(example), /이미 있습니다/);
  store.changeHoliday("2026-12-02", "휴일", "회사 휴일");
  const dates = Object.fromEntries(store.detail(id).mail.map((row) => [row.notice_type, row.scheduled_date]));
  assert.equal(dates["D-30 안내"], "2026-12-01");
  store.addLicense(id, "2026-07-01", 4);
  assert.equal(store.get(id).quantity, 9);
  store.recordResponse(id, "갱신", "유선", "협의 완료", {}, "");
  const d15 = store.detail(id).mail.find((row) => row.notice_type === "D-15 리마인드");
  assert.equal(d15.send_status, "취소");
  assert.throws(() => store.renew(id, "2027-01-01", "", 9, false, true), /먼저 확인/);
  store.renew(id, "2027-01-01", "", 9, true, true);
  const result = store.detail(id);
  assert.equal(result.termNo, 2);
  assert.equal(result.end, "2028-01-01");
  assert.equal(result.terms[1].status, "갱신 완료");
  assert.equal(result.response, "미확인");
});

test("termination, revival and sample data preserve the business workflow", (t) => {
  const store = setup(t);
  seedPresentation(store);
  const closed = store.list().find((item) => item.status === "종료");
  assert.ok(closed);
  assert.equal(store.detail(closed.id).responses[0].response, "미갱신");
  store.revive(closed.id, "재검토", false);
  assert.equal(store.get(closed.id).status, "진행 중");
  assert.equal(store.get(closed.id).response, "갱신");
  assert.equal(store.detail(closed.id).responses.length, 2);
});

test("N03: any column names are read as text and dates become YYYY-MM-DD", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "renewal-worksheet-"));
  t.after(() => rm(directory, { force: true, recursive: true }));
  const path = join(directory, "sample.xlsx");
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet("목록");
  sheet.addRow(["벤더", "고객사명", "제품명", "수량", "만료일", "만료일"]);
  sheet.addRow(["Vendor", "가상 고객", "Product", 5, new Date("2027-01-10T00:00:00Z"), "2027.1.10"]);
  sheet.addRow([]);
  await book.xlsx.writeFile(path);
  const parsed = await readSheet(path);
  assert.deepEqual(parsed.headers, ["벤더", "고객사명", "제품명", "수량", "만료일", "만료일 (2)"]);
  assert.equal(parsed.rows.length, 1);
  assert.deepEqual(parsed.rows[0].cells, ["Vendor", "가상 고객", "Product", "5", "2027-01-10", "2027.1.10"]);
});
