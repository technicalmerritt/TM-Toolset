# Read-PackPlain.ps1
#
# A second, independent reader for the Backed scam pack (scam-pack.txt), written
# to answer one question: can the format be read by Windows PowerShell 5.1 with
# plain string operations and nothing clever?
#
# It uses only: ReadAllBytes, a byte loop, SHA256, BitConverter, Split on CR LF,
# StartsWith / Equals with Ordinal comparison, Substring, IndexOf and Length.
# No regular expressions, no ConvertFrom-*, no Invoke-Expression, no dot-sourcing,
# no network, and it writes nothing. The pack is treated as data, never run.
#
# It checks the file (size, ASCII only, line endings, the SHA-256 line), the
# layout (every line must be the one expected next) and the plain field rules
# (months, counts, lengths, the allowed characters). It does NOT repeat the
# phone-number and web-address rules: those are pattern work and live in the
# hand-over's reference block and in backed-pack.js.
#
# Use:   powershell -NoProfile -File Read-PackPlain.ps1 pack1.txt [pack2.txt ...]
# Prints, for each file:
#   FILE <name>
#   STATE ok            or   STATE bad
#   ERROR <code> <where>     (one or more, only when bad)
#   <key>=<value>            (only when ok)
#   END
# This is a test tool. It is not part of the app and is never shipped.

param(
    [Parameter(Mandatory = $true, ValueFromRemainingArguments = $true)]
    [string[]] $Path
)

Set-StrictMode -Version 2
$ErrorActionPreference = 'Stop'

$Ordinal      = [System.StringComparison]::Ordinal
$CrLf         = "`r`n"
$TrailerBytes = 82          # "[check]" CR LF "sha256=" 64 hex CR LF
$MaxFileBytes = 4096
$MaxLineChars = 320
$TextChars    = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789 .,:;!?''"()-'
$HexChars     = '0123456789abcdef'
$Digits       = '0123456789'
$LowerLetters = 'abcdefghijklmnopqrstuvwxyz'

function Test-OnlyChars([string] $Text, [string] $Allowed) {
    for ($n = 0; $n -lt $Text.Length; $n++) {
        if ($Allowed.IndexOf($Text[$n]) -lt 0) { return $false }
    }
    return $true
}

# 'YYYY-MM' from 2000 to 2099 gives a month count; anything else gives -1.
function Get-MonthIndex([string] $Month) {
    if ($Month.Length -ne 7) { return -1 }
    if (-not $Month.StartsWith('20', $Ordinal)) { return -1 }
    if ($Month[4] -cne '-') { return -1 }
    $year = $Month.Substring(0, 4)
    $mon  = $Month.Substring(5, 2)
    if (-not (Test-OnlyChars $year $Digits)) { return -1 }
    if (-not (Test-OnlyChars $mon $Digits)) { return -1 }
    $m = [int] $mon
    if ($m -lt 1 -or $m -gt 12) { return -1 }
    return ([int] $year) * 12 + $m - 1
}

# lower-case words joined by single hyphens, such as fake-support-number
function Test-TypeId([string] $Id) {
    if ($Id.Length -eq 0 -or $Id.Length -gt 48) { return $false }
    if ($Id.StartsWith('-', $Ordinal) -or $Id.EndsWith('-', $Ordinal)) { return $false }
    if ($Id.IndexOf('--', $Ordinal) -ge 0) { return $false }
    if (-not (Test-OnlyChars $Id ($LowerLetters + '-'))) { return $false }
    # No number spelt out in the id: three or more number words are refused
    # (added with the fix for the review finding; the same list as backed-pack.js).
    $numberWords = @('zero', 'oh', 'nought', 'nil', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'double', 'treble', 'triple', 'hundred',
        'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen',
        'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety', 'thousand')
    $count = 0
    foreach ($word in $Id.Split('-')) { if ($numberWords -ccontains $word) { $count++ } }
    return ($count -lt 3)
}

function Get-TextErrors([string] $Text, [int] $Max, [string] $Where) {
    $found = New-Object System.Collections.Generic.List[string]
    if ($Text.Length -eq 0) { $found.Add('empty ' + $Where); return $found }
    if ($Text.Length -gt $Max) { $found.Add('too-long ' + $Where) }
    if ($Text.IndexOf('@', $Ordinal) -ge 0) { $found.Add('email-address ' + $Where) }
    if (-not (Test-OnlyChars $Text $TextChars)) { $found.Add('bad-character ' + $Where) }
    if ($Text[0] -ceq ' ' -or $Text[$Text.Length - 1] -ceq ' ') { $found.Add('outer-space ' + $Where) }
    if ($Text.IndexOf('  ', $Ordinal) -ge 0) { $found.Add('double-space ' + $Where) }
    return $found
}

