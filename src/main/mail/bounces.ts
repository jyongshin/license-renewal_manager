import { simpleParser } from "mailparser";
import Ews from "ews-javascript-api";
import type { MailSettings } from "./settings.ts";
import { exchangeService } from "./transport.ts";

const { EmailMessage, ItemSchema, ItemView, LogicalOperator, PropertySet, SearchFilter, SortDirection, WellKnownFolderName } = Ews;
interface Bounce {
  messageId: string;
  recipient: string;
}

// P04: only a permanent delivery-status entry can mark a matching mail attempt as failed.
export async function parseBounces(raw: Buffer): Promise<Bounce[]> {
  if (raw.length > 2_000_000) return [];
  const parsed = await simpleParser(raw, { keepDeliveryStatus: true, skipHtmlToText: true, skipTextToHtml: true });
  const type = parsed.headers.get("content-type") as { value?: string; params?: Record<string, string> } | undefined;
  if (type?.value !== "multipart/report" || type.params?.["report-type"] !== "delivery-status") return [];
  const status = parsed.attachments.find((item) => item.contentType === "message/delivery-status");
  if (!status) return [];
  const report = status.content.toString("utf8");
  const originalHeaders = parsed.attachments.find((item) =>
    ["message/rfc822", "text/rfc822-headers"].includes(item.contentType),
  )?.content.toString("utf8").split(/\r?\n\r?\n/, 1)[0] ?? "";
  const reference = originalHeaders.match(/^X-Renewal-Message-Id:\s*(<[^<>\s]+>)/im)?.[1]
    ?? originalHeaders.match(/^Message-Id:\s*(<[^<>\s]+>)/im)?.[1]
    ?? report.match(/^Original-Message-Id:\s*(<[^<>\s]+>)/im)?.[1];
  const envelope = report.match(/^Original-Envelope-Id:[ \t]*([^\r\n]+)/im)?.[1]?.trim();
  const messageId = reference?.endsWith("@license-renewal.local>") ? reference :
    envelope?.endsWith("@license-renewal.local") ? `<${envelope}>` : undefined;
  if (!messageId) return [];

  return report.split(/\r?\n\r?\n/).flatMap((entry) => {
    if (!/^Action:[ \t]*failed[ \t]*\r?$/im.test(entry) || !/^Status:[ \t]*5\./im.test(entry)) return [];
    const recipient = entry.match(/^(?:Original|Final)-Recipient:[ \t]*rfc822;[ \t]*([^\s<>]+)/im)?.[1];
    return recipient ? [{ messageId, recipient }] : [];
  });
}

export async function readExchangeBounces(
  settings: MailSettings, password: string, since: Date, onBounce: (bounce: Bounce) => void,
) {
  const service = exchangeService(settings, password);
  const filter = new SearchFilter.SearchFilterCollection(
    LogicalOperator.And,
    new SearchFilter.IsEqualTo(ItemSchema.ItemClass, "REPORT.IPM.Note.NDR"),
    new SearchFilter.IsGreaterThanOrEqualTo(ItemSchema.DateTimeReceived, since.toISOString()),
  );
  const view = new ItemView(50);
  view.OrderBy.Add(ItemSchema.DateTimeReceived, SortDirection.Descending);
  view.PropertySet = PropertySet.IdOnly;
  while (true) {
    const page = await service.FindItems(WellKnownFolderName.Inbox, filter, view);
    for (const item of page.Items) {
      const mail = await EmailMessage.Bind(service, item.Id, new PropertySet(ItemSchema.MimeContent));
      if (!mail.MimeContent.Content) continue;
      for (const bounce of await parseBounces(Buffer.from(mail.MimeContent.Content, "base64"))) onBounce(bounce);
    }
    if (!page.MoreAvailable || page.NextPageOffset == null) break;
    view.Offset = page.NextPageOffset;
  }
}
