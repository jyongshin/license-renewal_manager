import { calculateNoticeDates, type NoticeType } from "../shared/renewal-dates.ts";

// N01: 미갱신 사유 목록. 기타는 설명을 함께 입력한다.
export const reasonCodes = ["가격", "타사 전환", "사용 종료", "예산", "기타"] as const;
export const responses = ["미확인", "갱신", "미갱신"] as const;

/** One active term as the contract list returns it. */
export interface TaskRow {
  id: number;
  termId: number;
  end: string;
  start: string | null;
  response: string;
  nextContact: string | null;
  salesRepId: number | null;
  account: string | null;
  to: string | null;
}

export type TaskGroup = 1 | 2 | 3 | 4;

export interface TodayTask<T extends TaskRow> {
  row: T;
  group: TaskGroup;
  reasons: string[];
}

const stageLabels: Record<NoticeType, string> = { "D-30 안내": "D-30", "D-15 리마인드": "D-15", "D-10 알림": "D-10" };
const stageOrder: NoticeType[] = ["D-30 안내", "D-15 리마인드", "D-10 알림"];

/** N02 ③: the latest D-30/D-15/D-10 stage whose (business-day adjusted) date has arrived, until the end date. */
export function currentStage(end: string, today: string, holidays: ReadonlySet<string>): string | null {
  if (end < today) return null;
  const dates = calculateNoticeDates(end, holidays);
  let stage: string | null = null;
  for (const type of stageOrder) if (dates[type] <= today) stage = stageLabels[type];
  return stage;
}

/** N02 ④: required information that a marketplace row may leave empty. */
export function missingInfo(row: TaskRow): string[] {
  const missing: string[] = [];
  if (row.salesRepId === null) missing.push("담당 영업자");
  if (row.account === null) missing.push("대표 계정");
  if (row.start === null) missing.push("시작일");
  if (row.to === null) missing.push("수신 이메일");
  return missing;
}

/**
 * N02: 오늘 처리할 일. A term that meets several conditions is listed once, under the
 * earliest group, with every reason shown.
 */
export function buildTodayTasks<T extends TaskRow>(rows: T[], today: string, holidays: ReadonlySet<string>): TodayTask<T>[] {
  const tasks: TodayTask<T>[] = [];
  for (const row of rows) {
    const found: Array<[TaskGroup, string]> = [];
    const unknown = row.response === "미확인";
    // N02 ①: 종료일이 지났는데 미확인
    if (unknown && row.end < today) found.push([1, `종료일 지남 (${row.end}) · 응답 미확인`]);
    // N02 ②: 다음 연락일이 오늘이거나 지남
    if (row.nextContact !== null && row.nextContact <= today) {
      found.push([2, row.nextContact === today ? "오늘 연락할 날" : `연락할 날 지남 (${row.nextContact})`]);
    }
    // N02 ③: D-10, D-15, D-30 단계에 들어온 미확인
    const stage = unknown ? currentStage(row.end, today, holidays) : null;
    if (stage) found.push([3, `${stage} 단계 · 응답 미확인`]);
    // N02 ④: 담당 영업자나 필수 정보가 비어 있음
    const missing = missingInfo(row);
    if (missing.length) found.push([4, `정보 누락: ${missing.join(", ")}`]);
    if (!found.length) continue;
    const group = Math.min(...found.map(([value]) => value)) as TaskGroup;
    tasks.push({ row, group, reasons: found.map(([, reason]) => reason) });
  }
  return tasks.sort((a, b) => a.group - b.group || a.row.end.localeCompare(b.row.end) || a.row.id - b.row.id);
}
