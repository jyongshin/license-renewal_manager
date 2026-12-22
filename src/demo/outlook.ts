import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { DemoMail, OutlookResult } from "./auto-send.ts";

const errors: Record<string, string> = {
  OUTLOOK_UNAVAILABLE: "Classic Outlook을 열 수 없습니다. Classic Outlook에 회사 계정을 등록해 주세요.",
  ACCOUNT_MISMATCH: "입력한 주소를 발신 계정 하나로 확인할 수 없습니다. Outlook 계정 보기에서 주소를 확인해 주세요.",
  SENDER_MISMATCH: "Classic Outlook이 선택한 계정을 발신 주소로 적용하지 못해 발송을 중단했습니다.",
  RECIPIENT_MISMATCH: "Outlook에서 입력한 받는 사람 주소를 그대로 확인할 수 없어 발송을 중단했습니다.",
  PREPARE_FAILED: "Classic Outlook에서 계정 또는 메일 정보를 읽을 수 없습니다.",
  WINDOWS_REQUIRED: "Windows의 Classic Outlook이 필요합니다.",
  SCRIPT_UNAVAILABLE: "데모에 포함된 Outlook 연동 파일을 읽을 수 없습니다.",
  POWERSHELL_UNAVAILABLE: "Windows PowerShell을 실행할 수 없습니다.",
};

type OutlookAction = { action: "list" } | ({ action: "verify" | "send" } & DemoMail);

function runOutlook(action: OutlookAction, script: string): Promise<string> {
  if (process.platform !== "win32") return Promise.resolve("WINDOWS_REQUIRED");
  let automation: string;
  try {
    automation = Buffer.from(readFileSync(script, "utf8"), "utf16le").toString("base64");
  } catch {
    return Promise.resolve("SCRIPT_UNAVAILABLE");
  }
  const executable = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  return new Promise((resolve) => {
    // Run the bundled command without changing the system execution policy; mail data stays on stdin.
    const child = execFile(executable, ["-NoProfile", "-NonInteractive", "-Sta", "-EncodedCommand", automation], {
      windowsHide: true,
      timeout: 45_000,
    }, (error, stdout) => {
      if (!error) resolve(stdout.trim());
      else resolve(error.code === "ENOENT" ? "POWERSHELL_UNAVAILABLE" : "UNKNOWN");
    });
    child.stdin?.on("error", () => { /* The process callback handles early exits. */ });
    child.stdin?.end(`${Buffer.from(JSON.stringify(action), "utf8").toString("base64")}\n`);
  });
}

export async function listClassicOutlookAccounts(script: string): Promise<
  { addresses: string[] } | { error: string }
> {
  const result = await runOutlook({ action: "list" }, script);
  if (result.startsWith("ACCOUNTS ")) {
    try {
      const addresses: unknown = JSON.parse(result.slice("ACCOUNTS ".length));
      if (Array.isArray(addresses) && addresses.every((value) => typeof value === "string")) {
        return { addresses };
      }
    } catch {
      // An unreadable response is reported below without exposing Outlook data.
    }
  }
  return {
    error: Object.hasOwn(errors, result)
      ? errors[result]
      : "Outlook 계정 목록을 읽지 못했습니다. Classic Outlook과 확인창을 확인해 주세요.",
  };
}

export async function submitToClassicOutlook(mail: DemoMail, script: string): Promise<OutlookResult> {
  const result = await runOutlook({ action: "send", ...mail }, script);
  if (result === "SUBMITTED") return { status: "submitted" };
  if (Object.hasOwn(errors, result)) return { status: "failed", message: errors[result] };
  return { status: "uncertain" };
}

export async function verifyClassicOutlookMail(mail: DemoMail, script: string): Promise<string | null> {
  const result = await runOutlook({ action: "verify", ...mail }, script);
  if (result === "VERIFIED") return null;
  return Object.hasOwn(errors, result)
    ? errors[result]
    : "Classic Outlook에서 테스트 메일을 확인하지 못했습니다. Outlook의 확인창을 확인해 주세요.";
}
