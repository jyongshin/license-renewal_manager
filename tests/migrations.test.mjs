import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { migrateDatabase, needsMigrationBackup } from "../src/main/db/migrate.ts";

const migrations = fileURLToPath(new URL("../src/main/db/migrations", import.meta.url));

function createDatabase(t) {
  const database = new DatabaseSync(":memory:", { enableForeignKeyConstraints: false });
  t.after(() => database.close());
  return database;
}

test("creates the schema in a file and preserves data when applied again", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "renewal-db-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const filename = join(directory, "renewal.sqlite");
  const original = new DatabaseSync(filename);
  try {
    migrateDatabase(original, migrations);
    original.exec("INSERT INTO Vendor (name) VALUES ('Example')");
  } finally {
    original.close();
  }
  const reopened = new DatabaseSync(filename);
  try {
    migrateDatabase(reopened, migrations);
    assert.equal(reopened.prepare("PRAGMA user_version").get().user_version, 5);
    assert.equal(reopened.prepare("PRAGMA foreign_keys").get().foreign_keys, 1);
    assert.equal(reopened.prepare("SELECT name FROM Vendor").get().name, "Example");
    assert.deepEqual(reopened.prepare("PRAGMA foreign_key_check").all(), []);
  } finally {
    reopened.close();
  }
});

