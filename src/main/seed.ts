import { getKstDate } from "../shared/renewal-dates.ts";
import type { ContractInput, ContractStore } from "./contracts.ts";

function offset(today: string, days: number) {
  const date = new Date(`${today}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

// The date one year earlier, so 종료일 = 시작일 + 1년 holds for every demo contract.
function yearBefore(date: string) {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCFullYear(value.getUTCFullYear() - 1);
  return value.toISOString().slice(0, 10);
}

// Demo data for the presentation build. Every name and address is fictional (example domains only).
// The dates follow today's date so each screen has something to show.
export function seedPresentation(contracts: ContractStore) {
  const today = getKstDate(new Date());
  const register = (input: Omit<ContractInput, "start"> & { end: string }) =>
    contracts.register({ ...input, start: yearBefore(input.end) });
  const example = {
    vendor: "예시 벤더", product: "Endpoint Protection", customer: "가상 전자", account: "demo-admin-01",
    contactName: "예시 고객 담당자", to: "customer@demo.example",
    salesName: "예시 영업담당자", cc: "sales@demo.example", years: 1, quantity: 5,
  };

  // N02 ③: D-15 단계에 들어온 미확인 건. 기간 중 추가 라이선스가 있다.
  const first = register({ ...example, end: offset(today, 15) });
  contracts.addLicense(first, offset(today, -2), 1);

  // N01, N04: 지난 회차를 갱신했고 이번 회차도 갱신으로 응답한 파트너사 경유 계약 (지난 회차 이력이 보인다).
  const renewalEnd = offset(today, 24);
  const renewal = register({
    ...example, product: "Data Backup", customer: "가상 물류", account: "demo-admin-02",
    partner: "예시 파트너", to: "partner@demo.example", quantity: 20, end: yearBefore(renewalEnd),
  });
  const rep = contracts.get(renewal).salesRepId;
  contracts.recordProgress(renewal, { response: "갱신", memo: "4개 증설과 함께 갱신 확정", channel: "유선", salesRepId: rep });
  contracts.renew(renewal, yearBefore(renewalEnd), renewalEnd, 24, true, true);
  contracts.recordProgress(renewal, { response: "갱신", memo: "다음 회차 발급 기간 확인 중", channel: "유선", salesRepId: rep });

  // N01: 미갱신으로 종료 처리한 계약 (30일 안에 되살리기 가능).
  const closed = register({
    ...example, product: "Database Standard", customer: "가상 유통",
    account: "demo-admin-03", quantity: 2, end: offset(today, -1),
  });
  contracts.recordResponse(closed, "미갱신", "메일", "", {}, "계약 통합");
  contracts.close(closed, "계약 통합", true);

  // N02 ①: 종료일이 지났는데 응답이 미확인인 건.
  register({
    ...example, product: "Mail Security", customer: "가상 제조", account: "demo-admin-04", quantity: 12, end: offset(today, -3),
  });

  // N02 ②: 다음 연락일이 오늘인 건.
  const call = register({
    ...example, product: "Endpoint Protection", customer: "가상 금융", account: "demo-admin-05", quantity: 40, end: offset(today, 60),
  });
  contracts.recordProgress(call, {
    response: "미확인", memo: "견적 재요청, 오늘 다시 연락하기로 함", nextContact: today, channel: "유선",
    salesRepId: contracts.get(call).salesRepId,
  });

  // N02 ④: 담당 영업자와 대표 계정이 아직 없는 건.
  register({ vendor: "예시 클라우드", product: "Cloud Storage", customer: "가상 건설", years: 1, quantity: 8, end: offset(today, 40) });

  // N05: 미갱신 사유가 있는 건 (월간 보고의 사유 집계).
  const price = register({
    ...example, product: "Data Backup", customer: "가상 화학", account: "demo-admin-06", quantity: 6, end: offset(today, 8),
  });
  contracts.recordProgress(price, {
    response: "미갱신", reasonCode: "가격", memo: "예산 대비 인상 폭이 큼", channel: "메일", salesRepId: contracts.get(price).salesRepId,
  });
  const moved = register({
    ...example, product: "Mail Security", customer: "가상 교육", account: "demo-admin-07", quantity: 30, end: offset(today, 20),
  });
  contracts.recordProgress(moved, {
    response: "미갱신", reasonCode: "타사 전환", channel: "유선", salesRepId: contracts.get(moved).salesRepId,
  });

  // N03: 마켓플레이스 엑셀에서 가져온 계약 (출처와 이전 구매가가 함께 저장된다).
  const headers = ["벤더", "고객사명", "파트너사명", "제품명", "수량", "이전 구매가격", "만료일", "갱신여부"];
  contracts.importApply({
    fileName: "시연용_마켓플레이스.xlsx", headers, rows: [
      { rowNo: 2, cells: ["예시 벤더", "가상 식품", "", "Endpoint Protection", "15", "1200000", offset(today, 30), "갱신 도래"] },
      { rowNo: 3, cells: ["예시 벤더", "가상 미디어", "예시 파트너", "Data Backup", "10", "0", offset(today, 45), "갱신완료"] },
    ],
  }, {
    vendor: "벤더", customer: "고객사명", partner: "파트너사명", product: "제품명", quantity: "수량",
    price: "이전 구매가격", end: "만료일", response: "갱신여부",
  });
}
