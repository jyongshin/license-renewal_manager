import { randomUUID } from "node:crypto";
import { readFile, unlink, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { safeStorage } from "electron";
import { isEmail } from "./address.ts";
import { nextSwitches, readSwitches, switchesOff } from "./switches.ts";
import type { SwitchSettings } from "./switches.ts";

export interface MailSettings extends SwitchSettings {
  /** N07: "outlook" = drafts in the administrator's Classic Outlook; no password is used. */
  mode: "file" | "smtp" | "ews" | "outlook";
  from: string;
  directory: string;
  host: string;
  port: number;
  tls: "starttls" | "implicit";
  user: string;
  ewsUrl: string;
  ewsAuth: "basic" | "ntlm";
}

const defaults: MailSettings = {
  mode: "file", ...switchesOff,
  from: "", directory: "", host: "", port: 587, tls: "starttls", user: "", ewsUrl: "", ewsAuth: "ntlm",
};

// N06: the legacy single "enabled" flag is dropped; switches are read only from their own fields.
function normalize(stored: Record<string, unknown>): StoredSettings {
  const { enabled: _legacy, ...rest } = stored;
  return { ...defaults, ...rest, ...readSwitches(stored) } as StoredSettings;
}
const settingKey = "mail.configuration";

export interface MailSettingsDatabase {
  prepare(sql: string): {
    get(...values: string[]): unknown;
    run(...values: string[]): unknown;
  };
}

type StoredSettings = MailSettings & { secretId?: string };

function verifyEwsUrl(value: string): void {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
    throw new Error("EWS 주소는 인증 정보가 없는 HTTPS 주소여야 합니다.");
  }
}

export class MailSettingsStore {
  readonly database: MailSettingsDatabase;
  readonly profile: string;

  constructor(database: MailSettingsDatabase, profile: string) {
    this.database = database;
    this.profile = profile;
  }

  private read(): StoredSettings {
    const row = this.database.prepare("SELECT value FROM AppSetting WHERE key = ?").get(settingKey) as
      { value: string } | undefined;
    return row ? normalize(JSON.parse(row.value)) : defaults;
  }

  private secretPath(id: string): string {
    if (!/^[a-f\d-]{36}$/.test(id)) throw new Error("메일 비밀번호 저장 정보를 확인할 수 없습니다.");
    return join(this.profile, `mail-${id}.bin`);
  }

  publicSettings() {
    const { secretId, ...settings } = this.read();
    return { ...settings, hasPassword: Boolean(secretId), defaultDirectory: join(this.profile, "mail-output") };
  }

  async credentials(): Promise<{ settings: MailSettings; password: string }> {
    const { secretId, ...settings } = this.read();
    // N07: file output and Outlook drafts need no mail password.
    if (settings.mode === "file" || settings.mode === "outlook") return { settings, password: "" };
    if (!secretId) throw new Error("메일 계정 비밀번호를 먼저 저장해 주세요.");
    // P06: the encrypted password is stored outside SQLite using Windows safeStorage.
    if (process.platform !== "win32" || !await safeStorage.isAsyncEncryptionAvailable()) {
      throw new Error("Windows 보호 저장소를 사용할 수 없습니다.");
    }
    const encrypted = await readFile(this.secretPath(secretId));
    return { settings, password: (await safeStorage.decryptStringAsync(encrypted)).result };
  }

  async save(value: unknown, inputPassword: unknown, now = new Date()): Promise<void> {
    if (!value || typeof value !== "object" || typeof inputPassword !== "string") {
      throw new Error("메일 설정을 확인해 주세요.");
    }
    const input = value as Partial<MailSettings>;
    const previous = this.read();
    const text = (entry: unknown) => typeof entry === "string" ? entry.trim() : "";
    const mode = input.mode;
    if (mode !== "file" && mode !== "smtp" && mode !== "ews" && mode !== "outlook") throw new Error("메일 방식을 선택해 주세요.");
    const server = mode === "smtp" || mode === "ews";
    const settings: StoredSettings = {
      mode, ...nextSwitches(input, previous, now), from: text(input.from), directory: text(input.directory),
      host: text(input.host), port: Number(input.port), tls: input.tls === "implicit" ? "implicit" : "starttls",
      user: text(input.user), ewsUrl: text(input.ewsUrl), ewsAuth: input.ewsAuth === "basic" ? "basic" : "ntlm",
    };
    if ((!settings.from && mode !== "file") || (settings.from && !isEmail(settings.from))) {
      throw new Error(mode === "outlook" ? "Classic Outlook에 로그인된 회사 주소를 입력해 주세요." : "발신 이메일 주소를 확인해 주세요.");
    }
    if (mode === "file" && settings.directory && !isAbsolute(settings.directory)) {
      throw new Error("파일 출력 폴더는 전체 경로를 입력해 주세요.");
    }
    if (mode === "smtp" && (!/^[a-z\d._-]+$/i.test(settings.host) ||
      !Number.isInteger(settings.port) || settings.port < 1 || settings.port > 65535)) {
      throw new Error("SMTP 서버 주소와 포트를 확인해 주세요.");
    }
    if (!Number.isFinite(settings.port)) settings.port = defaults.port;
    if (mode === "ews" || (mode === "smtp" && settings.ewsUrl)) verifyEwsUrl(settings.ewsUrl);
    if (server && !settings.user) throw new Error("메일 인증 계정을 입력해 주세요.");

    if (server && inputPassword) {
      if (process.platform !== "win32" || !await safeStorage.isAsyncEncryptionAvailable()) {
        throw new Error("Windows 보호 저장소를 사용할 수 없습니다.");
      }
      settings.secretId = randomUUID();
      await writeFile(this.secretPath(settings.secretId), await safeStorage.encryptStringAsync(inputPassword), { flag: "wx" });
    } else if (settings.user === previous.user) {
      settings.secretId = previous.secretId;
    }
    if (server && !settings.secretId) throw new Error("메일 계정 비밀번호를 입력해 주세요.");

    try {
      this.database.prepare(`
        INSERT INTO AppSetting (key, value) VALUES (?, ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value
      `).run(settingKey, JSON.stringify(settings));
    } catch (error) {
      if (settings.secretId && settings.secretId !== previous.secretId) {
        await unlink(this.secretPath(settings.secretId)).catch(() => {});
      }
      throw error;
    }
    if (previous.secretId && previous.secretId !== settings.secretId) {
      await unlink(this.secretPath(previous.secretId)).catch(() => {});
    }
  }
}
