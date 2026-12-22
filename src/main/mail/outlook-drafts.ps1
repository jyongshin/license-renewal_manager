$ErrorActionPreference = 'Stop'
# N07: Classic Outlook automation for the main program. The approach follows the demo (src/demo/send-demo-mail.ps1):
# the administrator's signed-in Outlook account is used and no password is read or stored.
# This script never calls Send(). It creates drafts, looks them up, and opens them for the administrator.

# The identifier the program puts in every draft. It travels as an X- header and stays on the Sent Items copy.
$KeyProperty = 'http://schemas.microsoft.com/mapi/string/{00020386-0000-0000-C000-000000000046}/x-renewal-draft-key'

function Set-Sender($message, $account) {
    $member = 'SendUsingAccount'
    $messageType = $message.GetType()
    $accountArgument = [object[]](,$account)
    $culture = [System.Globalization.CultureInfo]::InvariantCulture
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

function Find-Account($outlook, $address) {
    $accounts = $outlook.Session.Accounts
    $found = @(for ($index = 1; $index -le $accounts.Count; $index++) {
        $candidate = $accounts.Item($index)
        if ("$($candidate.SmtpAddress)".Trim().ToLowerInvariant() -eq "$address".Trim().ToLowerInvariant()) { $candidate }
    })
    if ($found.Count -ne 1) { return $null }
    return $found[0]
}

function Find-ByKey($folder, $key) {
    try {
        $items = $folder.Items.Restrict("@SQL=""$KeyProperty"" = '$key'")
        if ($items.Count -gt 0) { return $items.Item(1) }
        return $null
    } catch {
        # Some stores refuse the query; fall back to reading the newest items one by one.
        $items = $folder.Items
        $items.Sort('[LastModificationTime]', $true)
        $limit = [Math]::Min($items.Count, 500)
        for ($index = 1; $index -le $limit; $index++) {
            try {
                $item = $items.Item($index)
                if ($item.PropertyAccessor.GetProperty($KeyProperty) -eq $key) { return $item }
            } catch { continue }
        }
        return $null
    }
}

function Get-Kst($time) {
    return $time.ToUniversalTime().AddHours(9).ToString('yyyy-MM-dd HH:mm:ss', [Globalization.CultureInfo]::InvariantCulture)
}

try {
    $request = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::ReadLine())) | ConvertFrom-Json
} catch {
    Write-Output 'PREPARE_FAILED'
    exit
}
if ($request.action -notin @('create', 'status', 'open', 'list')) {
    Write-Output 'PREPARE_FAILED'
    exit
}
foreach ($key in @($request.key) + @($request.keys)) {
    if ($null -ne $key -and "$key" -notmatch '^[a-z0-9-]{8,64}$') {
        Write-Output 'PREPARE_FAILED'
        exit
    }
}

try {
    if ($request.action -eq 'status') {
        # The periodic check never starts Outlook; it only looks while the administrator has Outlook open.
        $outlook = [Runtime.InteropServices.Marshal]::GetActiveObject('Outlook.Application')
    } else {
        $outlook = New-Object -ComObject Outlook.Application
    }
} catch {
    Write-Output $(if ($request.action -eq 'status') { 'NOT_RUNNING' } else { 'OUTLOOK_UNAVAILABLE' })
    exit
}

try {
    if ($request.action -eq 'list') {
        $accounts = $outlook.Session.Accounts
        $addresses = @(for ($index = 1; $index -le $accounts.Count; $index++) {
            $address = $accounts.Item($index).SmtpAddress
            if (-not [string]::IsNullOrWhiteSpace($address)) { $address.Trim() }
        })
        Write-Output ('ACCOUNTS ' + (ConvertTo-Json -InputObject $addresses -Compress))
        exit
    }
    $account = Find-Account $outlook $request.account
    if ($null -eq $account) {
        Write-Output 'ACCOUNT_MISMATCH'
        exit
    }
    $store = $account.DeliveryStore
    $drafts = $store.GetDefaultFolder(16)
    $sent = $store.GetDefaultFolder(5)
    $outbox = $store.GetDefaultFolder(4)
} catch {
    Write-Output 'PREPARE_FAILED'
    exit
}

if ($request.action -eq 'create') {
    try {
        # N07: the same term and stage gets one draft only; a draft with this key already present is reused.
        if ($null -ne (Find-ByKey $drafts $request.key)) {
            Write-Output 'DRAFTED'
            exit
        }
        $mail = $drafts.Items.Add(0)
        if (-not (Set-Sender $mail $account)) {
            $mail.Delete()
            Write-Output 'SENDER_MISMATCH'
            exit
        }
        $to = $mail.Recipients.Add($request.to)
        $to.Type = 1
        if (-not [string]::IsNullOrWhiteSpace($request.cc)) {
            $cc = $mail.Recipients.Add($request.cc)
            $cc.Type = 2
        }
        [void]$mail.Recipients.ResolveAll()
        $mail.Subject = $request.subject
        $mail.Body = $request.body
        $mail.PropertyAccessor.SetProperty($KeyProperty, $request.key)
        $mail.Save()
        Write-Output 'DRAFTED'
    } catch {
        Write-Output 'UNKNOWN'
    }
    exit
}

if ($request.action -eq 'status') {
    try {
        $result = @{}
        foreach ($key in @($request.keys)) {
            $item = Find-ByKey $sent $key
            if ($null -ne $item) { $result[$key] = 'sent:' + (Get-Kst $item.SentOn); continue }
            if ($null -ne (Find-ByKey $drafts $key) -or $null -ne (Find-ByKey $outbox $key)) { $result[$key] = 'draft'; continue }
            $result[$key] = 'missing'
        }
        Write-Output ('STATUS ' + (ConvertTo-Json -InputObject $result -Compress))
    } catch {
        Write-Output 'PREPARE_FAILED'
    }
    exit
}

try {
    $item = Find-ByKey $drafts $request.key
    if ($null -ne $item) {
        $item.Display($false)
        Write-Output 'OPENED'
    } elseif ($null -ne (Find-ByKey $sent $request.key)) {
        Write-Output 'SENT'
    } else {
        Write-Output 'MISSING'
    }
} catch {
    Write-Output 'PREPARE_FAILED'
}
