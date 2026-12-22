import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { ClaimedNotice, NoticeStore, ReminderShare } from "../scheduler/notice-store.ts";
import { readExchangeBounces } from "./bounces.ts";
import { mailOff } from "../scheduler/notice-plan.ts";
import type { MailSwitches } from "../scheduler/notice-plan.ts";
import type { MailSettings, MailSettingsStore } from "./settings.ts";
import { isEmail } from "./address.ts";
import { switchesOf } from "./switches.ts";
import { transportFor } from "./transport.ts";
import type { MailTransport } from "./transport.ts";
import { draftStates, outlookMessages, type OutlookRunner } from "./outlook.ts";

function testMessageId() {
  return `<${randomUUID()}@license-renewal.local>`;
}

export class MailService {
  private readonly settings: MailSettingsStore;
  private readonly notices: NoticeStore;
  private readonly directory: string;
  private active?: { settings: MailSettings; password: string; transport: MailTransport };
  private bounceCheckAt = 0;
  private draftCheckAt = 0;
  private readonly outlook?: OutlookRunner;

  constructor(settings: MailSettingsStore, notices: NoticeStore, profile: string, outlook?: OutlookRunner) {
    this.settings = settings;
    this.notices = notices;
    this.directory = join(profile, "mail-output");
    this.outlook = outlook;
  }

  private transport(settings: MailSettings, password: string) {
    return transportFor(settings, password, this.directory, this.outlook);
  }

  /**
   * N07: look in Outlook for drafts the program made, at most every 5 minutes (or now when asked).
   * This runs even with both switches off, so drafts made earlier still get their result. Outlook is not started.
   */
  async checkDrafts(now: Date, force = false): Promise<number> {
    if (!this.outlook || (!force && this.draftCheckAt > now.getTime())) return 0;
    this.draftCheckAt = now.getTime() + 5 * 60_000;
    const drafts = this.notices.draftsToCheck(now);
    if (!drafts.length) return 0;
    let changed = 0;
    const byAccount = new Map<string, string[]>();
    for (const draft of drafts) byAccount.set(draft.account, [...(byAccount.get(draft.account) ?? []), draft.key]);
    for (const [account, keys] of byAccount) {
      const states = await draftStates(this.outlook, account, keys);
      if (states) changed += this.notices.recordDraftStates(states, now);
    }
    return changed;
  }

  // N07: open the draft in an Outlook window so the administrator can review it and press Send.
  async openDraft(id: unknown) {
    if (!this.outlook || typeof id !== "number" || !Number.isSafeInteger(id)) throw new Error("열 초안을 선택해 주세요.");
    const draft = this.notices.draft(id);
    if (!draft) throw new Error("초안을 찾을 수 없습니다.");
    const output = await this.outlook({ action: "open", account: draft.account, key: draft.key });
    if (output === "OPENED") return;
    if (output === "SENT" || output === "MISSING") await this.checkDrafts(new Date(), true);
    throw new Error(outlookMessages[output] ?? "Outlook에서 초안을 열지 못했습니다. Classic Outlook을 확인해 주세요.");
  }

  // N06: report which switches are on. With both off no credentials are read and nothing is sent.
  async loadForCheck(): Promise<MailSwitches> {
    this.active = undefined;
    const current = switchesOf(this.settings.publicSettings());
    if (current.customer === null && current.internal === null) return mailOff;
    const { settings, password } = await this.settings.credentials();
    this.active = { settings, password, transport: this.transport(settings, password) };
    return switchesOf(settings);
  }

  private activeMail() {
    if (!this.active) throw new Error("자동 발송 설정을 읽을 수 없습니다.");
    return this.active;
  }

  // P05, P07, P09, P11: the claimed envelope keeps To/CC independent of the contract summary.
  sendNotice(notice: ClaimedNotice) {
    const { settings, transport } = this.activeMail();
    return this.deliverNotice(notice, settings, transport);
  }

