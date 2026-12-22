import { randomUUID } from "node:crypto";
import {
  calculateNoticeDates, calculateReminderAlertDate, getKstDate, getKstTimestamp, getNoticeTime,
} from "../../shared/renewal-dates.ts";
import type { MailResult } from "../mail/transport.ts";
import {
  isAfterSwitch, isNoticeEligible, noticeChannel, planNoticeActions, shouldShowReminderAlert,
} from "./notice-plan.ts";
import type { MailSwitches, ScheduledNotice } from "./notice-plan.ts";

type SqlValue = string | number | null;
interface SchedulerDatabase {
  exec(sql: string): unknown;
  prepare(sql: string): {
    all(...parameters: SqlValue[]): unknown[];
    get(...parameters: SqlValue[]): unknown;
    run(...parameters: SqlValue[]): { changes: number | bigint };
  };
}

type AlertType = "D-15 전날" | "D-10" | "발송 실패" | "지연 발송";
interface NoticeRow {
  id: number;
  notice_type: ScheduledNotice["type"];
  scheduled_date: string;
  send_status: ScheduledNotice["status"];
  term_id: number;
  contract_id: number;
  end_at: string;
  term_status: ScheduledNotice["term"]["status"];
  response: ScheduledNotice["term"]["response"];
  reminder_excluded: number;
  contact_email: string;
  sales_email: string;
  retry_at: string | null;
  is_delayed: number;
  retry_of_id: number | null;
  sent_to: string | null;
}

export interface ClaimedNotice {
  id: number;
  termId: number;
  contractId: number;
  type: ScheduledNotice["type"];
  to: string;
  cc: string | null;
  isDelayed: boolean;
  messageId: string;
  attempt: number;
}

export type DeliveryResult = MailResult;

export interface ReminderShare {
  to: string;
  entries: { id: number; product: string; customer: string; scheduledDate: string }[];
}

const selectNotices = `
  SELECT n.id, n.notice_type, n.scheduled_date, n.send_status, n.retry_at, n.is_delayed, n.retry_of_id, n.sent_to,
         t.id AS term_id, t.contract_id, t.end_at,
         CASE WHEN c.status = '종료' THEN '미갱신 종료' ELSE t.status END AS term_status,
         t.reminder_excluded,
         (SELECT r.response FROM ResponseLog r WHERE r.term_id = t.id
          ORDER BY r.recorded_at DESC, r.id DESC LIMIT 1) AS response,
         contact.email AS contact_email, sales.email AS sales_email
  FROM RenewalNotice n
  JOIN ContractTerm t ON t.id = n.term_id
  JOIN Contract c ON c.id = t.contract_id
  JOIN Contact contact ON contact.id = c.to_contact_id
  JOIN SalesRep sales ON sales.id = t.sales_rep_id
`;

function snapshot(row: NoticeRow): ScheduledNotice {
  return {
    id: row.id,
    type: row.notice_type,
    scheduledDate: row.scheduled_date,
    retryAt: row.retry_at,
    status: row.send_status,
    term: {
      id: row.term_id,
      endDate: row.end_at,
      status: row.term_status,
      response: row.response,
      reminderExcluded: row.reminder_excluded === 1,
    },
  };
}

export class NoticeStore {
  private readonly database: SchedulerDatabase;

  constructor(database: SchedulerDatabase) {
    this.database = database;
  }

