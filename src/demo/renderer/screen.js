const form = document.querySelector("#draft-form");
const sender = document.querySelector("#sender");
const recipient = document.querySelector("#recipient");
const noticeType = document.querySelector("#notice-type");
const button = document.querySelector("#open-draft");
const automatic = document.querySelector("#schedule-auto");
const cancel = document.querySelector("#cancel-auto");
const findAccounts = document.querySelector("#find-accounts");
const outlookAccount = document.querySelector("#outlook-account");
const accountStatus = document.querySelector("#account-status");
const status = document.querySelector("#status");
const autoStatus = document.querySelector("#auto-status");
const countdown = document.querySelector("#countdown");
const previewSender = document.querySelector("#preview-sender");
const previewRecipient = document.querySelector("#preview-recipient");
const previewTime = document.querySelector("#preview-time");
const previewSubject = document.querySelector("#preview-subject");
const previewBody = document.querySelector("#preview-body");
let templates = [];
let currentState = { status: "idle" };
let requesting = false;

const messages = {
  idle: "1분 동안 이 창을 열어 두세요. 창을 닫으면 대기 중인 예약이 취소됩니다.",
  scheduled: "자동 발송을 예약했습니다.",
  sending: "Classic Outlook에 발송을 요청하고 있습니다.",
  submitted: "Classic Outlook에 발송을 요청했습니다. Outlook의 보낸 편지함에서 확인하세요.",
  cancelled: "자동 발송 예약을 취소했습니다.",
  failed: "발송하지 못했습니다.",
  uncertain: "Outlook의 발송 결과를 확인할 수 없습니다. 보낸 편지함과 보낼 편지함을 확인하세요.",
};

function updateAutoState(state = currentState) {
  currentState = state;
  const scheduled = state.status === "scheduled";
  const busy = scheduled || state.status === "sending" || requesting;
  sender.disabled = busy;
  recipient.disabled = busy;
  noticeType.disabled = busy || !templates.length;
  button.disabled = busy || !templates.length;
  automatic.disabled = busy || !templates.length || state.status === "uncertain";
  cancel.hidden = !scheduled;
  cancel.disabled = requesting;
  findAccounts.disabled = busy;
  outlookAccount.disabled = busy;
  autoStatus.textContent = state.message ?? messages[state.status];
  countdown.textContent = scheduled
    ? `${state.sender} → ${state.recipient} · ${Math.max(0, Math.ceil((state.dueAt - Date.now()) / 1_000))}초 남음`
    : "";
}

function updatePreview() {
  const template = templates.find(({ type }) => type === noticeType.value);
  previewSender.textContent = sender.value.trim() || "내 회사 이메일을 입력하세요";
  previewRecipient.textContent = recipient.value.trim() || "받는 사람 이메일을 입력하세요";
  if (!template) return;
  previewTime.textContent = template.scheduledAt;
  previewSubject.textContent = template.subject;
  previewBody.textContent = template.body;
}

sender.addEventListener("input", () => {
  if (outlookAccount.value !== sender.value.trim()) outlookAccount.value = "";
  updatePreview();
});
recipient.addEventListener("input", updatePreview);
noticeType.addEventListener("change", updatePreview);
outlookAccount.addEventListener("change", () => {
  if (!outlookAccount.value) return;
  sender.value = outlookAccount.value;
  accountStatus.textContent = "";
  updatePreview();
});

findAccounts.addEventListener("click", async () => {
  requesting = true;
  outlookAccount.hidden = true;
  outlookAccount.replaceChildren();
  accountStatus.textContent = "Classic Outlook 계정을 확인하고 있습니다.";
  updateAutoState();
  try {
    const { addresses, error } = await window.mailDemo.getOutlookAccounts();
    if (error) {
      accountStatus.textContent = error;
    } else if (!addresses.length) {
      accountStatus.textContent = "Classic Outlook에 등록된 메일 주소가 없습니다. Outlook의 계정 설정을 확인해 주세요.";
    } else {
      outlookAccount.add(new Option("내 회사 계정 선택", ""));
      const unique = new Map(addresses.map((address) => [address.toLowerCase(), address]));
      for (const address of unique.values()) outlookAccount.add(new Option(address, address));
      outlookAccount.hidden = false;
      accountStatus.textContent = "보내는 사람으로 사용할 본인 회사 주소를 선택해 주세요.";
    }
  } catch {
    accountStatus.textContent = "Outlook 계정 목록을 읽지 못했습니다.";
  } finally {
    requesting = false;
    updateAutoState();
    if (!outlookAccount.hidden) outlookAccount.focus();
  }
});

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const isDraft = event.submitter?.value === "draft";
  if ((isDraft ? button : automatic).disabled) return;
  const from = sender.value;
  const address = recipient.value;
  const type = noticeType.value;
  requesting = true;
  status.textContent = "";
  updateAutoState();
  try {
    if (isDraft) {
      const error = await window.mailDemo.openDraft(address, type);
      status.textContent = error ?? "메일 작성 창에서 보내는 사람과 받는 사람을 확인하세요.";
    } else {
      status.textContent = "Classic Outlook에서 발신 계정과 수신 주소를 확인하고 있습니다.";
      const result = await window.mailDemo.scheduleAuto(from, address, type);
      if (result.state) updateAutoState(result.state);
      status.textContent = result.error ?? "";
    }
  } catch {
    status.textContent = "테스트 메일 요청을 처리하지 못했습니다.";
  } finally {
    requesting = false;
    updateAutoState();
  }
});

cancel.addEventListener("click", async () => {
  requesting = true;
  updateAutoState();
  try {
    updateAutoState(await window.mailDemo.cancelAuto());
  } catch {
    status.textContent = "예약 취소를 확인하지 못했습니다.";
  } finally {
    requesting = false;
    updateAutoState();
  }
});

window.mailDemo.getTemplates().then((items) => {
  templates = items;
  for (const { type } of templates) {
    noticeType.add(new Option(type, type));
  }
  updatePreview();
  updateAutoState();
  setInterval(async () => {
    if (requesting || !["scheduled", "sending"].includes(currentState.status)) return;
    try {
      const state = await window.mailDemo.getAutoStatus();
      if (!requesting) updateAutoState(state);
    } catch {
      status.textContent = "자동 발송 상태를 확인하지 못했습니다.";
    }
  }, 500);
}).catch(() => {
  status.textContent = "메일 미리보기를 불러오지 못했습니다.";
});
