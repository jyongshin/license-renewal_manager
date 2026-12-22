import Database from "better-sqlite3";
import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import { copyFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { getKstDate, getKstTimestamp } from "../shared/renewal-dates.ts";

type Db = InstanceType<typeof Database>;
function setting(db: Db, key: string): string {
  return (db.prepare("SELECT value FROM AppSetting WHERE key=?").get(key) as { value: string } | undefined)?.value ?? "";
}

function saveSetting(db: Db, key: string, value: string) {
  db.prepare("INSERT INTO AppSetting(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
    .run(key, value);
}

export class Backups {
  private inProgress?: Promise<string | null>;
  constructor(private db: Db, private profile: string) {}

  get folder() { return setting(this.db, "backup.folder"); }

  set folder(value: string) {
    if (value && !isAbsolute(value)) throw new Error("백업 폴더의 전체 경로를 선택해 주세요.");
    saveSetting(this.db, "backup.folder", value);
  }

  now(): Promise<string | null> {
    if (this.inProgress) return this.inProgress;
    this.inProgress = this.daily().finally(() => { this.inProgress = undefined; });
    return this.inProgress;
  }

  private async daily() {
    if (!this.folder) return null;
    const folder = this.folder;
    mkdirSync(folder, { recursive: true });
    const file = join(folder, `renewal-${getKstDate(new Date())}.sqlite`);
    if (!existsSync(file)) {
      const temp = `${file}.tmp`;
      try {
        await this.db.backup(temp);
        renameSync(temp, file);
      } finally {
        rmSync(temp, { force: true });
      }
    }
    const backups = readdirSync(folder).filter((name) => /^renewal-\d{4}-\d{2}-\d{2}\.sqlite$/.test(name)).sort().reverse();
    for (const name of backups.slice(30)) rmSync(join(folder, name));
    return file;
  }

  async stageRestore(file: string) {
    await this.inProgress;
    validateBackup(file);
    const before = join(this.profile, `before-restore-${getKstTimestamp(new Date()).replace(/[: ]/g, "-")}.sqlite`);
    await this.db.backup(before);
    const staged = join(this.profile, "renewal-restore.pending");
    const copying = `${staged}.tmp`;
    try {
      await copyFile(file, copying);
      validateBackup(copying);
      if (existsSync(staged)) rmSync(staged);
      renameSync(copying, staged);
    } finally {
      rmSync(copying, { force: true });
    }
    return before;
  }
}

function validateBackup(file: string) {
  const db = new Database(file, { readonly: true, fileMustExist: true });
  try {
    if (db.pragma("quick_check", { simple: true }) !== "ok" ||
      !db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name='ContractTerm'").get()) {
      throw new Error("유효한 계약 갱신 백업 파일이 아닙니다.");
    }
    const version = Number(db.pragma("user_version", { simple: true }));
    if (![1, 2].includes(version)) throw new Error("지원하지 않는 백업 버전입니다.");
  } finally {
    db.close();
  }
}

export function applyPendingRestore(profile: string, database: string) {
  const staged = join(profile, "renewal-restore.pending");
  if (!existsSync(staged)) return false;
  validateBackup(staged);
  const old = join(profile, "renewal-restore-previous.sqlite");
  if (existsSync(database)) {
    if (existsSync(old)) rmSync(old);
    renameSync(database, old);
  }
  try {
    renameSync(staged, database);
  } catch (error) {
    if (existsSync(old) && !existsSync(database)) renameSync(old, database);
    throw error;
  }
  return true;
}

function hash(value: string, salt = randomBytes(16).toString("hex")) {
  return `${salt}:${scryptSync(value, salt, 32).toString("hex")}`;
}

function matches(value: string, saved: string) {
  const [salt, digest] = saved.split(":");
  if (!salt || !/^[\da-f]{64}$/i.test(digest ?? "")) return false;
  return timingSafeEqual(Buffer.from(hash(value, salt).split(":")[1], "hex"), Buffer.from(digest, "hex"));
}

// P19: optional local execution lock. Only password and recovery hashes are stored.
export class ExecutionLock {
  constructor(private db: Db) {}
  locked = true;
  get enabled() { return Boolean(setting(this.db, "lock.password")); }

  unlock(password: string) {
    if (!this.enabled || (typeof password === "string" && password.length <= 256 && matches(password, setting(this.db, "lock.password")))) {
      this.locked = false;
      return true;
    }
    return false;
  }

  setPassword(password: string) {
    if (this.enabled && this.locked) throw new Error("프로그램 잠금을 먼저 해제해 주세요.");
    if (typeof password !== "string" || password.length < 8 || password.length > 256) throw new Error("비밀번호를 8~256자로 입력해 주세요.");
    const recovery = randomBytes(16).toString("hex").match(/.{8}/g)!.join("-");
    this.db.transaction(() => {
      saveSetting(this.db, "lock.password", hash(password));
      saveSetting(this.db, "lock.recovery", hash(recovery));
    })();
    this.locked = false;
    return recovery;
  }

  disable() {
    if (this.enabled && this.locked) throw new Error("프로그램 잠금을 먼저 해제해 주세요.");
    this.db.prepare("DELETE FROM AppSetting WHERE key IN ('lock.password','lock.recovery')").run();
  }

  recover(code: string, password: string) {
    if (typeof code !== "string" || code.length !== 35 || !matches(code.toLowerCase().trim(), setting(this.db, "lock.recovery"))) {
      throw new Error("복구 코드가 일치하지 않습니다.");
    }
    this.locked = false;
    try {
      return this.setPassword(password);
    } catch (error) {
      this.locked = true;
      throw error;
    }
  }
}
