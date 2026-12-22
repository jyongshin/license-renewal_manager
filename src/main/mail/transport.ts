import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import nodemailer from "nodemailer";
import Ews from "ews-javascript-api";
import { XhrApi } from "@ewsjs/xhr";
import { isEmail } from "./address.ts";
import type { MailSettings } from "./settings.ts";
import { draftKey, outlookMessages, type OutlookRunner } from "./outlook.ts";

export interface MailMessage {
  from: string;
  to: string;
  cc: string | null;
  subject: string;
  text: string;
  messageId: string;
}

/** N07: set when the Outlook method created a draft instead of sending. */
export interface DraftInfo { key: string; account: string; subject: string }

export type MailResult =
  | { status: "accepted"; rejected?: string[]; path?: string; draft?: DraftInfo }
  | { status: "failed" | "connection"; reason: string; partiallyAccepted?: boolean };

export interface MailTransport {
  send(message: MailMessage): Promise<MailResult>;
}

const mime = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: "windows" });
const { EmailAddress, EmailMessage, ExchangeService, ExchangeVersion, MimeContent, ServiceError, Uri, WebCredentials } = Ews;
function mailOptions(message: MailMessage) {
  return {
    from: { name: "", address: message.from },
    to: { name: "", address: message.to },
    cc: message.cc ? { name: "", address: message.cc } : undefined,
    subject: message.subject,
    text: message.text,
    messageId: message.messageId,
    headers: { "X-Renewal-Message-Id": message.messageId },
  };
}

function fileTransport(directory: string): MailTransport {
  return {
    async send(message) {
      try {
        await mkdir(directory, { recursive: true });
        const path = join(directory, `${message.messageId.slice(1, -1).replace(/[^a-z\d-]/gi, "_")}.eml`);
        const result = await mime.sendMail(mailOptions(message));
        await writeFile(path, result.message, { flag: "wx" });
        return { status: "accepted", path };
      } catch {
        return { status: "failed", reason: "메일 출력 파일을 저장하지 못했습니다." };
      }
    },
  };
}

type TransportError = {
  code?: string;
  errno?: string | number;
  command?: string;
  responseCode?: number;
  ErrorCode?: number;
  cause?: TransportError;
  response?: { status?: number };
};

