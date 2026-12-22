import { reasonCodes } from "./today.ts";

/** One term ending in the chosen month, with its latest recorded response. */
export interface ReportTerm {
  contractId: number; termId: number; termNo: number; customer: string; vendor: string; product: string;
  end: string; termStatus: string; salesName: string | null;
  response: string; reasonCode: string | null; reasonText: string | null; memo: string | null;
}

export function validMonth(month: unknown) {
  if (typeof month !== "string" || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error("조회할 달을 선택해 주세요.");
  return month;
}

/**
 * N05: 선택한 달에 종료되는 회차를 기준으로 전체, 갱신, 미갱신, 미확인 건수와 미갱신 사유를 집계한다.
 * 갱신율 = 갱신 건수 / 해당 월 종료 회차 수. 미확인 건수는 항상 함께 보여준다.
 */
export function summarizeMonth(month: string, terms: ReportTerm[]) {
  validMonth(month);
  const rows = terms.filter((term) => term.end.slice(0, 7) === month);
  const count = (response: string) => rows.filter((row) => row.response === response).length;
  const notRenewed = rows.filter((row) => row.response === "미갱신");
  // N01: a 미갱신 imported from Excel may have no reason yet; it is counted separately, not hidden.
  const reasons = [...reasonCodes, null].map((code) => ({
    code: code ?? "사유 미입력",
    count: notRenewed.filter((row) => (row.reasonCode ?? null) === code).length,
  })).filter((item) => item.count > 0 || item.code !== "사유 미입력");
  const renewed = count("갱신");
  return {
    month,
    total: rows.length,
    renewed,
    notRenewed: notRenewed.length,
    unknown: count("미확인"),
    // N05: no terms ending that month means there is no rate, not 0%.
    rate: rows.length ? renewed / rows.length : null,
    reasons,
    otherReasons: notRenewed.filter((row) => row.reasonCode === "기타" && row.reasonText).map((row) => row.reasonText!),
    rows,
  };
}
