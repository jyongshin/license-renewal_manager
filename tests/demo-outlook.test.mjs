import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

// Replaces Outlook activation before the production PowerShell script runs.
const fakeOutlook = String.raw`
function New-Object {
    param([string]$ComObject)
    if ($ComObject -ne 'Outlook.Application') { throw 'Unexpected COM object' }
    $email = 'me@company.example'
    $account = [pscustomobject]@{ SmtpAddress = $email }
    $accounts = [pscustomobject]@{ Count = 1; Account = $account }
    $accounts | Add-Member ScriptMethod Item { $this.Account }
    $entry = [pscustomobject]@{ Type = 'SMTP'; Address = '' }
    $recipient = [pscustomobject]@{ Type = 0; AddressEntry = $entry }
    $recipient | Add-Member ScriptMethod Resolve { $true }
    $recipients = [pscustomobject]@{ Count = 1; Recipient = $recipient }
    $recipients | Add-Member ScriptMethod Add {
        $address = if ($env:DEMO_TEST_CASE -eq 'recipient') { 'other@partner.example' } else { $args[0] }
        $this.Recipient.AddressEntry.Address = $address
        return $this.Recipient
    }

    $dispatch = [pscustomobject]@{ Account = $null }
    $dispatch | Add-Member ScriptMethod InvokeMember {
        param($member, $binding, $binder, $message, $arguments)
        if ($member -ne 'SendUsingAccount') { throw 'Unexpected member' }
        if ($binding -eq [Reflection.BindingFlags]::GetProperty) {
            return $this.Account
        }
        if ($env:DEMO_TEST_CASE -eq 'sender') {
            $this.Account = [pscustomobject]@{ SmtpAddress = 'other@company.example' }
            return
        }
        if ($binding -eq [Reflection.BindingFlags]::PutRefDispProperty -and $env:DEMO_TEST_CASE -eq 'fallback') {
            throw 'Reference setter is unavailable'
        }
        if ($binding -eq [Reflection.BindingFlags]::SetProperty -and $env:DEMO_TEST_CASE -ne 'fallback') {
            throw 'Expected reference setter to succeed'
        }
        $this.Account = $arguments[0]
    }
    $mail = [pscustomobject]@{ Recipients = $recipients; Dispatch = $dispatch; Subject = ''; Body = '' }
    $mail | Add-Member ScriptMethod GetType { $this.Dispatch } -Force
    $mail | Add-Member ScriptMethod Send {
        [Console]::WriteLine('MOCK_SENT ' + $this.Dispatch.Account.SmtpAddress + ' -> ' + $this.Recipients.Recipient.AddressEntry.Address)
    }
    $outlook = [pscustomobject]@{ Session = [pscustomobject]@{ Accounts = $accounts }; Mail = $mail }
    $outlook | Add-Member ScriptMethod CreateItem { $this.Mail }
    return $outlook
}
`;

test("Outlook verification checks the applied account and never sends during a preflight", {
  skip: process.platform !== "win32",
}, () => {
  const script = readFileSync(new URL("../src/demo/send-demo-mail.ps1", import.meta.url), "utf8");
  const command = Buffer.from(`${fakeOutlook}\n${script}`, "utf16le").toString("base64");
  const powershell = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const scenarios = [
    ["success", "list", ['ACCOUNTS ["me@company.example"]']],
    ["success", "verify", ["VERIFIED"]],
    ["success", "send", ["MOCK_SENT me@company.example -> tester@partner.example", "SUBMITTED"]],
    ["fallback", "verify", ["VERIFIED"]],
    ["sender", "verify", ["SENDER_MISMATCH"]],
    ["sender", "send", ["SENDER_MISMATCH"]],
    ["recipient", "send", ["RECIPIENT_MISMATCH"]],
  ];

  for (const [scenario, action, expected] of scenarios) {
    const json = JSON.stringify({
      action,
      sender: "me@company.example",
      recipient: "tester@partner.example",
      subject: "Test",
      body: "Test body",
    });
    const result = spawnSync(powershell, ["-NoProfile", "-NonInteractive", "-Sta", "-EncodedCommand", command], {
      env: { ...process.env, DEMO_TEST_CASE: scenario },
      input: `${Buffer.from(json).toString("base64")}\n`,
      encoding: "utf8",
      windowsHide: true,
      timeout: 8_000,
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(result.stdout.trim().split(/\r?\n/), expected, `${scenario} / ${action}`);
  }
});