  private write<T>(operation: () => T): T {
    this.database.exec("BEGIN IMMEDIATE");
    try {
      const result = operation();
      this.database.exec("COMMIT");
      return result;
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  private holidays(): Set<string> {
    const rows = this.database.prepare("SELECT holiday_date FROM Holiday").all() as { holiday_date: string }[];
    return new Set(rows.map(({ holiday_date }) => holiday_date));
  }

  // P02, P08: update pending originals only. The caller may include this in the term's transaction.
  scheduleTermNotices(termId: number): void {
    const term = this.database.prepare("SELECT end_at FROM ContractTerm WHERE id = ?").get(termId) as
      { end_at: string } | undefined;
    if (!term) throw new Error(`Unknown contract term: ${termId}`);

    const dates = calculateNoticeDates(term.end_at, this.holidays());
    this.database.prepare(`
      INSERT INTO RenewalNotice (term_id, notice_type, scheduled_date)
      VALUES (?, 'D-30 안내', ?), (?, 'D-15 리마인드', ?), (?, 'D-10 알림', ?)
      ON CONFLICT(term_id, notice_type) WHERE retry_of_id IS NULL
      DO UPDATE SET scheduled_date = excluded.scheduled_date WHERE send_status = '예정'
    `).run(termId, dates["D-30 안내"], termId, dates["D-15 리마인드"], termId, dates["D-10 알림"]);
  }

  private addAlert(
    contractId: number, termId: number, noticeId: number | null, type: AlertType, time: string,
  ): boolean {
    return this.database.prepare(`
      INSERT INTO AdminAlert (contract_id, term_id, notice_id, alert_type, created_at)
      SELECT ?, ?, ?, ?, ?
      WHERE NOT EXISTS (
        SELECT 1 FROM AdminAlert WHERE term_id = ? AND notice_id IS ? AND alert_type = ?
      )
    `).run(contractId, termId, noticeId, type, time, termId, noticeId, type).changes === 1;
  }

  scan(now: Date, mode: "startup" | "poll", switches: MailSwitches) {
    return this.write(() => {
      const rows = this.database.prepare(`${selectNotices}
        WHERE n.send_status = '예정'
          AND ((n.retry_at IS NULL AND n.retry_of_id IS NULL
                AND (n.scheduled_date <= ? OR n.notice_type = 'D-15 리마인드')) OR n.retry_at <= ?)
        ORDER BY n.scheduled_date, n.id
      `).all(getKstDate(now), getKstTimestamp(now)) as NoticeRow[];
      const time = getKstTimestamp(now);
      const update = this.database.prepare(
        "UPDATE RenewalNotice SET send_status = ?, retry_at = NULL WHERE id = ? AND send_status = '예정'",
      );
      const switchOn = (row: NoticeRow) => switches[noticeChannel(row.notice_type)] !== null;
      const reminderIds: number[] = [];
      const holidays = this.holidays();
      // P10, N06: the administrator's reminder does not depend on mail, so decide it before any skip.
      for (const row of rows) {
        if (row.retry_of_id === null && !row.retry_at && shouldShowReminderAlert(snapshot(row), now, holidays, false)) {
          if (this.addAlert(row.contract_id, row.term_id, row.id, "D-15 전날", time)) {
            reminderIds.push(row.id);
          }
        }
      }

      // N06: once a switch is on, schedules that came due before it was turned on are never sent.
      const pending = rows.filter((row) => {
        const due = getNoticeTime(row.scheduled_date) <= now.getTime();
        if (!switchOn(row) || row.retry_of_id !== null || !due ||
          isAfterSwitch(getNoticeTime(row.scheduled_date), switches[noticeChannel(row.notice_type)])) return true;
        update.run("건너뜀", row.id);
        return false;
      });
      const notices = pending.map(snapshot);
      const byId = new Map(pending.map((row) => [row.id, row]));
      const plan = planNoticeActions(notices, now, mode);

      // N06: while a channel is off, its send queue stays untouched and nothing is sent.
      const actions = [];
      for (const action of plan.actions) {
        const row = byId.get(action.noticeId)!;
        if (!switchOn(row)) continue;
        if (action.action === "send") {
          actions.push(row.retry_at ? { ...action, isDelayed: row.is_delayed === 1 } : action);
          continue;
        }
        update.run(action.action === "cancel" ? "취소" : "건너뜀", action.noticeId);
        if (action.action === "skip" && action.reason === "expired") {
          this.addAlert(row.contract_id, row.term_id, null, "지연 발송", time);
        }
        actions.push(action);
      }
      return { actions, reminderIds };
    });
  }

  private startAttempt(id: number, attempt: number, time: string): string {
    const messageId = `<${randomUUID()}@license-renewal.local>`;
    this.database.prepare(`
      INSERT INTO MailAttempt (notice_id, attempt_no, started_at, internet_message_id) VALUES (?, ?, ?, ?)
    `).run(id, attempt, time, messageId);
    return messageId;
  }

  // P07, P10, P15: recheck the row and claim it before making any external call.
  claim(id: number, now: Date, isDelayed: boolean, switches: MailSwitches): ClaimedNotice | undefined {
    return this.write(() => {
      const row = this.database.prepare(`${selectNotices}
        WHERE n.id = ? AND n.send_status = '예정' AND (n.retry_of_id IS NULL OR n.retry_at IS NOT NULL)
      `).get(id) as NoticeRow | undefined;
      const time = getKstTimestamp(now);
      // N06: recheck the switch inside the lock; a manual resend row was created while it was on.
      const since = row ? switches[noticeChannel(row.notice_type)] : null;
      if (!row || since === null ||
        (row.retry_of_id === null && !isAfterSwitch(getNoticeTime(row.scheduled_date), since))) return;
      if ((row.retry_at === null && getNoticeTime(row.scheduled_date) > now.getTime()) ||
        row.end_at < getKstDate(now) ||
        (row.retry_at !== null && row.retry_at > time)) return;
      if (!isNoticeEligible(snapshot(row))) {
        this.database.prepare("UPDATE RenewalNotice SET send_status = '취소' WHERE id = ?").run(id);
        return;
      }
      const internal = row.notice_type === "D-10 알림";
      const to = row.retry_of_id !== null ? row.sent_to! : internal ? row.sales_email : row.contact_email;
      const cc = row.retry_of_id !== null || internal ? null : row.sales_email;
      const attempts = this.database.prepare("SELECT COUNT(*) AS count FROM MailAttempt WHERE notice_id = ?")
        .get(id) as { count: number };
      const attempt = attempts.count + 1;
      if (attempt > 3) return;
      const claimed = this.database.prepare(`
        UPDATE RenewalNotice SET send_status = '발송 중', sent_to = ?, sent_cc = ?, is_delayed = ?, retry_at = NULL
        WHERE id = ? AND send_status = '예정'
      `).run(to, cc, Number(isDelayed), id);
      if (claimed.changes !== 1) return;
      const messageId = this.startAttempt(id, attempt, time);
      return { id, termId: row.term_id, contractId: row.contract_id, type: row.notice_type, to, cc, isDelayed, attempt, messageId };
    });
  }

  // P04, P09, S01: finalize the result and associated alerts atomically.
  complete(notice: ClaimedNotice, result: DeliveryResult, now: Date): boolean {
    return this.write(() => {
      const time = getKstTimestamp(now);
      const accepted = result.status === "accepted";
      const partiallyAccepted = !accepted && result.partiallyAccepted;
      const connection = result.status === "connection";
      const retryAt = connection && notice.attempt < 3
        ? getKstTimestamp(new Date(now.getTime() + 30 * 60_000)) : null;
      const reason = accepted
        ? (result.rejected?.length ? "참조 주소를 SMTP 서버가 거부했습니다." : null)
        : `${notice.attempt}차 실패 · ${result.reason}`;
      // N07: an Outlook draft is not a sent mail. It is '초안 생성' until Sent Items shows it was sent.
      const draft = accepted ? result.draft : undefined;
      const updated = this.database.prepare(`
        UPDATE RenewalNotice SET send_status = ?, sent_at = ?, fail_reason = ?, retry_at = ?, failed_to = ?
        WHERE id = ? AND send_status = '발송 중'
      `).run(draft ? "초안 생성" : accepted && !reason ? "성공" : retryAt ? "예정" : "실패",
        draft ? null : accepted || partiallyAccepted ? time : null, reason, retryAt, partiallyAccepted ? notice.to : null, notice.id);
      if (updated.changes !== 1) return false;
      if (draft) this.addDraft(draft, notice.id, notice.type, notice.to, notice.cc, time);
      this.database.prepare(`
        UPDATE MailAttempt SET result = ?, failure_reason = ?, finished_at = ?
        WHERE notice_id = ? AND attempt_no = ? AND result = '발송 중'
      `).run(accepted ? "접수" : connection ? "연결 실패" : "실패", reason, time, notice.id, notice.attempt);
      const finalFailure = Boolean(!retryAt && reason);
      if (finalFailure) this.addAlert(notice.contractId, notice.termId, notice.id, "발송 실패", time);
      if (accepted && notice.isDelayed) this.addAlert(notice.contractId, notice.termId, notice.id, "지연 발송", time);
      if (accepted && notice.type === "D-10 알림") this.addAlert(notice.contractId, notice.termId, notice.id, "D-10", time);
      return finalFailure;
    });
  }

  uncertain(notice: ClaimedNotice, now: Date): void {
    this.write(() => {
      const updated = this.database.prepare(`
        UPDATE RenewalNotice SET fail_reason = '발송 결과 미확인 · 수동 확인 필요'
        WHERE id = ? AND send_status = '발송 중'
      `).run(notice.id);
      if (updated.changes === 1) this.addAlert(notice.contractId, notice.termId, notice.id, "발송 실패", getKstTimestamp(now));
    });
  }

  // P04: preserve the lock across a crash and make the interrupted attempt visible for review.
  flagInterruptedAttempts(now: Date): void {
    this.write(() => {
      const rows = this.database.prepare(`
        SELECT n.id, n.term_id, t.contract_id
        FROM RenewalNotice n JOIN ContractTerm t ON t.id = n.term_id
        WHERE n.send_status = '발송 중'
          AND EXISTS (SELECT 1 FROM MailAttempt a WHERE a.notice_id = n.id AND a.result = '발송 중')
      `).all() as Array<{ id: number; term_id: number; contract_id: number }>;
      const update = this.database.prepare(`
        UPDATE RenewalNotice SET fail_reason = '발송 결과 미확인 · 수동 확인 필요' WHERE id = ?
      `);
      for (const row of rows) {
        update.run(row.id);
        this.addAlert(row.contract_id, row.term_id, row.id, "발송 실패", getKstTimestamp(now));
      }
    });
  }

  // P04: a manual outcome requires an administrator to check the existing delivery first.
  resolveUncertain(id: number, didSend: boolean, now: Date): void {
    this.write(() => {
      const row = this.database.prepare(`
        SELECT a.id, a.started_at, n.is_delayed, n.term_id, n.notice_type, t.contract_id
        FROM MailAttempt a JOIN RenewalNotice n ON n.id = a.notice_id JOIN ContractTerm t ON t.id = n.term_id
        WHERE n.id = ? AND n.send_status = '발송 중' AND n.fail_reason = '발송 결과 미확인 · 수동 확인 필요'
          AND a.result = '발송 중'
      `).get(id) as {
        id: number; started_at: string; is_delayed: number; term_id: number; notice_type: string; contract_id: number;
      } | undefined;
      if (!row) throw new Error("수동 확인이 필요한 발송 건을 찾을 수 없습니다.");
      const time = getKstTimestamp(now);
      const reason = didSend ? null : "관리자가 미발송으로 확인했습니다.";
      this.database.prepare(`
        UPDATE RenewalNotice SET send_status = ?, sent_at = ?, fail_reason = ? WHERE id = ?
      `).run(didSend ? "성공" : "실패", didSend ? row.started_at : null, reason, id);
      this.database.prepare(`
        UPDATE MailAttempt SET result = ?, finished_at = ?, failure_reason = ? WHERE id = ?
      `).run(didSend ? "접수" : "실패", time, reason, row.id);
      if (didSend) {
        this.database.prepare(`
          UPDATE AdminAlert SET resolved_at = ? WHERE notice_id = ? AND alert_type = '발송 실패' AND resolved_at IS NULL
        `).run(time, id);
        if (row.is_delayed) this.addAlert(row.contract_id, row.term_id, id, "지연 발송", time);
        if (row.notice_type === "D-10 알림") this.addAlert(row.contract_id, row.term_id, id, "D-10", time);
      }
    });
  }

  mailDetails(termId: number) {
    return this.database.prepare(`
      SELECT s.name AS product, p.name AS customer, c.representative_account AS account,
             t.start_at AS startDate, t.end_at AS endDate,
             (SELECT COALESCE(SUM(l.quantity), 0) FROM License l WHERE l.term_id = t.id) AS quantity
      FROM ContractTerm t JOIN Contract c ON c.id = t.contract_id
      JOIN Solution s ON s.id = c.solution_id JOIN Party p ON p.id = c.end_customer_id
      WHERE t.id = ?
    `).get(termId) as {
      product: string; customer: string; account: string; startDate: string; endDate: string; quantity: number;
    } | undefined;
  }

  // P10: administrators see their own alert; each salesperson receives one summary per check.
  claimReminderShares(now: Date, internalSince: string | null): ReminderShare[] {
    if (internalSince === null) return [];
    return this.write(() => {
      const holidays = this.holidays();
      const rows = this.database.prepare(`
        SELECT a.id, n.scheduled_date AS scheduledDate, s.name AS product,
               p.name AS customer, sales.email AS email
        FROM AdminAlert a JOIN RenewalNotice n ON n.id = a.notice_id
        JOIN ContractTerm t ON t.id = a.term_id JOIN Contract c ON c.id = a.contract_id
        JOIN Solution s ON s.id = c.solution_id JOIN Party p ON p.id = c.end_customer_id
        JOIN SalesRep sales ON sales.id = t.sales_rep_id
        WHERE a.alert_type = 'D-15 전날' AND a.sales_share_state IS NULL
          AND (a.sales_share_retry_at IS NULL OR a.sales_share_retry_at <= ?)
          AND n.send_status = '예정' AND c.status = '진행 중' AND t.status = '진행 중'
          AND t.end_at >= ? AND t.reminder_excluded = 0
          AND COALESCE((SELECT response FROM ResponseLog WHERE term_id = t.id
                        ORDER BY recorded_at DESC, id DESC LIMIT 1), '미확인') = '미확인'
        ORDER BY n.scheduled_date, a.id
      `).all(getKstTimestamp(now), getKstDate(now)) as Array<ReminderShare["entries"][number] & { email: string }>;
      const groups = new Map<string, ReminderShare>();
      const update = this.database.prepare(`
        UPDATE AdminAlert SET sales_share_state = '발송 중', sales_share_retry_at = NULL,
            sales_share_attempts = sales_share_attempts + 1 WHERE id = ?
      `);
      const cancel = this.database.prepare("UPDATE AdminAlert SET sales_share_state = '취소' WHERE id = ?");
      for (const { email, ...entry } of rows) {
        // N06: a share whose 10:00 KST slot passed before the internal switch was turned on is not sent.
        if (!isAfterSwitch(getNoticeTime(calculateReminderAlertDate(entry.scheduledDate, holidays)), internalSince)) {
          cancel.run(entry.id);
          continue;
        }
        const key = email.toLowerCase();
        const group = groups.get(key) ?? { to: email, entries: [] };
        group.entries.push(entry);
        groups.set(key, group);
        update.run(entry.id);
      }
      return [...groups.values()];
    });
  }

  completeReminderShare(share: ReminderShare, result: DeliveryResult, now: Date): void {
    this.write(() => {
      const update = this.database.prepare(`
        UPDATE AdminAlert SET
          sales_share_state = CASE WHEN ? = '접수' THEN '성공'
                                   WHEN ? = '연결 실패' AND sales_share_attempts < 3 THEN NULL ELSE '실패' END,
          sales_share_retry_at = CASE WHEN ? = '연결 실패' AND sales_share_attempts < 3 THEN ? END
        WHERE id = ? AND sales_share_state = '발송 중'
      `);
      const status = result.status === "accepted" ? "접수" : result.status === "connection" ? "연결 실패" : "실패";
      const retry = getKstTimestamp(new Date(now.getTime() + 30 * 60_000));
      for (const { id } of share.entries) update.run(status, status, status, retry, id);
      // N07: the D-15 pre-share is also a draft in the Outlook method; it is linked to its alerts.
      if (result.status === "accepted" && result.draft) {
        const draftId = this.addDraft(result.draft, null, "D-15 사전 공유", share.to, null, getKstTimestamp(now));
        const link = this.database.prepare("UPDATE AdminAlert SET outlook_draft_id = ? WHERE id = ?");
        for (const { id } of share.entries) link.run(draftId, id);
      }
    });
  }

  // ---- N07: Outlook 초안 ----

  private addDraft(draft: { key: string; account: string; subject: string }, noticeId: number | null, kind: string,
    to: string, cc: string | null, time: string): number {
    return (this.database.prepare(`
      INSERT INTO OutlookDraft (draft_key, notice_id, kind, account, recipient, cc, subject, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id
    `).get(draft.key, noticeId, kind, draft.account, to, cc, draft.subject, time) as { id: number }).id;
  }

  /** N07: drafts still to check. A draft marked deleted is rechecked for 14 days in case it was sent after all. */
  draftsToCheck(now: Date): Array<{ id: number; key: string; account: string }> {
    const since = getKstTimestamp(new Date(now.getTime() - 14 * 86_400_000));
    return this.database.prepare(`
      SELECT id, draft_key AS key, account FROM OutlookDraft
      WHERE state = '초안 생성' OR (state = '초안 삭제됨' AND created_at >= ?)
      ORDER BY id
    `).all(since) as Array<{ id: number; key: string; account: string }>;
  }

  /**
   * N07: apply what Outlook reported. Sent Items → 발송 확인; neither in Drafts nor Sent Items → 초안 삭제됨;
   * still in Drafts (or Outbox) → 초안 생성. The notice in the mail history follows its draft.
   */
  recordDraftStates(states: Map<string, { state: "sent"; sentAt: string } | { state: "draft" } | { state: "missing" }>, now: Date) {
    return this.write(() => {
      const time = getKstTimestamp(now);
      let changed = 0;
      for (const [key, value] of states) {
        const row = this.database.prepare("SELECT id, notice_id, state FROM OutlookDraft WHERE draft_key = ?").get(key) as
          { id: number; notice_id: number | null; state: string } | undefined;
        if (!row || row.state === "발송 확인") continue;
        const state = value.state === "sent" ? "발송 확인" : value.state === "missing" ? "초안 삭제됨" : "초안 생성";
        const sentAt = value.state === "sent" ? value.sentAt : null;
        this.database.prepare("UPDATE OutlookDraft SET state = ?, sent_at = ?, checked_at = ? WHERE id = ?")
          .run(state, sentAt, time, row.id);
        if (row.notice_id !== null) {
          this.database.prepare(`
            UPDATE RenewalNotice SET send_status = ?, sent_at = ?
            WHERE id = ? AND send_status IN ('초안 생성', '초안 삭제됨')
          `).run(state, sentAt, row.notice_id);
        }
        if (state !== row.state) changed += 1;
      }
      return changed;
    });
  }

  /** N07: drafts for the mail history page, newest first. */
  draftList() {
    return this.database.prepare(`
      SELECT d.id, d.kind, d.recipient, d.cc, d.subject, d.created_at, d.state, d.sent_at, d.checked_at, d.notice_id,
             t.contract_id, t.term_no, s.name AS product, p.name AS customer
      FROM OutlookDraft d
      LEFT JOIN RenewalNotice n ON n.id = d.notice_id LEFT JOIN ContractTerm t ON t.id = n.term_id
      LEFT JOIN Contract c ON c.id = t.contract_id LEFT JOIN Solution s ON s.id = c.solution_id
      LEFT JOIN Party p ON p.id = c.end_customer_id
      ORDER BY d.created_at DESC, d.id DESC LIMIT 200
    `).all();
  }

  draft(id: number) {
    return this.database.prepare("SELECT id, draft_key AS key, account, state FROM OutlookDraft WHERE id = ?").get(id) as
      { id: number; key: string; account: string; state: string } | undefined;
  }

  recentMailActivity() {
    return this.database.prepare(`
      SELECT n.id, n.notice_type, n.send_status, n.retry_at, n.fail_reason, n.sent_at, n.sent_to,
             a.attempt_no, a.started_at, a.result, a.failure_reason,
             (a.result = '발송 중' AND n.fail_reason = '발송 결과 미확인 · 수동 확인 필요') AS needs_review,
             (n.send_status = '실패' AND (n.sent_at IS NULL OR n.failed_to IS NOT NULL)
              AND a.attempt_no = (SELECT MAX(last.attempt_no) FROM MailAttempt last WHERE last.notice_id = n.id)
              AND NOT EXISTS (SELECT 1 FROM RenewalNotice later
                WHERE later.retry_of_id = COALESCE(n.retry_of_id, n.id) AND later.id > n.id)) AS can_resend
      FROM MailAttempt a JOIN RenewalNotice n ON n.id = a.notice_id
      ORDER BY a.id DESC LIMIT 30
    `).all();
  }

  earliestUnconfirmedDelivery() {
    return (this.database.prepare(`
      SELECT MIN(started_at) AS time FROM MailAttempt WHERE result IN ('접수', '발송 중')
    `).get() as { time: string | null }).time;
  }

  // P04: do not treat a report as a bounce without a matching identifier and an original recipient.
  recordBounce(messageId: string, recipient: string, now: Date): boolean {
    return this.write(() => {
      const row = this.database.prepare(`
        SELECT n.id, n.term_id, t.contract_id
        FROM MailAttempt a JOIN RenewalNotice n ON n.id = a.notice_id JOIN ContractTerm t ON t.id = n.term_id
        WHERE a.internet_message_id = ? AND (a.result IN ('접수', '발송 중') OR a.failure_reason = '메일 반송')
          AND lower(?) IN (lower(n.sent_to), lower(n.sent_cc))
          AND n.send_status IN ('성공', '발송 중', '실패')
          AND (n.fail_reason IS NOT '메일 반송' OR (n.failed_to IS NULL AND lower(n.sent_to) = lower(?)))
      `).get(messageId, recipient, recipient) as { id: number; term_id: number; contract_id: number } | undefined;
      if (!row) return false;
      const time = getKstTimestamp(now);
      this.database.prepare(`
        UPDATE RenewalNotice SET send_status = '실패', fail_reason = '메일 반송', sent_at = COALESCE(sent_at, ?),
          failed_to = CASE WHEN lower(sent_to) = lower(?) THEN sent_to ELSE failed_to END WHERE id = ?
      `).run(time, recipient, row.id);
      this.database.prepare(`
        UPDATE MailAttempt SET result = '실패', failure_reason = '메일 반송', finished_at = COALESCE(finished_at, ?)
        WHERE internet_message_id = ?
      `).run(time, messageId);
      this.addAlert(row.contract_id, row.term_id, row.id, "발송 실패", time);
      return true;
    });
  }

  // P04: retry only the explicitly corrected recipient, without repeating delivery to the old CC.
  reserveResend(id: number, to: string, now: Date, switches: MailSwitches): ClaimedNotice {
    return this.write(() => {
      const source = this.database.prepare(`${selectNotices}
        WHERE n.id = ? AND n.send_status = '실패' AND (n.sent_at IS NULL OR n.failed_to IS NOT NULL)
          AND NOT EXISTS (SELECT 1 FROM RenewalNotice later
                        WHERE later.retry_of_id = COALESCE(n.retry_of_id, n.id) AND later.id > n.id)
      `).get(id) as NoticeRow | undefined;
      // N06: a manual resend also needs the matching switch.
      if (source && switches[noticeChannel(source.notice_type)] === null) {
        throw new Error("이 메일의 자동 발송 스위치가 꺼져 있어 재발송할 수 없습니다. 설정에서 먼저 켜 주세요.");
      }
      if (!source || source.end_at < getKstDate(now) || !isNoticeEligible(snapshot(source))) {
        throw new Error("이 발송 건은 재발송할 수 없습니다. 가장 최근 결과와 회차 상태를 확인해 주세요.");
      }
      const inserted = this.database.prepare(`
        INSERT INTO RenewalNotice (term_id, notice_type, scheduled_date, send_status, sent_to, retry_of_id)
        VALUES (?, ?, ?, '발송 중', ?, ?) RETURNING id
      `).get(source.term_id, source.notice_type, getKstDate(now), to, source.retry_of_id ?? source.id) as { id: number };
      const messageId = this.startAttempt(inserted.id, 1, getKstTimestamp(now));
      return {
        id: inserted.id, termId: source.term_id, contractId: source.contract_id, type: source.notice_type,
        to, cc: null, isDelayed: false, attempt: 1, messageId,
      };
    });
  }
}
