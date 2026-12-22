import {
  calculateReminderAlertDate,
  compareNoticeStages,
  getKstDate,
  getNoticeTime,
} from "../../shared/renewal-dates.ts";
import type { NoticeType } from "../../shared/renewal-dates.ts";

type Response = "갱신" | "미갱신" | "미확인";
// N07: 초안 생성, 발송 확인, 초안 삭제됨 are the Outlook draft states.
type NoticeStatus = "예정" | "발송 중" | "성공" | "실패" | "취소" | "건너뜀" | "초안 생성" | "발송 확인" | "초안 삭제됨";

interface TermSnapshot {
  id: number;
  endDate: string;
  status: "진행 중" | "갱신 완료" | "미갱신 종료";
  response?: Response | null;
  reminderExcluded: boolean;
}

export interface ScheduledNotice {
  id: number;
  type: NoticeType;
  scheduledDate: string;
  retryAt?: string | null;
  status: NoticeStatus;
  term: TermSnapshot;
}

type NoticeAction =
  | { noticeId: number; action: "send"; isDelayed: boolean }
  | { noticeId: number; action: "cancel" }
  | { noticeId: number; action: "skip"; reason: "expired" | "superseded" };

interface NoticePlan {
  actions: NoticeAction[];
  expiredTermIds: number[];
}

export type MailChannel = "customer" | "internal";

/** N06: KST time ("YYYY-MM-DD HH:MM:SS") at which each switch was turned on, or null while it is off. */
export interface MailSwitches {
  customer: string | null;
  internal: string | null;
}

export const mailOff: MailSwitches = Object.freeze({ customer: null, internal: null });

// N06: mail addressed to a customer (sales rep in CC included) follows the customer switch.
export function noticeChannel(type: NoticeType): MailChannel {
  return type === "D-10 알림" ? "internal" : "customer";
}

function kstTime(timestamp: string): number {
  return Date.parse(`${timestamp.replace(" ", "T")}+09:00`);
}

// N06: a switch only sends schedules at or after the moment it was turned on.
export function isAfterSwitch(scheduledAt: number, since: string | null): boolean {
  return since !== null && scheduledAt >= kstTime(since);
}

// P01, P07, P10, P15: a missing response is unknown. D-15 exclusion is specific to D-15.
export function isNoticeEligible(notice: ScheduledNotice): boolean {
  const { term } = notice;
  if (term.status !== "진행 중") return false;
  if (notice.type === "D-30 안내") return true;
  if ((term.response ?? "미확인") !== "미확인") return false;
  return notice.type !== "D-15 리마인드" || !term.reminderExcluded;
}

// P10: callers use the persisted alert record to avoid showing it more than once.
export function shouldShowReminderAlert(
  notice: ScheduledNotice,
  now: Date,
  holidays: ReadonlySet<string>,
  alreadyShown: boolean,
): boolean {
  return notice.type === "D-15 리마인드" &&
    notice.status === "예정" &&
    isNoticeEligible(notice) &&
    !alreadyShown &&
    getKstDate(now) <= notice.term.endDate &&
    now.getTime() >= getNoticeTime(calculateReminderAlertDate(notice.scheduledDate, holidays));
}

/**
 * Plan actions for automatic schedules. Startup input contains the pending rows
 * already persisted before this run. The caller executes and records the actions.
 */
export function planNoticeActions(
  notices: readonly ScheduledNotice[],
  now: Date,
  mode: "startup" | "poll",
): NoticePlan {
  const nowMs = now.getTime();
  const today = getKstDate(now);
  const actions: NoticeAction[] = [];
  const expiredTerms = new Set<number>();
  const missedByTerm = new Map<number, ScheduledNotice>();

  for (const notice of notices) {
    if (notice.status !== "예정") continue;
    const scheduledAt = notice.retryAt
      ? Date.parse(`${notice.retryAt.replace(" ", "T")}+09:00`)
      : getNoticeTime(notice.scheduledDate);
    if (scheduledAt > nowMs) continue;
    if (!isNoticeEligible(notice)) {
      actions.push({ noticeId: notice.id, action: "cancel" });
      continue;
    }

    // S01: after the expiry date, skip stale notices and alert once per term.
    if (today > notice.term.endDate) {
      actions.push({ noticeId: notice.id, action: "skip", reason: "expired" });
      expiredTerms.add(notice.term.id);
      continue;
    }
    if (mode === "poll") {
      actions.push({ noticeId: notice.id, action: "send", isDelayed: false });
      continue;
    }

    // S01: choose one missed notice per term. Holiday adjustment can align stages.
    const previous = missedByTerm.get(notice.term.id);
    if (previous && compareNoticeStages(notice.type, previous.type) <= 0) {
      actions.push({ noticeId: notice.id, action: "skip", reason: "superseded" });
      continue;
    }
    if (previous) {
      actions.push({ noticeId: previous.id, action: "skip", reason: "superseded" });
    }
    missedByTerm.set(notice.term.id, notice);
  }
  for (const notice of missedByTerm.values()) {
    actions.push({
      noticeId: notice.id,
      action: "send",
      isDelayed: getNoticeTime(notice.scheduledDate) < nowMs,
    });
  }

  return { actions, expiredTermIds: [...expiredTerms] };
}
