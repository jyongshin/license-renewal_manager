import { calculateEndDate } from "../shared/renewal-dates.ts";

// N04: 갱신 준비 자료. 회차 하나를 골라 라이선스 구성, 지난 회차 이력, 영업 확인사항을 모은다.
// 2026-12-22 사용자 결정: 고객 안내문 초안은 메일 기능과 함께 후순위로 미루고 여기에는 넣지 않는다.
// 영업 확인사항은 저장된 정보만으로 자동 점검한다. 새로 입력받는 칸은 없다.

export interface PrepTerm {
  id: number;
  term_no: number;
  start_at: string | null;
  end_at: string;
  status: string;
  purchase_price: number | null;
  sales_rep_id: number | null;
  sales_name: string | null;
  next_contact_at: string | null;
}

export interface PrepLicense {
  id: number;
  term_id: number;
  is_additional: number;
  added_at: string | null;
  quantity: number;
}

/** ResponseLog rows, newest first (recorded_at DESC, id DESC). */
export interface PrepResponse {
  term_id: number;
  response: string;
  not_renew_reason_code: string | null;
  not_renew_reason: string | null;
  memo: string | null;
  recorded_at: string;
}

export interface PrepContract {
  years: number;
  account: string | null;
  to: string | null;
}

export type CheckState = "확인됨" | "확인 필요" | "참고";
export interface PrepCheck { label: string; state: CheckState; detail: string }

export interface PrepTermSummary {
  termId: number;
  termNo: number;
  start: string | null;
  end: string;
  status: string;
  quantity: number;
  price: number | null;
  salesName: string | null;
  response: string;
  reason: string | null;
  memo: string | null;
}

export interface Preparation {
  term: PrepTermSummary;
  licenses: PrepLicense[];
  past: PrepTermSummary[];
  checks: PrepCheck[];
}

function daysBetween(from: string, to: string) {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

function reasonText(row: PrepResponse | undefined) {
  if (!row || row.response !== "미갱신") return null;
  if (row.not_renew_reason_code === "기타") return row.not_renew_reason ? `기타: ${row.not_renew_reason}` : "기타";
  return row.not_renew_reason_code ?? row.not_renew_reason ?? "사유 미입력";
}

function summarize(term: PrepTerm, licenses: PrepLicense[], responses: PrepResponse[]): PrepTermSummary {
  // N01: 회차마다 가장 최근 기록이 현재 상태다. 기록이 없으면 미확인이다.
  const latest = responses.find((row) => row.term_id === term.id);
  return {
    termId: term.id, termNo: term.term_no, start: term.start_at, end: term.end_at, status: term.status,
    quantity: licenses.filter((l) => l.term_id === term.id).reduce((sum, l) => sum + l.quantity, 0),
    price: term.purchase_price, salesName: term.sales_name,
    response: latest?.response ?? "미확인", reason: reasonText(latest), memo: latest?.memo ?? null,
  };
}

export function buildPreparation(input: {
  contract: PrepContract;
  terms: PrepTerm[];
  licenses: PrepLicense[];
  responses: PrepResponse[];
  termId?: number | null;
  today: string;
}): Preparation {
  const terms = [...input.terms].sort((a, b) => b.term_no - a.term_no);
  if (!terms.length) throw new Error("회차가 없습니다.");
  const selected = input.termId == null ? terms[0] : terms.find((t) => t.id === input.termId);
  if (!selected) throw new Error("회차를 찾을 수 없습니다.");
  const term = summarize(selected, input.licenses, input.responses);
  const licenses = input.licenses.filter((l) => l.term_id === selected.id)
    .sort((a, b) => (a.added_at ?? "").localeCompare(b.added_at ?? "") || a.id - b.id);
  // N04: 지난 회차 이력은 고른 회차보다 앞선 회차만, 최근 회차부터 보여준다.
  const past = terms.filter((t) => t.term_no < selected.term_no).map((t) => summarize(t, input.licenses, input.responses));
  const checks: PrepCheck[] = [];
  const add = (label: string, state: CheckState, detail: string) => checks.push({ label, state, detail });

  // N04: 영업 확인사항 (자동 점검)
  add("담당 영업자", selected.sales_rep_id === null ? "확인 필요" : "확인됨", selected.sales_name ?? "미지정");
  add("고객 연락처 (이메일)", input.contract.to ? "확인됨" : "확인 필요", input.contract.to ?? "미입력");
  add("대표 라이선스 계정", input.contract.account ? "확인됨" : "확인 필요", input.contract.account ?? "미입력");
  add("시작일", selected.start_at ? "확인됨" : "확인 필요", selected.start_at ?? "미입력");
  add("이전 구매가", selected.purchase_price === null ? "확인 필요" : "확인됨",
    selected.purchase_price === null ? "가격 미입력" : `${selected.purchase_price.toLocaleString("ko-KR")}원`);

  // 업무 규칙: 종료일 = 시작일 + 갱신 주기(년). 다르면 오류로 버리지 않고 확인받는다.
  if (selected.start_at) {
    const expected = calculateEndDate(selected.start_at, input.contract.years);
    add("종료일 계산", expected === selected.end_at ? "확인됨" : "확인 필요", expected === selected.end_at
      ? `${selected.start_at} + ${input.contract.years}년 = ${selected.end_at}`
      : `시작일 + ${input.contract.years}년은 ${expected}인데 기록된 종료일은 ${selected.end_at}입니다`);
  } else add("종료일 계산", "확인 필요", "시작일이 없어 종료일을 계산으로 확인할 수 없습니다");

  // 업무 규칙: 기간 중 추가 라이선스는 기존 회차 종료일을 그대로 쓴다.
  const first = licenses.filter((l) => !l.is_additional).reduce((sum, l) => sum + l.quantity, 0);
  const added = licenses.filter((l) => l.is_additional);
  add("라이선스 수량", "참고", added.length
    ? `최초 ${first}개 + 추가 ${added.length}건 ${added.reduce((sum, l) => sum + l.quantity, 0)}개 = 총 ${term.quantity}개 (모두 ${selected.end_at} 종료)`
    : `총 ${term.quantity}개`);
  if (past[0]) {
    const change = term.quantity - past[0].quantity;
    add("지난 회차와 비교", "참고", `${past[0].termNo}회차 ${past[0].quantity}개 → 이번 ${term.quantity}개` +
      (change ? ` (${change > 0 ? "+" : ""}${change})` : " (변동 없음)") +
      ` · 지난 회차 응답 ${past[0].response}${past[0].reason ? ` (${past[0].reason})` : ""}`);
  } else add("지난 회차와 비교", "참고", "첫 회차입니다");

  const left = daysBetween(input.today, selected.end_at);
  const when = left >= 0 ? `종료까지 ${left}일` : `종료일 ${-left}일 지남`;
  add("고객 응답", term.response === "미확인" ? "확인 필요" : "확인됨",
    `${term.response}${term.reason ? ` (${term.reason})` : ""} · ${when}`);
  const next = selected.next_contact_at;
  if (term.response !== "미확인") add("다음 연락일", "참고", next ?? "미지정");
  else if (!next) add("다음 연락일", "확인 필요", "미지정");
  else add("다음 연락일", next <= input.today ? "확인 필요" : "확인됨",
    next < input.today ? `${next} (지남)` : next === input.today ? `${next} (오늘)` : next);

  return { term, licenses, past, checks };
}
