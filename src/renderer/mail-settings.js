const settingsForm = document.querySelector("#mail-settings");
const testForm = document.querySelector("#mail-test");
const mailStatus = document.querySelector("#mail-status");
const activity = document.querySelector("#mail-activity");
const resendForm = document.querySelector("#mail-resend");
const resendStatus = document.querySelector("#resend-status");
const fields = settingsForm.elements;
let resendId = null;

function showMode() {
  const mode = fields.namedItem("mode").value;
  for (const [id, visible] of [
    ["file-fields", mode === "file"],
    ["smtp-fields", mode === "smtp"],
    ["account-fields", mode !== "file"],
    ["ews-fields", mode !== "file"],
  ]) {
    const group = document.querySelector(`#${id}`);
    group.hidden = !visible;
    group.disabled = !visible;
  }
}

function displaySettings(settings) {
  for (const name of ["mode", "from", "directory", "host", "port", "tls", "user", "ewsUrl", "ewsAuth"]) {
    fields.namedItem(name).value = settings[name];
  }
  fields.namedItem("enabled").checked = settings.enabled;
  fields.namedItem("directory").placeholder = settings.defaultDirectory;
  fields.namedItem("password").value = "";
  fields.namedItem("password").placeholder = settings.hasPassword ? "기존 비밀번호 사용" : "";
  showMode();
}

fields.namedItem("mode").addEventListener("change", showMode);
settingsForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = event.submitter ?? settingsForm.querySelector("button[type=submit]");
  button.disabled = true;
  try {
    const values = Object.fromEntries(new FormData(settingsForm));
    const { password = "", ...settings } = values;
    settings.enabled = fields.namedItem("enabled").checked;
    const updated = await window.renewalSettings.saveMail(settings, password);
    displaySettings(updated);
    mailStatus.textContent = "메일 설정을 저장했습니다.";
  } catch (error) {
    mailStatus.textContent = error.message;
  } finally {
    button.disabled = false;
  }
});

testForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = event.submitter ?? testForm.querySelector("button[type=submit]");
  button.disabled = true;
  try {
    const result = await window.renewalSettings.testMail(new FormData(testForm).get("recipient"));
    mailStatus.textContent = result.status === "accepted"
      ? result.path ? `메일 파일을 저장했습니다. ${result.path}` : "메일 서버가 테스트 메일을 접수했습니다."
      : result.reason;
  } catch (error) {
    mailStatus.textContent = error.message;
  } finally {
    button.disabled = false;
  }
});

async function refreshActivity() {
  try {
    const rows = await window.renewalSettings.getMailActivity();
    const items = rows.map((row) => {
      const item = document.createElement("li");
      const reason = row.failure_reason || (row.result === "발송 중" ? row.fail_reason : "");
      item.textContent = `${row.started_at} · ${row.notice_type} · ${row.attempt_no}차 ${row.result}` +
        (reason ? ` · ${reason}` : "") +
        (row.retry_at ? ` · 다음 시도 ${row.retry_at} KST` : "");
      if (row.can_resend) {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = "수신 주소 수정";
        button.addEventListener("click", () => {
          resendId = row.id;
          resendForm.hidden = false;
          resendStatus.textContent = "";
          const input = resendForm.elements.namedItem("recipient");
          input.value = row.sent_to ?? "";
          input.focus();
        });
        item.append(" ", button);
      }
      if (row.needs_review) {
        for (const [label, didSend] of [["발송 확인", true], ["미발송 확인", false]]) {
          const button = document.createElement("button");
          button.type = "button";
          button.textContent = label;
          button.addEventListener("click", async () => {
            if (!window.confirm(`Outlook 또는 메일 서버에서 결과를 확인했습니까? ${label}으로 기록합니다.`)) return;
            try {
              await window.renewalSettings.reviewMail(row.id, didSend);
              await refreshActivity();
            } catch (error) {
              mailStatus.textContent = error.message;
            }
          });
          item.append(" ", button);
        }
      }
      return item;
    });
    activity.replaceChildren(...items);
  } catch {
    activity.textContent = "발송 이력을 읽을 수 없습니다.";
  }
}

resendForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = event.submitter ?? resendForm.querySelector("button[type=submit]");
  button.disabled = true;
  try {
    const address = new FormData(resendForm).get("recipient");
    const result = await window.renewalSettings.resendMail(resendId, address);
    resendStatus.textContent = result.status === "accepted"
      ? result.path ? `메일 파일을 저장했습니다. ${result.path}` : "메일 서버가 재발송 메일을 접수했습니다."
      : result.reason;
    await refreshActivity();
  } catch (error) {
    resendStatus.textContent = error.message;
  } finally {
    button.disabled = false;
  }
});

window.renewalSettings.getMail().then(displaySettings).catch(() => {
  mailStatus.textContent = "메일 설정을 읽을 수 없습니다.";
});
void refreshActivity();
setInterval(refreshActivity, 5_000);