function Read-PackPlain([string] $File) {
    $errors = New-Object System.Collections.Generic.List[string]
    $fields = New-Object System.Collections.Generic.List[string]
    $result = @{ Errors = $errors; Fields = $fields }

    if (-not [System.IO.File]::Exists($File)) { $errors.Add('not-a-pack '); return $result }
    $info = New-Object System.IO.FileInfo($File)
    if ($info.Length -le $TrailerBytes -or $info.Length -gt $MaxFileBytes) { $errors.Add('file-size '); return $result }
    $bytes = [System.IO.File]::ReadAllBytes($File)
    if ($bytes.Length -le $TrailerBytes -or $bytes.Length -gt $MaxFileBytes) { $errors.Add('file-size '); return $result }

    # 1. Bytes: printable ASCII, CR and LF only.
    for ($n = 0; $n -lt $bytes.Length; $n++) {
        $b = $bytes[$n]
        if ($b -eq 13 -or $b -eq 10) { continue }
        if ($b -ge 128) { $errors.Add('not-ascii byte ' + ($n + 1)); return $result }
        if ($b -lt 32 -or $b -eq 127) { $errors.Add('control-character byte ' + ($n + 1)); return $result }
    }

    # 2. The last 82 bytes are the check block, and its hash covers everything before it.
    $bodyLen = $bytes.Length - $TrailerBytes
    $trailer = [System.Text.Encoding]::ASCII.GetString($bytes, $bodyLen, $TrailerBytes)
    $lead    = '[check]' + $CrLf + 'sha256='
    $given   = ''
    $trailerOk = $trailer.StartsWith($lead, $Ordinal) -and $trailer.EndsWith($CrLf, $Ordinal)
    if ($trailerOk) {
        $given = $trailer.Substring($lead.Length, 64)
        $trailerOk = Test-OnlyChars $given $HexChars
    }
    if (-not $trailerOk) { $errors.Add('no-check-line '); return $result }
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try { $hash = $sha.ComputeHash($bytes, 0, $bodyLen) } finally { $sha.Dispose() }
    $actual = [System.BitConverter]::ToString($hash).Replace('-', '').ToLowerInvariant()
    if (-not [string]::Equals($actual, $given, $Ordinal)) { $errors.Add('hash-mismatch '); return $result }

    # 3. Lines: CR LF only, none blank, none over-long.
    $body = [System.Text.Encoding]::ASCII.GetString($bytes, 0, $bodyLen)
    if (-not $body.EndsWith($CrLf, $Ordinal)) { $errors.Add('line-endings '); return $result }
    $lines = @($body.Substring(0, $body.Length - 2).Split([string[]] @($CrLf), [System.StringSplitOptions]::None))
    for ($n = 0; $n -lt $lines.Length; $n++) {
        $at = 'line ' + ($n + 1)
        if ($lines[$n].IndexOf([char] 13) -ge 0 -or $lines[$n].IndexOf([char] 10) -ge 0) { $errors.Add('line-endings ' + $at); return $result }
        if ($lines[$n].Length -eq 0) { $errors.Add('blank-line ' + $at); return $result }
        if ($lines[$n].Length -gt $MaxLineChars) { $errors.Add('line-too-long ' + $at); return $result }
    }

    # 4. Layout: each line must be the one expected next. $i is the line being looked at.
    $i = 0
    $count = $lines.Length
    # The value of "key=value" when line $i starts with "key=", otherwise $null. Does not move on.
    $valueOf = {
        param([string] $Key)
        if ($i -ge $count) { return $null }
        $prefix = $Key + '='
        if (-not $lines[$i].StartsWith($prefix, $Ordinal)) { return $null }
        return $lines[$i].Substring($prefix.Length)
    }
    $isLine = {
        param([string] $Want)
        return ($i -lt $count) -and [string]::Equals($lines[$i], $Want, $Ordinal)
    }

    if (-not (& $isLine '[pack]')) { $errors.Add('format line ' + ($i + 1)); return $result }
    $i++
    if (-not (& $isLine 'format=tm-backed-scam-pack')) { $errors.Add('format line ' + ($i + 1)); return $result }
    $i++
    if (-not (& $isLine 'version=1')) {
        $v = & $valueOf 'version'
        $code = 'format'
        if ($null -ne $v -and $v.Length -gt 0 -and (Test-OnlyChars $v $Digits)) { $code = 'version' }
        $errors.Add($code + ' line ' + ($i + 1)); return $result
    }
    $i++
    $made = & $valueOf 'made'
    if ($null -eq $made) { $errors.Add('unexpected-line line ' + ($i + 1)); return $result }
    $i++

    $hasAlert = $false
    $hasType  = $false
    $title = ''; $bodyText = ''; $expires = ''; $type = ''; $typeTitle = ''
    $how = New-Object System.Collections.Generic.List[string]
    if (& $isLine '[alert]') {
        $hasAlert = $true
        $i++
        $title = & $valueOf 'title'
        if ($null -eq $title) { $errors.Add('unexpected-line line ' + ($i + 1)); return $result }
        $i++
        $bodyText = & $valueOf 'body'
        if ($null -eq $bodyText) { $errors.Add('unexpected-line line ' + ($i + 1)); return $result }
        $i++
        $expires = & $valueOf 'expires'
        if ($null -eq $expires) { $errors.Add('unexpected-line line ' + ($i + 1)); return $result }
        $i++
        $t = & $valueOf 'type'
        if ($null -ne $t) {
            $hasType = $true
            $type = $t
            $i++
            $typeTitle = & $valueOf 'type_title'
            if ($null -eq $typeTitle) { $errors.Add('unexpected-line line ' + ($i + 1)); return $result }
            $i++
            while ($true) {
                $h = & $valueOf ('how' + ($how.Count + 1))
                if ($null -eq $h) { break }
                $how.Add($h)
                $i++
            }
        }
    }
    if (-not (& $isLine '[tips]')) { $errors.Add('unexpected-line line ' + ($i + 1)); return $result }
    $i++
    $tips = New-Object System.Collections.Generic.List[string]
    while ($true) {
        $t = & $valueOf ('tip' + ($tips.Count + 1))
        if ($null -eq $t) { break }
        $tips.Add($t)
        $i++
    }
    if ($i -ne $count) { $errors.Add('unexpected-line line ' + ($i + 1)); return $result }

    # 5. The plain field rules. (The phone-number and web-address rules are not repeated here.)
    $madeIndex = Get-MonthIndex $made
    if ($madeIndex -lt 0) { $errors.Add('month pack.made') }
    if ($hasAlert) {
        foreach ($e in (Get-TextErrors $title 60 'alert.title')) { $errors.Add($e) }
        foreach ($e in (Get-TextErrors $bodyText 300 'alert.body')) { $errors.Add($e) }
        $expIndex = Get-MonthIndex $expires
        if ($expIndex -lt 0) { $errors.Add('month alert.expires') }
        elseif ($madeIndex -ge 0) {
            $gap = $expIndex - $madeIndex
            if ($gap -lt 0 -or $gap -gt 3) { $errors.Add('alert-expiry alert.expires') }
        }
        if ($hasType) {
            if (-not (Test-TypeId $type)) { $errors.Add('type-id alert.type') }
            foreach ($e in (Get-TextErrors $typeTitle 90 'alert.type_title')) { $errors.Add($e) }
            if ($how.Count -lt 3 -or $how.Count -gt 5) { $errors.Add('how-count alert.how') }
            for ($n = 0; $n -lt $how.Count; $n++) {
                foreach ($e in (Get-TextErrors $how[$n] 200 ('alert.how' + ($n + 1)))) { $errors.Add($e) }
            }
        }
    }
    if ($tips.Count -gt 12) { $errors.Add('tip-count tips') }
    for ($n = 0; $n -lt $tips.Count; $n++) {
        foreach ($e in (Get-TextErrors $tips[$n] 160 ('tips.tip' + ($n + 1)))) { $errors.Add($e) }
    }
    if ($errors.Count -gt 0) { return $result }

    $fields.Add('made=' + $made)
    if ($hasAlert) {
        $fields.Add('alert.title=' + $title)
        $fields.Add('alert.body=' + $bodyText)
        $fields.Add('alert.expires=' + $expires)
        if ($hasType) {
            $fields.Add('alert.type=' + $type)
            $fields.Add('alert.type_title=' + $typeTitle)
            for ($n = 0; $n -lt $how.Count; $n++) { $fields.Add('alert.how' + ($n + 1) + '=' + $how[$n]) }
        }
    }
    for ($n = 0; $n -lt $tips.Count; $n++) { $fields.Add('tip' + ($n + 1) + '=' + $tips[$n]) }
    $fields.Add('sha256=' + $given)
    return $result
}

foreach ($file in $Path) {
    Write-Output ('FILE ' + [System.IO.Path]::GetFileName($file))
    $r = $null
    try {
        $r = Read-PackPlain $file
    } catch {
        # Never show the reason: it could repeat part of the file. A reader that fails must refuse.
        $r = @{ Errors = @('reader-failed '); Fields = @() }
    }
    if (@($r.Errors).Count -gt 0) {
        Write-Output 'STATE bad'
        foreach ($e in $r.Errors) { Write-Output ('ERROR ' + $e) }
    } else {
        Write-Output 'STATE ok'
        foreach ($f in $r.Fields) { Write-Output $f }
    }
    Write-Output 'END'
}
exit 0
