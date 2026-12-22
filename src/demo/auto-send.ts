import type { prepareDemoDelivery } from "./mail.ts";

export const demoDelayMs = 60_000;
export type DemoMail = ReturnType<typeof prepareDemoDelivery>;
export type OutlookResult = { status: "submitted" | "failed" | "uncertain"; message?: string };
type SendStatus = "idle" | "scheduled" | "sending" | "cancelled" | OutlookResult["status"];
interface State {
  status: SendStatus;
  sender?: string;
  recipient?: string;
  dueAt?: number;
  message?: string;
}

export function createDemoAutoSender(
  send: (mail: DemoMail) => Promise<OutlookResult>,
  clock = { now: () => Date.now(), after: setTimeout, clear: clearTimeout },
) {
  let state: State = { status: "idle" };
  let timer: ReturnType<typeof setTimeout> | undefined;

  async function deliver(mail: DemoMail) {
    if (state.status !== "scheduled") return;
    timer = undefined;
    state = { status: "sending", recipient: mail.recipient };
    try {
      const result = await send(mail);
      state = { ...result, recipient: mail.recipient };
    } catch {
      state = { status: "uncertain", recipient: mail.recipient };
    }
  }

  return {
    getStatus: () => state,
    schedule(mail: DemoMail): State {
      if (state.status === "scheduled" || state.status === "sending") {
        throw new Error("이미 예약되었거나 발송 중입니다.");
      }
      if (state.status === "uncertain") {
        throw new Error("Outlook에서 이전 발송 결과를 확인한 뒤 데모를 다시 열어 주세요.");
      }
      state = { status: "scheduled", sender: mail.sender, recipient: mail.recipient, dueAt: clock.now() + demoDelayMs };
      timer = clock.after(() => void deliver(mail), demoDelayMs);
      return state;
    },
    cancel(): State {
      if (state.status === "scheduled") {
        clock.clear(timer);
        timer = undefined;
        state = { status: "cancelled" };
      }
      return state;
    },
  };
}