  private deliverNotice(notice: ClaimedNotice, settings: MailSettings, transport: MailTransport) {
    const details = this.notices.mailDetails(notice.termId);
    if (!details) return Promise.resolve({ status: "failed" as const, reason: "해당 계약 회차를 찾지 못했습니다." });
    const intro = notice.type === "D-30 안내" ? "라이선스 갱신 예정입니다. 갱신 여부를 알려 주세요."
      : notice.type === "D-15 리마인드" ? "아직 갱신 여부가 확인되지 않았습니다. 확인 후 회신해 주세요."
        : "담당 영업자께 안내드립니다. 해당 계약의 갱신 여부를 확인해 주세요.";
    return transport.send({
      from: settings.from || "license-renewal@local.example", to: notice.to, cc: notice.cc,
      messageId: notice.messageId, subject: `[${notice.type}] ${details.product} · ${details.customer}`,
      text: [
        intro, "", `고객사: ${details.customer}`, `제품: ${details.product}`, `대표 계정: ${details.account}`,
        `수량: ${details.quantity}개`, `라이선스 기간: ${details.startDate} ~ ${details.endDate}`,
      ].join("\n"),
    });
  }

  async resend(id: unknown, address: unknown) {
    const to = typeof address === "string" ? address.trim() : "";
    if (typeof id !== "number" || !Number.isSafeInteger(id) || !isEmail(to)) {
      throw new Error("재발송할 건과 수정한 받는 사람 주소를 확인해 주세요.");
    }
    const { settings, password } = await this.settings.credentials();
    const transport = this.transport(settings, password);
    const notice = this.notices.reserveResend(id, to, new Date(), switchesOf(settings));
    try {
      const result = await this.deliverNotice(notice, settings, transport);
      this.notices.complete(notice, result, new Date());
      return result;
    } catch (error) {
      this.notices.uncertain(notice, new Date());
      throw error;
    }
  }

  // P10: share the pending reminders privately with the associated salesperson.
  sendReminderShare(share: ReminderShare) {
    const { settings, transport } = this.activeMail();
    return transport.send({
      from: settings.from || "license-renewal@local.example", to: share.to, cc: null, messageId: testMessageId(),
      subject: `[사전 공유] D-15 리마인드 예정 ${share.entries.length}건`,
      text: [
        "리마인드 발송 전에 아래 계약의 갱신 여부를 관리자에게 전달해 주세요.", "",
        ...share.entries.map((entry) => `${entry.customer} · ${entry.product} · ${entry.scheduledDate} 10:00 KST`),
      ].join("\n"),
    });
  }

  async testMail(address: unknown) {
    const to = typeof address === "string" ? address.trim() : "";
    if (!isEmail(to)) throw new Error("테스트 메일을 받을 주소 한 개를 입력해 주세요.");
    const { settings, password } = await this.settings.credentials();
    const transport = this.transport(settings, password);
    return transport.send({
      from: settings.from || "license-renewal@local.example", to, cc: null, messageId: testMessageId(),
      subject: "[테스트] 라이선스 갱신 관리",
      text: "메일 설정을 확인하기 위한 테스트 메시지입니다. 실제 계약 정보가 들어 있지 않습니다.",
    });
  }

  async checkBounces(now: Date): Promise<number> {
    const { settings, password } = this.activeMail();
    if (settings.mode === "file" || !settings.ewsUrl || this.bounceCheckAt > now.getTime()) return 0;
    this.bounceCheckAt = now.getTime() + 5 * 60_000;
    const oldest = this.notices.earliestUnconfirmedDelivery();
    if (!oldest) return 0;
    const since = new Date(`${oldest.replace(" ", "T")}+09:00`);
    let count = 0;
    await readExchangeBounces(settings, password, since, (bounce) => {
      if (this.notices.recordBounce(bounce.messageId, bounce.recipient, now)) count += 1;
    });
    return count;
  }
}
