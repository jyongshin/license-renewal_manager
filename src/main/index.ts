import { join } from "node:path";
import { mkdirSync } from "node:fs";
import Database from "better-sqlite3";
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, Notification, Tray } from "electron";
import { migrateDatabase, needsMigrationBackup } from "./db/migrate.ts";
import { MailService } from "./mail/service.ts";
import { MailSettingsStore } from "./mail/settings.ts";
import { powershellRunner } from "./mail/outlook.ts";
import { mailOff } from "./scheduler/notice-plan.ts";
import { NoticeStore } from "./scheduler/notice-store.ts";
import { Scheduler } from "./scheduler/scheduler.ts";
import { ContractStore } from "./contracts.ts";
import { Backups, ExecutionLock, applyPendingRestore } from "./local-data.ts";
import { readSheet, writeExport } from "./workbook.ts";
import { seedPresentation } from "./seed.ts";
import { getKstDate, getKstTimestamp } from "../shared/renewal-dates.ts";

const startInTray = "--tray-start";
const presentation = process.argv.includes("--sample");
if (presentation) {
  const profile = join(app.getPath("appData"), "LicenseRenewalBusinessPresentation");
  mkdirSync(profile, { recursive: true });
  app.setPath("userData", profile);
}
let window: BrowserWindow | undefined;
let tray: Tray | undefined;
let database: InstanceType<typeof Database> | undefined;
let scheduler: Scheduler | undefined;
let shutdownRequested = false;
let allowQuit = false;
let openRequested = !process.argv.includes(startInTray);
let backupTimer: ReturnType<typeof setInterval> | undefined;

function openWindow(): void {
  openRequested = true;
  if (!window) return;
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}

function loginItem() {
  return {
    path: process.execPath,
    args: process.defaultApp ? [app.getAppPath(), startInTray] : [startInTray],
    name: "LicenseRenewal",
  };
}

function isLoginEnabled(): boolean {
  return process.platform === "win32" && app.getLoginItemSettings(loginItem()).openAtLogin;
}

function createTrayIcon() {
  const size = 16;
  const pixels = Buffer.alloc(size * size * 4);
  for (let y = 1; y < size - 1; y += 1) {
    for (let x = 1; x < size - 1; x += 1) {
      const offset = (y * size + x) * 4;
      const day = (x === 5 || x === 8 || x === 11) && (y === 8 || y === 11);
      pixels.set(day || y === 5 ? [255, 255, 255, 255] : [171, 91, 48, 255], offset);
    }
  }
  return nativeImage.createFromBitmap(pixels, { width: size, height: size });
}

