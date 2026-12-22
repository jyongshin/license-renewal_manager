import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// N07: Classic Outlook through the bundled PowerShell script, as in the demo (src/demo/outlook.ts).
// Mail data goes on stdin; the system execution policy is not changed.

export type OutlookRequest =
  | { action: "create"; account: string; key: string; to: string; cc: string | null; subject: string; body: string }
  | { action: "status"; account: string; keys: string[] }
  | { action: "open"; account: string; key: string }
  | { action: "list" };

/** Runs one request and returns the script's single output line. Tests replace it. */
export type OutlookRunner = (request: OutlookRequest) => Promise<string>;

export const outlookMessages: Record<string, string> = {
  OUTLOOK_UNAVAILABLE: "Classic Outlook을 열 수 없습니다. Classic Outlook에 회사 계정이 로그인되어 있는지 확인해 주세요.",
  ACCOUNT_MISMATCH: "설정의 '보내는 회사 주소'와 같은 계정을 Classic Outlook에서 찾지 못했습니다.",
  SENDER_MISMATCH: "Classic Outlook이 선택한 계정을 보내는 계정으로 적용하지 못했습니다.",
  PREPARE_FAILED: "Classic Outlook에서 계정이나 폴더 정보를 읽지 못했습니다.",
  WINDOWS_REQUIRED: "Windows의 Classic Outlook이 필요합니다.",
  SCRIPT_UNAVAILABLE: "프로그램에 포함된 Outlook 연동 파일을 읽을 수 없습니다.",
  POWERSHELL_UNAVAILABLE: "Windows PowerShell을 실행할 수 없습니다.",
  MISSING: "Outlook 임시 보관함에서 이 초안을 찾지 못했습니다. 보내지 않은 채 지워졌을 수 있습니다.",
  SENT: "이 초안은 이미 보낸 편지함에 있습니다.",
};

/** The identifier put in the draft. It is the notice's message id without the brackets and domain. */
export const draftKey = (messageId: string) => messageId.replace(/^</, "").split("@")[0].toLowerCase();

export function powershellRunner(script: string): OutlookRunner {
  return (request) => {
    if (process.platform !== "win32") return Promise.resolve("WINDOWS_REQUIRED");
    let automation: string;
    try {
      automation = Buffer.from(readFileSync(script, "utf8"), "utf16le").toString("base64");
    } catch {
      return Promise.resolve("SCRIPT_UNAVAILABLE");
    }
    const executable = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    return new Promise((resolve) => {
      const child = execFile(executable, ["-NoProfile", "-NonInteractive", "-Sta", "-EncodedCommand", automation], {
        windowsHide: true, timeout: 60_000, maxBuffer: 4_000_000,
      }, (error, stdout) => {
        if (!error) resolve(stdout.trim().split(/\r?\n/).pop() ?? "");
        else resolve(error.code === "ENOENT" ? "POWERSHELL_UNAVAILABLE" : "UNKNOWN");
      });
      child.stdin?.on("error", () => { /* The process callback handles early exits. */ });
      child.stdin?.end(`${Buffer.from(JSON.stringify(request), "utf8").toString("base64")}\n`);
    });
  };
}

export type DraftState = { state: "sent"; sentAt: string } | { state: "draft" } | { state: "missing" };

/** N07: read which drafts were sent, are still drafts, or are gone. null = Outlook not open or unreadable. */
export async function draftStates(run: OutlookRunner, account: string, keys: string[]) {
  if (!keys.length) return new Map<string, DraftState>();
  const output = await run({ action: "status", account, keys });
  if (!output.startsWith("STATUS ")) return null;
  let parsed: unknown;
  try { parsed = JSON.parse(output.slice("STATUS ".length)); } catch { return null; }
  if (!parsed || typeof parsed !== "object") return null;
  const states = new Map<string, DraftState>();
  for (const key of keys) {
    const value = (parsed as Record<string, unknown>)[key];
    if (typeof value !== "string") continue;
    if (value === "draft" || value === "missing") states.set(key, { state: value });
    else if (/^sent:\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value)) states.set(key, { state: "sent", sentAt: value.slice(5) });
  }
  return states;
}