function connectionError(error: TransportError): boolean {
  const connectCodes = ["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "EHOSTUNREACH", "ENETUNREACH"];
  if ([error.code, error.errno, error.cause?.code].some((code) => connectCodes.includes(String(code)))) return true;
  return error.command === "CONN" && ["ETIMEDOUT", "ECONNECTION", "ESOCKET", "EDNS"].includes(error.code ?? "");
}

function smtpTransport(settings: MailSettings, password: string): MailTransport {
  const transport = nodemailer.createTransport({
    host: settings.host, port: settings.port, secure: settings.tls === "implicit",
    requireTLS: settings.tls === "starttls", auth: { user: settings.user, pass: password },
    connectionTimeout: 12_000, greetingTimeout: 12_000, socketTimeout: 30_000,
  });
  return {
    async send(message) {
      try {
        const info = await transport.sendMail({
          ...mailOptions(message),
          dsn: { id: message.messageId.slice(1, -1), return: "headers", notify: ["failure"] },
        });
        if (!info.accepted.some((address: string) => address.toLowerCase() === message.to.toLowerCase())) {
          return {
            status: "failed", reason: "SMTP 서버가 받는 사람 주소를 거부했습니다.",
            partiallyAccepted: info.accepted.length > 0,
          };
        }
        return { status: "accepted", rejected: info.rejected };
      } catch (caught) {
        const error = caught as TransportError;
        if (connectionError(error)) return { status: "connection", reason: "SMTP 서버에 연결하지 못했습니다." };
        if (error.code === "EAUTH" || error.code === "ETLS" || error.responseCode || error.code === "EENVELOPE") {
          return { status: "failed", reason: error.code === "EAUTH" ? "SMTP 인증에 실패했습니다." : "SMTP 서버가 메일 요청을 거부했습니다." };
        }
        throw new Error("SMTP 발송 결과를 확인하지 못했습니다.");
      }
    },
  };
}

export function exchangeService(settings: MailSettings, password: string) {
  const service = new ExchangeService(ExchangeVersion.Exchange2013);
  service.Url = new Uri(settings.ewsUrl);
  service.Timeout = 30_000;
  const xhr = new XhrApi({ timeout: 30_000, rejectUnauthorized: true, proxy: false });
  if (settings.ewsAuth === "ntlm") xhr.useNtlmAuthentication(settings.user, password);
  else service.Credentials = new WebCredentials(settings.user, password);
  service.XHRApi = xhr;
  return service;
}

function ewsTransport(settings: MailSettings, password: string): MailTransport {
  return {
    async send(message) {
      try {
        const encoded = await mime.sendMail(mailOptions(message));
        const email = new EmailMessage(exchangeService(settings, password));
        email.MimeContent = new MimeContent("UTF-8", encoded.message.toString("base64"));
        email.From = new EmailAddress(message.from);
        email.ToRecipients.Add(message.to);
        if (message.cc) email.CcRecipients.Add(message.cc);
        await email.SendAndSaveCopy();
        return { status: "accepted" };
      } catch (caught) {
        const error = caught as TransportError;
        if (connectionError(error)) return { status: "connection", reason: "Exchange 서버에 연결하지 못했습니다." };
        if (typeof error.ErrorCode === "number" || [400, 401, 403, 404].includes(error.response?.status ?? 0)) {
          const reason = typeof error.ErrorCode === "number" ? ServiceError[error.ErrorCode] : "";
          return { status: "failed", reason: `Exchange가 메일 요청을 거부했습니다.${reason ? ` (${reason})` : ""}` };
        }
        throw new Error("Exchange 발송 결과를 확인하지 못했습니다.");
      }
    },
  };
}

// N07: the Outlook method never sends. It puts a draft in the administrator's Drafts folder;
// the administrator reviews it and presses Send in Outlook.
export function outlookTransport(settings: MailSettings, run: OutlookRunner): MailTransport {
  return {
    async send(message) {
      const key = draftKey(message.messageId);
      const output = await run({
        action: "create", account: settings.from, key, to: message.to, cc: message.cc, subject: message.subject, body: message.text,
      });
      if (output === "DRAFTED") return { status: "accepted", draft: { key, account: settings.from, subject: message.subject } };
      // S02: Outlook not available is treated like a connection failure and retried 30 minutes later.
      if (output === "OUTLOOK_UNAVAILABLE") return { status: "connection", reason: outlookMessages[output] };
      if (Object.hasOwn(outlookMessages, output)) return { status: "failed", reason: outlookMessages[output] };
      throw new Error("Outlook 초안을 만들었는지 확인하지 못했습니다.");
    },
  };
}

export function transportFor(settings: MailSettings, password: string, directory: string, outlook?: OutlookRunner): MailTransport {
  if (settings.mode === "outlook" && !outlook) throw new Error("Outlook 연동을 준비하지 못했습니다.");
  const transport = settings.mode === "file" ? fileTransport(settings.directory || directory)
    : settings.mode === "outlook" ? outlookTransport(settings, outlook!)
      : settings.mode === "smtp" ? smtpTransport(settings, password) : ewsTransport(settings, password);
  return {
    send(message) {
      if (!isEmail(message.from) || !isEmail(message.to) || (message.cc && !isEmail(message.cc))) {
        return Promise.resolve({ status: "failed", reason: "발신 또는 수신 이메일 주소가 올바르지 않습니다." });
      }
      const cc = message.cc?.toLowerCase() === message.to.toLowerCase() ? null : message.cc;
      return transport.send({ ...message, cc });
    },
  };
}
