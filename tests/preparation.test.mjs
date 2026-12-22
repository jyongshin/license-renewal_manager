import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { ContractStore } from "../src/main/contracts.ts";
import { migrateDatabase } from "../src/main/db/migrate.ts";
import { buildPreparation } from "../src/main/preparation.ts";
import { NoticeStore } from "../src/main/scheduler/notice-store.ts";

// Fictional data only.
const migrations = fileURLToPath(new URL("../src/main/db/migrations", import.meta.url));
function setup(t) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  migrateDatabase(db, migrations);
  return { db, store: new ContractStore(db, new NoticeStore(db)) };
}
const check = (prep, label) => prep.checks.find((c) => c.label === label);

const term = (over) => ({
  id: 1, term_no: 1, start_at: "2026-01-01", end_at: "2027-01-01", status: "진행 중", purchase_price: 1000,
  sales_rep_id: 7, sales_name: "가상 영업", next_contact_at: null, ...over,
});

test("N04: empty information is flagged and a wrong end date needs confirmation", () => {
  const prep = buildPreparation({
    contract: { years: 1, account: null, to: null },
    terms: [term({ sales_rep_id: null, sales_name: null, purchase_price: null, end_at: "2027-02-01" })],
    licenses: [{ id: 1, term_id: 1, is_additional: 0, added_at: "2026-01-01", quantity: 3 }],
    responses: [], today: "2026-12-22",
  });
  for (const label of ["담당 영업자", "고객 연락처 (이메일)", "대표 라이선스 계정", "이전 구매가", "종료일 계산", "고객 응답", "다음 연락일"]) {
    assert.equal(check(prep, label).state, "확인 필요", label);
  }
  assert.match(check(prep, "종료일 계산").detail, /2027-01-01인데 기록된 종료일은 2027-02-01/);
  assert.equal(check(prep, "시작일").state, "확인됨");
  assert.equal(check(prep, "지난 회차와 비교").detail, "첫 회차입니다");
  assert.equal(prep.term.response, "미확인");
});

test("N04: latest response per term, past terms only before the selected one, added licenses summed", () => {
  const input = {
    contract: { years: 1, account: "acct-1", to: "buyer@example.invalid" },
    terms: [term({ id: 1 }), term({ id: 2, term_no: 2, start_at: "2027-01-01", end_at: "2028-01-01", next_contact_at: "2027-12-01" })],
    licenses: [
      { id: 1, term_id: 1, is_additional: 0, added_at: "2026-01-01", quantity: 3 },
      { id: 2, term_id: 2, is_additional: 0, added_at: "2027-01-01", quantity: 3 },
      { id: 3, term_id: 2, is_additional: 1, added_at: "2027-06-01", quantity: 2 },
    ],
    responses: [
      { term_id: 1, response: "갱신", not_renew_reason_code: null, not_renew_reason: null, memo: "최종", recorded_at: "2026-12-10" },
      { term_id: 1, response: "미갱신", not_renew_reason_code: "가격", not_renew_reason: null, memo: "처음", recorded_at: "2026-12-01" },
    ],
    today: "2027-12-01",
  };
  const latest = buildPreparation(input);
  assert.equal(latest.term.termNo, 2);
  assert.equal(latest.term.quantity, 5);
  assert.deepEqual(latest.past.map((p) => [p.termNo, p.response, p.memo, p.reason]), [[1, "갱신", "최종", null]]);
  assert.match(check(latest, "라이선스 수량").detail, /최초 3개 \+ 추가 1건 2개 = 총 5개/);
  assert.match(check(latest, "지난 회차와 비교").detail, /1회차 3개 → 이번 5개 \(\+2\)/);
  assert.equal(check(latest, "다음 연락일").detail, "2027-12-01 (오늘)");
  assert.equal(check(latest, "종료일 계산").state, "확인됨");

  const first = buildPreparation({ ...input, termId: 1 });
  assert.equal(first.term.termNo, 1);
  assert.deepEqual(first.past, []);
  assert.equal(first.licenses.length, 1);
  assert.throws(() => buildPreparation({ ...input, termId: 99 }), /회차를 찾을 수 없습니다/);
});

test("N04: the store builds the preparation from saved data and changes nothing", (t) => {
  const { db, store } = setup(t);
  const id = store.register({
    vendor: "가상벤더", product: "가상제품", customer: "가상고객", start: "2026-01-01", years: 1, quantity: 3,
    salesName: "가상 영업", cc: "sales@example.invalid", to: "buyer@example.invalid", account: "acct-1",
  });
  store.addLicense(id, "2026-06-01", 2);
  // The progress form always sends the current sales rep.
  const salesRepId = store.get(id).salesRepId;
  store.recordProgress(id, { response: "미갱신", reasonCode: "기타", reasonText: "가상 사유", memo: "가상 메모", salesRepId });
  store.recordProgress(id, { response: "갱신", memo: "갱신 확정", salesRepId });
  store.renew(id, "2027-01-01", "", 4, true, true);
  const before = db.prepare("SELECT COUNT(*) AS n FROM ResponseLog").get().n;

  const prep = store.preparation(id, null, "2027-12-01");
  assert.equal(prep.term.termNo, 2);
  assert.equal(prep.term.quantity, 4);
  assert.equal(prep.past.length, 1);
  assert.deepEqual({ ...prep.past[0], termId: 0 }, {
    termId: 0, termNo: 1, start: "2026-01-01", end: "2027-01-01", status: prep.past[0].status, quantity: 5, price: null,
    salesName: "가상 영업", response: "갱신", reason: null, memo: "갱신 확정",
  });
  assert.equal(check(prep, "담당 영업자").detail, "가상 영업");
  assert.equal(check(prep, "이전 구매가").state, "확인 필요");
  assert.match(check(prep, "지난 회차와 비교").detail, /1회차 5개 → 이번 4개 \(-1\)/);

  const old = store.preparation(id, prep.past[0].termId, "2027-12-01");
  assert.equal(old.term.termNo, 1);
  assert.equal(old.licenses.length, 2);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ResponseLog").get().n, before);
});