async function start(): Promise<void> {
  const profile = app.getPath("userData");
  const databaseFile = join(profile, "renewal.sqlite");
  const restored = !presentation && applyPendingRestore(profile, databaseFile);
  database = new Database(presentation ? ":memory:" : databaseFile);
  database.pragma("busy_timeout = 5000");
  if (!presentation && needsMigrationBackup(database)) {
    // Data protection: keep the current DB file before a migration changes it.
    const stamp = getKstTimestamp(new Date()).replace(/[: ]/g, "-");
    await database.backup(join(profile, `before-migration-${stamp}.sqlite`));
  }
  migrateDatabase(database, join(__dirname, "db", "migrations"));
  if (restored) {
    // S01, N06: a restored snapshot may contain notices already delivered after the backup; turn both switches off.
    database.prepare(`
      UPDATE AppSetting SET value = json_set(value, '$.customerEnabled', json('false'), '$.internalEnabled', json('false'),
        '$.customerEnabledAt', json('null'), '$.internalEnabledAt', json('null'))
      WHERE key = 'mail.configuration'
    `).run();
  }
  const notices = new NoticeStore(database);
  const contracts = new ContractStore(database, notices);
  const backups = new Backups(database, profile);
  const execution = new ExecutionLock(database);
  if (presentation) seedPresentation(contracts);
  else {
    const backup = () => void backups.now().catch(() => console.error("자동 백업에 실패했습니다."));
    backupTimer = setInterval(backup, 60 * 60_000);
    backup();
  }
  notices.flagInterruptedAttempts(new Date());
  const settings = new MailSettingsStore(database, app.getPath("userData"));
  // N07: Classic Outlook drafts. The demo build keeps file output only.
  const outlook = presentation ? undefined : powershellRunner(join(__dirname, "mail", "outlook-drafts.ps1"));
  const mail = new MailService(settings, notices, app.getPath("userData"), outlook);
  const onFailure = () => {
    if (Notification.isSupported()) {
      new Notification({
        title: "갱신 메일 발송 확인 필요",
        body: "프로그램의 최근 발송 이력에서 결과를 확인해 주세요.",
      }).show();
    }
  };
  scheduler = new Scheduler(notices, {
    switches: () => presentation ? mailOff : mail.loadForCheck(),
    send: (notice) => mail.sendNotice(notice),
    shareReminders: (share) => mail.sendReminderShare(share),
    checkBounces: async (now) => {
      try {
        if (await mail.checkBounces(now)) onFailure();
      } catch {
        throw new Error("Exchange 반송 확인에 실패했습니다.");
      }
    },
    onFailure,
    checkDrafts: outlook ? (now) => mail.checkDrafts(now) : undefined,
    onReminder: (count) => {
      if (Notification.isSupported()) {
        new Notification({
          title: "D-15 리마인드 사전 알림",
          body: `응답 확인이 필요한 계약이 ${count}건 있습니다.`,
        }).show();
      }
    },
    onError: (error) => console.error("발송 확인 중 오류", error),
  });

  window = new BrowserWindow({
    title: presentation ? "라이선스 갱신 관리 · 시연" : "라이선스 갱신 관리",
    width: 1280,
    height: 860,
    minWidth: 900,
    minHeight: 630,
    show: false,
    webPreferences: {
      preload: join(__dirname, "../preload/index.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  // P19: closing the window leaves the scheduler and tray running.
  window.on("close", (event) => {
    if (!allowQuit) {
      event.preventDefault();
      window?.hide();
    }
  });
  window.on("closed", () => { window = undefined; });
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (event) => event.preventDefault());

  const assertUnlocked = () => {
    if (execution.enabled && execution.locked) throw new Error("프로그램 잠금을 해제해 주세요.");
  };
  const actions = {
    snapshot: () => {
      const today = getKstDate(new Date());
      return {
        presentation, today, contracts: contracts.list(), holidays: contracts.holidays(),
        alerts: contracts.alerts(), history: contracts.mailHistory(), catalog: contracts.catalog(),
        tasks: contracts.todayTasks(today), salesReps: contracts.salesReps(),
        backupFolder: backups.folder, lockEnabled: execution.enabled,
      };
    },
    detail: contracts.detail.bind(contracts),
    preview: contracts.preview.bind(contracts),
    register: contracts.register.bind(contracts),
    edit: contracts.edit.bind(contracts),
    addLicense: contracts.addLicense.bind(contracts),
    recordResponse: contracts.recordResponse.bind(contracts),
    recordProgress: (id: number, input: Parameters<typeof contracts.recordProgress>[1]) => contracts.recordProgress(id, input),
    excludeReminder: contracts.excludeReminder.bind(contracts),
    renew: contracts.renew.bind(contracts),
    close: contracts.close.bind(contracts),
    revive: contracts.revive.bind(contracts),
    changeHoliday: contracts.changeHoliday.bind(contracts),
    resolveAlert: contracts.resolveAlert.bind(contracts),
    saveCatalog: contracts.saveCatalog.bind(contracts),
    // N03: marketplace Excel import. Preview changes nothing; apply saves everything in one transaction.
    importPreview: contracts.importPreview.bind(contracts),
    importApply: contracts.importApply.bind(contracts),
    openWorkbook: async () => {
      const file = await dialog.showOpenDialog(window!, { filters: [{ name: "Excel", extensions: ["xlsx"] }], properties: ["openFile"] });
      if (file.canceled) return null;
      const sheet = await readSheet(file.filePaths[0]);
      return { sheet, ...contracts.importMapping(sheet.headers) };
    },
    // N05: monthly report and the full Excel export.
    monthlyReport: (month: string) => contracts.monthlyReport(month),
    // N04: 갱신 준비 자료 (read-only; no customer notice draft for now).
    preparation: (id: number, termId?: number | null) => contracts.preparation(id, termId),
    exportAll: async () => {
      const file = await dialog.showSaveDialog(window!, {
        defaultPath: `갱신관리_전체_내보내기_${getKstDate(new Date())}.xlsx`, filters: [{ name: "Excel", extensions: ["xlsx"] }],
      });
      if (file.canceled || !file.filePath) return null;
      await writeExport(file.filePath, contracts.exportData() as Parameters<typeof writeExport>[1]);
      return file.filePath;
    },
    chooseBackupFolder: async () => {
      if (presentation) throw new Error("백업은 운영 프로그램에서 사용할 수 있습니다.");
      const folder = await dialog.showOpenDialog(window!, { properties: ["openDirectory", "createDirectory"] });
      if (!folder.canceled) backups.folder = folder.filePaths[0];
      return backups.folder;
    },
    backup: () => presentation ? null : backups.now(),
    restore: async () => {
      if (presentation) throw new Error("복원은 운영 프로그램에서 사용할 수 있습니다.");
      const chosen = await dialog.showOpenDialog(window!, { filters: [{ name: "SQLite", extensions: ["sqlite", "db"] }], properties: ["openFile"] });
      if (chosen.canceled) return false;
      const confirm = await dialog.showMessageBox(window!, {
        type: "question", buttons: ["취소", "복원"], defaultId: 0, cancelId: 0,
        message: "백업으로 복원하고 프로그램을 다시 실행할까요?",
        detail: "현재 데이터베이스는 별도의 파일로 먼저 보관합니다.",
      });
      if (confirm.response !== 1) return false;
      await scheduler?.stop();
      try {
        await backups.stageRestore(chosen.filePaths[0]);
      } catch (error) {
        scheduler?.start();
        throw error;
      }
      app.relaunch();
      app.quit();
      return true;
    },
    setPassword: execution.setPassword.bind(execution),
    disablePassword: execution.disable.bind(execution),
  };
  ipcMain.handle("workspace:run", (event, key: string, args: unknown[]) => {
    if (event.sender !== window?.webContents || !Object.hasOwn(actions, key) || !Array.isArray(args)) {
      throw new Error("지원하지 않는 요청입니다.");
    }
    assertUnlocked();
    return (actions[key as keyof typeof actions] as (...values: unknown[]) => unknown)(...args);
  });
  ipcMain.handle("workspace:lock", (event, action: "state" | "unlock" | "recover", value?: string, password?: string) => {
    if (event.sender !== window?.webContents) throw new Error("지원하지 않는 요청입니다.");
    if (action === "unlock") return execution.unlock(value ?? "");
    if (action === "recover") return execution.recover(value ?? "", password ?? "");
    return execution.enabled && execution.locked;
  });

  ipcMain.handle("settings:get-status", (event) => {
    if (event.sender !== window?.webContents) throw new Error("지원하지 않는 요청입니다.");
    return {
      autoStart: !presentation && isLoginEnabled(),
      autoStartAvailable: !presentation && process.platform === "win32",
      lastCheck: scheduler?.lastCheck ?? null,
      checkFailed: scheduler?.lastCheckFailed ?? false,
      dueCount: scheduler?.dueCount ?? 0,
    };
  });
  ipcMain.handle("settings:set-auto-start", (event, enabled: unknown) => {
    if (event.sender !== window?.webContents || presentation || typeof enabled !== "boolean" || process.platform !== "win32") {
      throw new Error("지원하지 않는 자동 실행 설정입니다.");
    }
    assertUnlocked();
    // P19: a Windows login starts the app silently in the tray.
    app.setLoginItemSettings({ ...loginItem(), openAtLogin: enabled });
    return isLoginEnabled();
  });
  ipcMain.handle("mail:get", (event) => {
    if (event.sender !== window?.webContents) throw new Error("지원하지 않는 요청입니다.");
    assertUnlocked();
    return settings.publicSettings();
  });
  ipcMain.handle("mail:save", async (event, values: unknown, password: unknown) => {
    if (event.sender !== window?.webContents) throw new Error("지원하지 않는 요청입니다.");
    assertUnlocked();
    const input = (values ?? {}) as { mode?: string; customerEnabled?: unknown; internalEnabled?: unknown };
    if (presentation && (input.mode !== "file" || input.customerEnabled === true || input.internalEnabled === true)) {
      throw new Error("시연판에서는 파일 출력만 사용할 수 있고 자동 발송을 켤 수 없습니다.");
    }
    // N06: the compliance confirmation dialog was removed at the user's request (2026-12-22).
    await settings.save(values, password);
    return settings.publicSettings();
  });
  ipcMain.handle("mail:test", async (event, recipient: unknown) => {
    if (event.sender !== window?.webContents) throw new Error("지원하지 않는 요청입니다.");
    assertUnlocked();
    return mail.testMail(recipient);
  });
  ipcMain.handle("mail:activity", (event) => {
    if (event.sender !== window?.webContents) throw new Error("지원하지 않는 요청입니다.");
    assertUnlocked();
    return notices.recentMailActivity();
  });
  ipcMain.handle("mail:resend", async (event, id: unknown, recipient: unknown) => {
    if (event.sender !== window?.webContents) throw new Error("지원하지 않는 요청입니다.");
    assertUnlocked();
    const result = await mail.resend(id, recipient);
    if (result.status === "failed") onFailure();
    return result;
  });
  // N07: Outlook drafts — list, check Sent Items now, and open one in an Outlook window.
  ipcMain.handle("mail:drafts", (event) => {
    if (event.sender !== window?.webContents) throw new Error("지원하지 않는 요청입니다.");
    assertUnlocked();
    return notices.draftList();
  });
  ipcMain.handle("mail:check-drafts", async (event) => {
    if (event.sender !== window?.webContents) throw new Error("지원하지 않는 요청입니다.");
    assertUnlocked();
    return mail.checkDrafts(new Date(), true);
  });
  ipcMain.handle("mail:open-draft", async (event, id: unknown) => {
    if (event.sender !== window?.webContents) throw new Error("지원하지 않는 요청입니다.");
    assertUnlocked();
    await mail.openDraft(id);
  });
  ipcMain.handle("mail:review", (event, id: unknown, didSend: unknown) => {
    if (event.sender !== window?.webContents || typeof id !== "number" || typeof didSend !== "boolean") {
      throw new Error("발송 확인 요청이 올바르지 않습니다.");
    }
    assertUnlocked();
    notices.resolveUncertain(id, didSend, new Date());
  });

  tray = new Tray(createTrayIcon());
  tray.setToolTip("라이선스 갱신 관리");
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: "열기", click: openWindow },
    { label: "지금 발송 확인", click: () => void scheduler?.check() },
    { label: "완전 종료", click: () => app.quit() },
  ]));
  tray.on("double-click", openWindow);
  await window.loadFile(join(__dirname, "../renderer/index.html"));
  if (openRequested) openWindow();
  scheduler.start();
}

// P19: one app instance owns the tray and the scheduler.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", (_event, commandLine) => {
    if (!commandLine.includes(startInTray)) openWindow();
  });
  app.on("activate", openWindow);
  app.on("window-all-closed", () => { /* Explicit quit is available from the tray. */ });
  app.on("before-quit", (event) => {
    if (allowQuit || !scheduler) return;
    event.preventDefault();
    if (shutdownRequested) return;
    shutdownRequested = true;
    void scheduler.stop().finally(() => {
      allowQuit = true;
      app.quit();
    });
  });
  app.on("will-quit", () => {
    clearInterval(backupTimer);
    tray?.destroy();
    database?.close();
  });
  void app.whenReady().then(() => {
    if (process.platform === "win32") {
      app.setAppUserModelId(app.isPackaged ? `com.example.licenserenewal${presentation ? ".demo" : ""}` : process.execPath);
    }
    return start();
  }).catch((error: unknown) => {
    console.error(error);
    dialog.showErrorBox("라이선스 갱신 관리", "프로그램을 시작하지 못했습니다. 실행 로그를 확인해 주세요.");
    app.quit();
  });
}
