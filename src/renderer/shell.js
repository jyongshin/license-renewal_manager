const autoStart = document.querySelector("#auto-start");
const lastCheck = document.querySelector("#last-check");
const dueCount = document.querySelector("#due-count");
const checkError = document.querySelector("#check-error");
const error = document.querySelector("#error");
let updating = false;

async function refresh() {
  if (updating) return;
  try {
    const status = await window.renewalSettings.getStatus();
    if (!updating) {
      autoStart.checked = status.autoStart;
      autoStart.disabled = !status.autoStartAvailable;
    }
    lastCheck.textContent = status.lastCheck ?? "확인 대기";
    dueCount.textContent = `${status.dueCount}건`;
    checkError.textContent = status.checkFailed ? "발송 확인 중 오류가 발생했습니다." : "";
  } catch {
    checkError.textContent = "프로그램 상태를 확인할 수 없습니다.";
  }
}

autoStart.addEventListener("change", async () => {
  updating = true;
  autoStart.disabled = true;
  try {
    const requested = autoStart.checked;
    autoStart.checked = await window.renewalSettings.setAutoStart(requested);
    error.textContent = requested === autoStart.checked ? "" : "자동 실행 설정이 적용되지 않았습니다.";
  } catch {
    error.textContent = "자동 실행 설정을 변경할 수 없습니다.";
  } finally {
    updating = false;
    await refresh();
  }
});

void refresh();
setInterval(refresh, 3_000);
