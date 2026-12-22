import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { app, BrowserWindow, dialog, ipcMain, shell } from "electron";
import { createDemoAutoSender } from "./auto-send.ts";
import { createDemoMailto, demoTemplates, prepareDemoDelivery } from "./mail.ts";
import { listClassicOutlookAccounts, submitToClassicOutlook, verifyClassicOutlookMail } from "./outlook.ts";
import { calculateEndDate, calculateNoticeDates } from "../shared/renewal-dates.ts";

const presentation = process.argv.includes("--presentation");
const profile = join(app.getPath("appData"), presentation ? "LicenseRenewalPresentation" : "LicenseRenewalDemo");
mkdirSync(profile, { recursive: true });
app.setPath("userData", profile);
const outlookScript = join(__dirname, "send-demo-mail.ps1");
const automatic = createDemoAutoSender((mail) => submitToClassicOutlook(mail, outlookScript));
const primary = app.requestSingleInstanceLock();

void app.whenReady().then(async () => {
  if (!primary) {
    app.quit();
    return;
  }
  const window = new BrowserWindow({
    title: presentation ? "라이선스 갱신 관리 · 시연" : "라이선스 갱신 관리 · 메일 데모",
    width: presentation ? 1060 : 740,
    height: 810,
    show: false,
    webPreferences: {
      preload: join(__dirname, "preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (event) => event.preventDefault());
  window.on("close", (event) => {
    if (automatic.getStatus().status === "sending") {
      event.preventDefault();
      return;
    }
    automatic.cancel();
  });

  ipcMain.handle("demo:get-templates", (event) => {
    if (event.sender !== window.webContents) throw new Error("지원하지 않는 요청입니다.");
    return demoTemplates;
  });
  if (presentation) {
    ipcMain.handle("presentation:calculate", (event, start: string, years: number) => {
      if (event.sender !== window.webContents) throw new Error("지원하지 않는 요청입니다.");
      const end = calculateEndDate(start, years);
      return { end, notices: calculateNoticeDates(end, new Set()) };
    });
    await window.loadFile(join(__dirname, "renderer/presentation.html"));
    window.show();
    return;
  }
  ipcMain.handle("demo:open-draft", async (event, address: unknown, type: unknown) => {
    if (event.sender !== window.webContents) throw new Error("지원하지 않는 요청입니다.");
    let uri: string;
    try {
      uri = createDemoMailto(address, type);
    } catch (error) {
      return error instanceof Error ? error.message : "메일 입력값을 확인해 주세요.";
    }
    try {
      await shell.openExternal(uri);
      return null;
    } catch {
      return "메일 앱을 열 수 없습니다. Windows의 기본 메일 앱 설정을 확인해 주세요.";
    }
  });
  ipcMain.handle("demo:auto-status", (event) => {
    if (event.sender !== window.webContents) throw new Error("지원하지 않는 요청입니다.");
    return automatic.getStatus();
  });
  ipcMain.handle("demo:outlook-accounts", (event) => {
    if (event.sender !== window.webContents) throw new Error("지원하지 않는 요청입니다.");
    return listClassicOutlookAccounts(outlookScript);
  });
  ipcMain.handle("demo:cancel-auto", (event) => {
    if (event.sender !== window.webContents) throw new Error("지원하지 않는 요청입니다.");
    return automatic.cancel();
  });
  ipcMain.handle("demo:schedule-auto", async (event, sender: unknown, recipient: unknown, type: unknown) => {
    if (event.sender !== window.webContents) throw new Error("지원하지 않는 요청입니다.");
    try {
      const mail = prepareDemoDelivery(sender, recipient, type);
      const error = await verifyClassicOutlookMail(mail, outlookScript);
      if (error) return { error };
      if (window.isDestroyed()) return { error: "데모가 닫혀 예약을 취소했습니다." };
      return { state: automatic.schedule(mail) };
    } catch (error) {
      return { error: error instanceof Error ? error.message : "자동 발송을 예약하지 못했습니다." };
    }
  });

  await window.loadFile(join(__dirname, "renderer/index.html"));
  window.show();
}).catch((error: unknown) => {
  console.error(error);
  dialog.showErrorBox("메일 데모", "메일 데모를 시작하지 못했습니다.");
  app.quit();
});

app.on("window-all-closed", () => app.quit());
