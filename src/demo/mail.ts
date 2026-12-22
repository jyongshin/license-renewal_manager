import { calculateEndDate, calculateNoticeDates } from "../shared/renewal-dates.ts";
import type { NoticeType } from "../shared/renewal-dates.ts";

const startDate = "2026-01-01";
const endDate = calculateEndDate(startDate, 1);
const noticeDates = calculateNoticeDates(endDate, new Set());
const messages: Record<NoticeType, string> = {
  "D-30 안내": "아래 라이선스의 갱신일이 다가옵니다. 갱신 여부를 알려 주세요.",
  "D-15 리마인드": "아래 라이선스의 갱신 여부를 아직 확인하지 못했습니다. 확인 후 회신해 주세요.",
  "D-10 알림": "아래 계약의 응답이 미확인입니다. 담당 영업자는 갱신 여부를 확인해 주세요.",
};

export const demoTemplates = (Object.keys(messages) as NoticeType[]).map((type) => ({
  type,
  scheduledAt: `${noticeDates[type]} 오전 10시 KST`,
  subject: `[데모] ${type} · 예시 솔루션`,
  body: [
    "테스트 메일입니다. 아래 내용은 가상 계약입니다.",
    "",
    messages[type],
    "",
    "고객사  예시 고객사",
    "제품  예시 솔루션",
    "수량  5개",
    `라이선스 기간  ${startDate} ~ ${endDate}`,
  ].join("\r\n"),
}));

const emailPattern = /^[a-z0-9_+-]+(?:\.[a-z0-9_+-]+)*@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i;

function singleAddress(value: unknown, error: string): string {
  if (typeof value === "string" && !/[\r\n]/.test(value)) {
    const address = value.trim();
    if (address.length <= 254 && emailPattern.test(address)) return address;
  }
  throw new Error(error);
}

export function prepareDemoMail(address: unknown, type: unknown) {
  // P05: the demo accepts one To address.
  const recipient = singleAddress(address, "받는 사람의 이메일 주소 한 개를 입력해 주세요.");
  const template = demoTemplates.find((candidate) => candidate.type === type);
  if (!template) throw new Error("테스트할 메일 유형을 선택해 주세요.");

  return { recipient, subject: template.subject, body: template.body };
}

export function prepareDemoDelivery(sender: unknown, recipient: unknown, type: unknown) {
  const senderAddress = singleAddress(sender, "발신에 사용할 본인 회사 이메일 주소를 입력해 주세요.");
  return { sender: senderAddress, ...prepareDemoMail(recipient, type) };
}

export function createDemoMailto(address: unknown, type: unknown): string {
  const { recipient, subject, body } = prepareDemoMail(address, type);
  const to = encodeURIComponent(recipient).replace("%40", "@");
  return `mailto:${to}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}
