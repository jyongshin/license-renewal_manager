$ErrorActionPreference = 'Stop'

function Test-DemoSender($message, $account) {
    $member = 'SendUsingAccount'
    $messageType = $message.GetType()
    $accountArgument = [object[]](,$account)
    $culture = [System.Globalization.CultureInfo]::InvariantCulture
    # SendUsingAccount is an Outlook Account object, so try COM's reference setter first.
    foreach ($setter in @([Reflection.BindingFlags]::PutRefDispProperty, [Reflection.BindingFlags]::SetProperty)) {
        try {
            [void]$messageType.InvokeMember($member, $setter, $null, $message, $accountArgument, $null, $culture, $null)
            $applied = $messageType.InvokeMember($member, [Reflection.BindingFlags]::GetProperty, $null, $message, $null)
            if ($null -ne $applied -and $applied.SmtpAddress -eq $account.SmtpAddress) { return $true }
        } catch {
            continue
        }
    }
    return $false
}

try {
    $outlook = New-Object -ComObject Outlook.Application
} catch {
    Write-Output 'OUTLOOK_UNAVAILABLE'
    exit
}

try {
    $inputBytes = [Convert]::FromBase64String([Console]::ReadLine())
    $demoMail = [Text.Encoding]::UTF8.GetString($inputBytes) | ConvertFrom-Json
    if ($demoMail.action -notin @('list', 'verify', 'send')) {
        Write-Output 'PREPARE_FAILED'
        exit
    }
    $accounts = $outlook.Session.Accounts
    if ($demoMail.action -eq 'list') {
        $addresses = @(for ($index = 1; $index -le $accounts.Count; $index++) {
            $address = $accounts.Item($index).SmtpAddress
            if (-not [string]::IsNullOrWhiteSpace($address)) { $address.Trim() }
        })
        Write-Output ('ACCOUNTS ' + (ConvertTo-Json -InputObject $addresses -Compress))
        exit
    }
    $matchingAccounts = @(for ($index = 1; $index -le $accounts.Count; $index++) {
        $candidate = $accounts.Item($index)
        if ($candidate.SmtpAddress -eq $demoMail.sender) {
            $candidate
        }
    })
    if ($matchingAccounts.Count -ne 1) {
        Write-Output 'ACCOUNT_MISMATCH'
        exit
    }
    $account = $matchingAccounts[0]
    $mail = $outlook.CreateItem(0)
    if (-not (Test-DemoSender $mail $account)) {
        Write-Output 'SENDER_MISMATCH'
        exit
    }

    # P05: resolve the entered To address and verify that Outlook kept exactly that recipient.
    $recipient = $mail.Recipients.Add($demoMail.recipient)
    $recipient.Type = 1
    if (-not $recipient.Resolve()) {
        Write-Output 'RECIPIENT_MISMATCH'
        exit
    }
    $entry = $recipient.AddressEntry
    $address = if ($entry.Type -eq 'EX') { $entry.GetExchangeUser().PrimarySmtpAddress } else { $entry.Address }
    if ($mail.Recipients.Count -ne 1 -or $recipient.Type -ne 1 -or $address -ne $demoMail.recipient) {
        Write-Output 'RECIPIENT_MISMATCH'
        exit
    }
    $mail.Subject = $demoMail.subject
    $mail.Body = $demoMail.body
} catch {
    Write-Output 'PREPARE_FAILED'
    exit
}

if ($demoMail.action -eq 'verify') {
    Write-Output 'VERIFIED'
    exit
}

try {
    $mail.Send()
    Write-Output 'SUBMITTED'
} catch {
    Write-Output 'UNKNOWN'
}
