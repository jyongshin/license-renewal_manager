import { getKstTimestamp } from "../../shared/renewal-dates.ts";
import type { ClaimedNotice, DeliveryResult, NoticeStore, ReminderShare } from "./notice-store.ts";
import { mailOff } from "./notice-plan.ts";
import type { MailSwitches } from "./notice-plan.ts";

const intervalMs = 60_000;
type SendNotice = (notice: ClaimedNotice) => Promise<DeliveryResult>;

interface SchedulerOptions {
  send?: SendNotice;
  /** N06: without this option both switches are off and nothing is sent. */
  switches?: () => MailSwitches | Promise<MailSwitches>;
  shareReminders?: (share: ReminderShare) => Promise<DeliveryResult>;
  checkBounces?: (now: Date) => Promise<void>;
  /** N07: look up the result of Outlook drafts (sent / still a draft / deleted). */
  checkDrafts?: (now: Date) => Promise<unknown>;
  onFailure?: () => void;
  onReminder: (count: number) => void;
  onError: (error: unknown) => void;
  now?: () => Date;
}

export class Scheduler {
  private timer?: ReturnType<typeof setInterval>;
  private inFlight?: Promise<void>;
  private startupPending = true;
  private stopped = false;
  private readonly store: NoticeStore;
  private readonly options: SchedulerOptions;
  private readonly now: () => Date;

  lastCheck: string | null = null;
  dueCount = 0;
  lastCheckFailed = false;

  constructor(store: NoticeStore, options: SchedulerOptions) {
    this.store = store;
    this.options = options;
    this.now = options.now ?? (() => new Date());
  }

  start(): void {
    if (this.timer) return;
    this.stopped = false;
    void this.check();
    // P02, P19: check every minute, and also expose check() to the tray.
    this.timer = setInterval(() => void this.check(), intervalMs);
  }

  check(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    if (this.inFlight) return this.inFlight;
    this.lastCheckFailed = false;
    this.inFlight = Promise.resolve()
      .then(() => this.runCheck())
      .catch((error: unknown) => {
        this.lastCheckFailed = true;
        this.options.onError(error);
      })
      .finally(() => {
        this.lastCheck = getKstTimestamp(this.now());
        this.inFlight = undefined;
      });
    return this.inFlight;
  }

  async stop(): Promise<void> {
    this.stopped = true;
    clearInterval(this.timer);
    this.timer = undefined;
    await this.inFlight;
  }

  private async runCheck(): Promise<void> {
    const { send, onReminder, onError, onFailure, shareReminders, checkBounces } = this.options;
    const switches = send && this.options.switches ? await this.options.switches() : mailOff;
    const enabled = switches.customer !== null || switches.internal !== null;
    const scan = this.store.scan(this.now(), this.startupPending ? "startup" : "poll", switches);
    if (enabled) this.startupPending = false;
    if (scan.reminderIds.length) {
      try {
        onReminder(scan.reminderIds.length);
      } catch (error) {
        onError(error);
      }
    }

    if (switches.internal !== null && shareReminders) {
      for (const share of this.store.claimReminderShares(this.now(), switches.internal)) {
        try {
          this.store.completeReminderShare(share, await shareReminders(share), this.now());
        } catch (error) {
          onError(error);
        }
      }
    }

    this.dueCount = 0;
    for (const action of scan.actions) {
      if (action.action !== "send") continue;
      this.dueCount += 1;
      if (!send || !enabled) continue;
      const notice = this.store.claim(action.noticeId, this.now(), action.isDelayed, switches);
      if (!notice) continue;
      try {
        const result = await send(notice);
        if (this.store.complete(notice, result, this.now())) onFailure?.();
      } catch (error) {
        // P04: an unknown delivery result stays locked for manual reconciliation.
        this.lastCheckFailed = true;
        this.store.uncertain(notice, this.now());
        onFailure?.();
        onError(error);
      }
    }
    if (enabled && checkBounces) await checkBounces(this.now());
    // N07: drafts made earlier still get their sent/deleted result even after the switches are turned off.
    if (this.options.checkDrafts) {
      try {
        await this.options.checkDrafts(this.now());
      } catch (error) {
        onError(error);
      }
    }
  }
}