test("rolls back a partial migration and refuses a newer database version", (t) => {
  const database = createDatabase(t);
  const directory = mkdtempSync(join(tmpdir(), "renewal-migration-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  writeFileSync(join(directory, "001_initial.sql"), "CREATE TABLE Partial (id INTEGER); INVALID;");
  assert.throws(() => migrateDatabase(database, directory), /syntax error/);
  assert.equal(database.prepare("PRAGMA user_version").get().user_version, 0);
  assert.equal(database.prepare("SELECT name FROM sqlite_schema WHERE name = 'Partial'").get(), undefined);
  migrateDatabase(database, migrations);
  database.exec("PRAGMA user_version = 6");
  assert.throws(() => migrateDatabase(database, migrations), /Unsupported SQLite schema version: 6/);
});

test("N06: updating an existing database turns a previously enabled automatic send off", (t) => {
  const database = createDatabase(t);
  const directory = mkdtempSync(join(tmpdir(), "renewal-v2-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  for (const file of ["001_initial.sql", "002_mail_delivery.sql"]) {
    writeFileSync(join(directory, file), readFileSync(join(migrations, file)));
  }
  writeFileSync(join(directory, "003_mail_switches.sql"), "SELECT 1;");
  writeFileSync(join(directory, "004_renewal_tracking.sql"), "SELECT 1;");
  writeFileSync(join(directory, "005_outlook_drafts.sql"), "SELECT 1;");
  migrateDatabase(database, directory);
  database.exec("PRAGMA user_version = 2");
  database.exec(`INSERT INTO AppSetting (key, value) VALUES ('mail.configuration', '{"mode":"smtp","enabled":true,"host":"smtp.example"}')`);
  assert.equal(needsMigrationBackup(database), true);
  migrateDatabase(database, migrations);
  assert.equal(needsMigrationBackup(database), false);
  const value = JSON.parse(database.prepare("SELECT value FROM AppSetting WHERE key = 'mail.configuration'").get().value);
  assert.deepEqual(value, {
    mode: "smtp", host: "smtp.example",
    customerEnabled: false, internalEnabled: false, customerEnabledAt: null, internalEnabledAt: null,
  });
});

test("enforces contact, holiday and active-term constraints while retaining independent periods", (t) => {
  const database = createDatabase(t);
  migrateDatabase(database, migrations);
  database.exec(`
    INSERT INTO Vendor VALUES (1, 'Vendor');
    INSERT INTO Solution VALUES (1, 1, 'Product');
    INSERT INTO Party VALUES (1, 'Customer', '고객사'), (2, 'Partner', '파트너사');
    INSERT INTO Contact VALUES (1, 1, 'Contact A', 'a@example.test', 1, 1),
                               (2, 2, 'Contact B', 'b@example.test', 1, 1);
    INSERT INTO SalesRep VALUES (1, 'Sales', 'sales@example.test', 1);
    INSERT INTO Holiday (holiday_date, name, holiday_type) VALUES ('2026-12-25', '휴일', '공휴일');
  `);
  const insertContract = database.prepare(`
    INSERT INTO Contract (
      id, solution_id, representative_account, recipient_party_id, to_contact_id,
      end_customer_id, route_type, source
    ) VALUES (?, 1, ?, ?, ?, 1, '직접 계약', '직접 등록')
  `);
  assert.throws(() => insertContract.run(1, "admin", 2, 2), /CHECK constraint failed/);
  assert.throws(() => insertContract.run(1, "admin", 1, 2), /FOREIGN KEY constraint failed/);
  insertContract.run(1, "admin", 1, 1);
  insertContract.run(2, "second-admin", 1, 1);
  insertContract.run(3, "admin", 1, 1);
  const insertTerm = database.prepare(`
    INSERT INTO ContractTerm (id, contract_id, term_no, start_at, end_at)
    VALUES (?, ?, ?, '2026-01-01', ?)
  `);
  insertTerm.run(1, 1, 1, "2027-01-01");
  insertTerm.run(2, 2, 1, "2027-01-01");
  insertTerm.run(3, 3, 1, "2027-07-01");
  assert.throws(() => insertTerm.run(4, 1, 2, "2027-07-01"), /UNIQUE constraint failed/);
  assert.throws(() => insertTerm.run(4, 1, 2, "2027-02-29"), /CHECK constraint failed/);
  database.exec("INSERT INTO License (term_id, is_additional, added_at, quantity) VALUES (1, 1, '2026-07-01', 4)");
  assert.throws(() => database.exec("UPDATE License SET quantity = 0"), /CHECK constraint failed/);
  assert.throws(
    () => database.exec("INSERT INTO Holiday (holiday_date, name, holiday_type) VALUES ('2026-12-25', '중복', '회사 휴일')"),
    /UNIQUE constraint failed/,
  );
  database.exec(`
    INSERT INTO RenewalNotice (id, term_id, notice_type, scheduled_date)
    VALUES (1, 1, 'D-30 안내', '2026-12-02');
    INSERT INTO AdminAlert (alert_type, created_at) VALUES ('휴일 미등록', '2026-12-02 10:00:00');
  `);
  const insertNotice = database.prepare(`
    INSERT INTO RenewalNotice (term_id, notice_type, scheduled_date, retry_of_id)
    VALUES (?, 'D-30 안내', '2026-12-02', ?)
  `);
  assert.throws(() => insertNotice.run(1, null), /UNIQUE constraint failed/);
  assert.throws(() => insertNotice.run(2, 1), /FOREIGN KEY constraint failed/);
  insertNotice.run(1, 1);
  const insertAttempt = database.prepare(`
    INSERT INTO MailAttempt (notice_id, attempt_no, started_at, finished_at, result)
    VALUES (1, ?, '2026-12-02 10:00:00', '2026-12-02 10:00:01', '연결 실패')
  `);
  for (const attempt of [1, 2, 3]) insertAttempt.run(attempt);
  assert.throws(() => insertAttempt.run(3), /UNIQUE constraint failed/);
  assert.throws(() => insertAttempt.run(4), /CHECK constraint failed/);
  assert.throws(
    () => database.exec(`
      INSERT INTO AdminAlert (contract_id, term_id, notice_id, alert_type, created_at)
      VALUES (2, 2, 1, '발송 실패', '2026-12-02 10:00:00')
    `),
    /FOREIGN KEY constraint failed/,
  );
});

// Builds a database at version 3 (before N01/N03) so 004 runs on data written by the old program.
function databaseAtVersion3(t) {
  const database = createDatabase(t);
  const directory = mkdtempSync(join(tmpdir(), "renewal-v3-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  for (const file of ["001_initial.sql", "002_mail_delivery.sql", "003_mail_switches.sql"]) {
    writeFileSync(join(directory, file), readFileSync(join(migrations, file)));
  }
  writeFileSync(join(directory, "004_renewal_tracking.sql"), "SELECT 1;");
  writeFileSync(join(directory, "005_outlook_drafts.sql"), "SELECT 1;");
  migrateDatabase(database, directory);
  database.exec("PRAGMA user_version = 3");
  database.exec("PRAGMA foreign_keys = ON");
  database.exec(`
    INSERT INTO Vendor VALUES (1, 'Vendor');
    INSERT INTO Solution VALUES (1, 1, 'Product');
    INSERT INTO Party VALUES (1, 'Customer', '고객사');
    INSERT INTO Contact VALUES (1, 1, 'Contact', 'customer@example.test', 1, 1);
    INSERT INTO SalesRep VALUES (1, 'Sales', 'sales@example.test', 1), (2, 'Other', 'other@example.test', 1);
    INSERT INTO ImportBatch (id, file_name, row_count, uploaded_at) VALUES (1, 'old.xlsx', 1, '2026-01-02 09:00:00');
    INSERT INTO Contract (id, solution_id, representative_account, recipient_party_id, to_contact_id, sales_rep_id,
      end_customer_id, route_type, source, import_batch_id)
    VALUES (1, 1, 'admin', 1, 1, 1, 1, '직접 계약', '엑셀 일괄 등록', 1),
           (2, 1, 'second', 1, 1, 2, 1, '직접 계약', '직접 등록', NULL);
    INSERT INTO ContractTerm (id, contract_id, term_no, start_at, end_at, status)
    VALUES (1, 1, 1, '2025-01-01', '2026-01-01', '갱신 완료'), (2, 1, 2, '2026-01-01', '2027-01-01', '진행 중'),
           (3, 2, 1, '2026-03-01', '2027-03-01', '진행 중');
    INSERT INTO License (id, term_id, is_additional, added_at, quantity, import_batch_id)
    VALUES (1, 2, 0, '2026-01-01', 5, 1), (2, 2, 1, '2026-06-01', 2, NULL);
    INSERT INTO RenewalNotice (id, term_id, notice_type, scheduled_date) VALUES (1, 2, 'D-30 안내', '2026-12-02');
    INSERT INTO AdminAlert (contract_id, term_id, notice_id, alert_type, created_at)
    VALUES (1, 2, 1, 'D-10', '2026-12-22 10:00:00');
    INSERT INTO ResponseLog (term_id, response, not_renew_reason, memo, recorded_at)
    VALUES (2, '미갱신', '예산 삭감으로 보류', '1차 통화', '2026-12-01 10:00:00'),
           (2, '갱신', NULL, '재검토 후 갱신', '2026-12-05 10:00:00'),
           (3, '미갱신', NULL, NULL, '2026-12-06 10:00:00');
  `);
  return database;
}

test("N01, N03: 004 keeps existing data, moves the sales rep to the term and converts old reasons", (t) => {
  const database = databaseAtVersion3(t);
  assert.equal(needsMigrationBackup(database), true);
  migrateDatabase(database, migrations);
  assert.equal(database.prepare("PRAGMA user_version").get().user_version, 5);
  assert.equal(database.prepare("PRAGMA foreign_keys").get().foreign_keys, 1);
  assert.deepEqual(database.prepare("PRAGMA foreign_key_check").all(), []);

  // N03: old Excel-imported contracts become 직접 등록 and keep their batch link.
  assert.deepEqual(
    database.prepare("SELECT id, source, import_batch_id, marketplace_contract_no FROM Contract ORDER BY id").all()
      .map((row) => ({ ...row })),
    [
      { id: 1, source: "직접 등록", import_batch_id: 1, marketplace_contract_no: null },
      { id: 2, source: "직접 등록", import_batch_id: null, marketplace_contract_no: null },
    ],
  );
  assert.equal(
    database.prepare("SELECT COUNT(*) AS n FROM pragma_table_info('Contract') WHERE name = 'sales_rep_id'").get().n, 0);

  // N01: every term, including finished ones, inherits its contract's sales rep.
  assert.deepEqual(
    database.prepare("SELECT id, sales_rep_id, next_contact_at, purchase_price, start_at FROM ContractTerm ORDER BY id").all()
      .map((row) => ({ ...row })),
    [
      { id: 1, sales_rep_id: 1, next_contact_at: null, purchase_price: null, start_at: "2025-01-01" },
      { id: 2, sales_rep_id: 1, next_contact_at: null, purchase_price: null, start_at: "2026-01-01" },
      { id: 3, sales_rep_id: 2, next_contact_at: null, purchase_price: null, start_at: "2026-03-01" },
    ],
  );
  assert.equal(database.prepare("SELECT COUNT(*) AS n FROM License").get().n, 2);
  assert.equal(database.prepare("SELECT COUNT(*) AS n FROM RenewalNotice").get().n, 1);
  assert.equal(database.prepare("SELECT COUNT(*) AS n FROM AdminAlert").get().n, 1);

  // N01: old free-text reasons become 기타 with the original sentence; other responses get no code.
  assert.deepEqual(
    database.prepare("SELECT response, not_renew_reason_code AS code, not_renew_reason AS text, memo FROM ResponseLog ORDER BY id")
      .all().map((row) => ({ ...row })),
    [
      { response: "미갱신", code: "기타", text: "예산 삭감으로 보류", memo: "1차 통화" },
      { response: "갱신", code: null, text: null, memo: "재검토 후 갱신" },
      { response: "미갱신", code: "기타", text: null, memo: null },
    ],
  );

  // Indexes recreated by the rebuild still guard the data.
  const indexes = database.prepare("SELECT name FROM sqlite_schema WHERE type = 'index' AND sql IS NOT NULL ORDER BY name")
    .all().map((row) => row.name);
  for (const name of ["contract_import_lookup", "contract_marketplace_no", "contract_term_one_active",
    "contract_term_import_lookup", "contract_term_next_contact", "license_by_term"]) {
    assert.ok(indexes.includes(name), name);
  }
  assert.throws(
    () => database.exec("INSERT INTO ContractTerm (contract_id, term_no, end_at) VALUES (1, 3, '2028-01-01')"),
    /UNIQUE constraint failed/,
  );
});

test("N01, N03: 004 allows missing marketplace information but still checks what is entered", (t) => {
  const database = databaseAtVersion3(t);
  migrateDatabase(database, migrations);
  // N03: a marketplace row may come without account, recipient contact, start date or sales rep.
  database.exec(`
    INSERT INTO Contract (id, solution_id, recipient_party_id, end_customer_id, route_type, source, marketplace_contract_no)
    VALUES (3, 1, 1, 1, '직접 계약', '마켓플레이스', 'MP-001');
    INSERT INTO ContractTerm (id, contract_id, term_no, end_at, purchase_price, next_contact_at)
    VALUES (4, 3, 1, '2027-01-15', 0, '2026-12-28');
    INSERT INTO License (term_id, quantity) VALUES (4, 3);
  `);
  const row = database.prepare(`
    SELECT c.representative_account AS account, c.to_contact_id AS contact, t.start_at AS start, t.sales_rep_id AS sales
    FROM Contract c JOIN ContractTerm t ON t.contract_id = c.id WHERE c.id = 3
  `).get();
  assert.deepEqual({ ...row }, { account: null, contact: null, start: null, sales: null });

  const fails = (sql, pattern) => assert.throws(() => database.exec(sql), pattern, sql);
  // N03: the same marketplace number is the same contract, so it cannot be stored twice.
  fails(`INSERT INTO Contract (solution_id, recipient_party_id, end_customer_id, route_type, source, marketplace_contract_no)
         VALUES (1, 1, 1, '직접 계약', '마켓플레이스', 'MP-001')`, /UNIQUE constraint failed/);
  fails(`INSERT INTO Contract (solution_id, recipient_party_id, end_customer_id, route_type, source)
         VALUES (1, 1, 1, '직접 계약', '엑셀 일괄 등록')`, /CHECK constraint failed/);
  fails(`INSERT INTO Contract (solution_id, recipient_party_id, end_customer_id, route_type, source, marketplace_contract_no)
         VALUES (1, 1, 1, '직접 계약', '마켓플레이스', ' MP-002')`, /CHECK constraint failed/);
  fails("INSERT INTO ContractTerm (contract_id, term_no, start_at, end_at) VALUES (3, 2, '2027-02-01', '2027-01-01')",
    /CHECK constraint failed/);
  fails("UPDATE ContractTerm SET purchase_price = -1 WHERE id = 4", /CHECK constraint failed/);
  fails("UPDATE ContractTerm SET next_contact_at = '2026-02-30' WHERE id = 4", /CHECK constraint failed/);
  fails("UPDATE ContractTerm SET sales_rep_id = 99 WHERE id = 4", /FOREIGN KEY constraint failed/);
  // P11: added seats still need their date.
  fails("INSERT INTO License (term_id, is_additional, quantity) VALUES (4, 1, 1)", /CHECK constraint failed/);

  // N01: a reason is only for 미갱신 and must come from the list.
  const insertReason = database.prepare(`
    INSERT INTO ResponseLog (term_id, response, not_renew_reason_code, not_renew_reason, recorded_at)
    VALUES (4, ?, ?, ?, '2026-12-22 10:00:00')
  `);
  for (const code of ["가격", "타사 전환", "사용 종료", "예산"]) insertReason.run("미갱신", code, null);
  insertReason.run("미갱신", "기타", "고객사 합병");
  assert.throws(() => insertReason.run("미갱신", "할인 요청", null), /CHECK constraint failed/);
  assert.throws(() => insertReason.run("갱신", "가격", null), /CHECK constraint failed/);
});

test("a migration that would leave a broken reference is rolled back", (t) => {
  const database = createDatabase(t);
  const directory = mkdtempSync(join(tmpdir(), "renewal-broken-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  writeFileSync(join(directory, "001_initial.sql"), `
    CREATE TABLE Parent (id INTEGER PRIMARY KEY);
    CREATE TABLE Child (id INTEGER PRIMARY KEY, parent_id INTEGER REFERENCES Parent(id));
    INSERT INTO Child VALUES (1, 99);
  `);
  for (const file of ["002_mail_delivery.sql", "003_mail_switches.sql", "004_renewal_tracking.sql", "005_outlook_drafts.sql"]) {
    writeFileSync(join(directory, file), "SELECT 1;");
  }
  assert.throws(() => migrateDatabase(database, directory), /broken reference in Child/);
  assert.equal(database.prepare("PRAGMA user_version").get().user_version, 0);
  assert.equal(database.prepare("SELECT name FROM sqlite_schema WHERE name = 'Child'").get(), undefined);
  assert.equal(database.prepare("PRAGMA foreign_keys").get().foreign_keys, 1);
});