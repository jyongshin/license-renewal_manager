import assert from "node:assert/strict";
import { test } from "node:test";
import { createDemoMailto, demoTemplates, prepareDemoDelivery } from "../src/demo/mail.ts";

test("all three sample stages produce one recipient and only subject and body", () => {
  assert.deepEqual(demoTemplates.map(({ scheduledAt }) => scheduledAt), [
    "2026-12-02 오전 10시 KST",
    "2026-12-17 오전 10시 KST",
    "2026-12-22 오전 10시 KST",
  ]);
  for (const template of demoTemplates) {
    const draft = new URL(createDemoMailto(" me+demo@company.example ", template.type));
    assert.equal(draft.protocol, "mailto:");
    assert.equal(decodeURIComponent(draft.pathname), "me+demo@company.example");
    assert.deepEqual([...draft.searchParams.keys()], ["subject", "body"]);
    assert.equal(draft.searchParams.get("subject"), template.subject);
    assert.match(draft.searchParams.get("subject"), /^\[데모\]/);
    assert.equal(draft.searchParams.get("body"), template.body);
    assert.match(draft.searchParams.get("body"), /가상 계약/);
  }
});

test("extra recipients, injected headers, and unknown stages are rejected", () => {
  for (const address of [
    null,
    "",
    "me@company.example,other@company.example",
    "me@company.example;other@company.example",
    "Me <me@company.example>",
    "me@company.example?bcc=other@company.example",
    "me@company.example%0D%0ABcc:other@company.example",
    "me@company.example\r\nBcc: other@company.example",
  ]) {
    assert.throws(() => createDemoMailto(address, "D-30 안내"), /받는 사람의 이메일 주소 한 개/);
  }
  assert.throws(() => createDemoMailto("me@company.example", "other"), /메일 유형/);
});

test("automatic demo validates the sender and a single independently entered recipient", () => {
  assert.deepEqual(prepareDemoDelivery(" me@company.example ", "tester@partner.example", "D-30 안내"), {
    sender: "me@company.example",
    recipient: "tester@partner.example",
    subject: demoTemplates[0].subject,
    body: demoTemplates[0].body,
  });
  assert.equal(
    prepareDemoDelivery("me@company.example", "me@company.example", "D-30 안내").recipient,
    "me@company.example",
  );
  assert.throws(() => prepareDemoDelivery("", "tester@partner.example", "D-30 안내"), /발신에 사용할/);
  assert.throws(
    () => prepareDemoDelivery("me@company.example", "tester@partner.example;other@partner.example", "D-30 안내"),
    /받는 사람의 이메일 주소 한 개/,
  );
});
