import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { simpleParser } from "mailparser";
import { XhrApi } from "@ewsjs/xhr";
import { parseBounces } from "../src/main/mail/bounces.ts";
import { transportFor } from "../src/main/mail/transport.ts";

const message = {
  from: "admin@company.example", to: "client@partner.example", cc: "sales@company.example",
  subject: "[테스트] 라이선스 갱신 관리", text: "가상 테스트 메일입니다.",
  messageId: "<test-id@license-renewal.local>",
};

test("file transport writes a readable EML with one To and the expected CC without using a server", async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "renewal-eml-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const transport = transportFor({ mode: "file", directory: "" }, "", folder);
  const result = await transport.send(message);
  assert.equal(result.status, "accepted");
  const parsed = await simpleParser(await readFile(result.path));
  assert.equal(parsed.from.value[0].address, message.from);
  assert.deepEqual(parsed.to.value.map((address) => address.address), [message.to]);
  assert.deepEqual(parsed.cc.value.map((address) => address.address), [message.cc]);
  assert.equal(parsed.subject, message.subject);
  assert.equal(parsed.messageId, message.messageId);
  assert.equal((await transport.send({ ...message, to: "a@example.test, b@example.test" })).status, "failed");
});

test("EWS generates a SendAndSaveCopy SOAP request without connecting to a real server", async (t) => {
  let request;
  t.mock.method(XhrApi.prototype, "xhr", async (value) => {
    request = value;
    return {
      status: 200, getAllResponseHeaders: () => "", getResponseHeader: () => null,
      responseText: [
        '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"',
        ' xmlns:m="http://schemas.microsoft.com/exchange/services/2006/messages"><s:Body>',
        '<m:CreateItemResponse><m:ResponseMessages><m:CreateItemResponseMessage ResponseClass="Success">',
        '<m:ResponseCode>NoError</m:ResponseCode><m:Items/>',
        '</m:CreateItemResponseMessage></m:ResponseMessages></m:CreateItemResponse></s:Body></s:Envelope>',
      ].join(""),
    };
  });
  const transport = transportFor({
    mode: "ews", ewsUrl: "https://exchange.example/EWS/Exchange.asmx", ewsAuth: "basic", user: "mock",
  }, "mock-password", "");
  assert.deepEqual(await transport.send(message), { status: "accepted" });
  assert.match(request.data, /MessageDisposition="SendAndSaveCopy"/);
  assert.match(request.data, /MimeContent/);
  assert.match(request.data, /client@partner\.example/);
});

test("a multipart delivery report matches a permanent per-recipient failure and ignores delay", async () => {
  const raw = Buffer.from([
    'Content-Type: multipart/report; report-type=delivery-status; boundary="report"',
    "MIME-Version: 1.0", "", "--report", "Content-Type: text/plain", "", "Delivery report",
    "--report", "Content-Type: message/delivery-status", "", "Reporting-MTA: dns; mail.company.example",
    "Original-Envelope-Id: test-id@license-renewal.local", "",
    "Final-Recipient: rfc822; client@partner.example", "Action: failed", "Status: 5.1.1", "",
    "Final-Recipient: rfc822; sales@company.example", "Action: delayed", "Status: 4.1.1",
    "--report--", "",
  ].join("\r\n"));
  assert.deepEqual(await parseBounces(raw), [{ messageId: message.messageId, recipient: message.to }]);
  assert.deepEqual(await parseBounces(Buffer.from("Subject: failure\r\n\r\nAction: failed")), []);
});
