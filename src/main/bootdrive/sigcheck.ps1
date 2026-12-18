# Storage drivers: signature checks for files downloaded from the makers. READ-ONLY.
# Output is one JSON document on stdout: { ok, files: [ ... ] }.
#
#   -Mode authenticode   Get-AuthenticodeSignature on each file (maker packs, catalogue
#                        CABs, driver .cat files). Main decides what is acceptable.
#   -Mode xmldsig        an enveloped XML signature (Lenovo's catalogue and package
#                        descriptors), with strict shape rules and a Code Signing chain.
#   -ListFile <file>     one absolute path per line (UTF-8), in TM Toolset's locked folder.
#
# Organisations (O=) and common names (CN=) are read one RDN per line from
# SubjectName.Format($true): only a line that STARTS with "O=" counts as an organisation,
# so a CN holding the text ", O=Dell Inc." cannot pose as one.
# Work is in functions; Main only runs when the script is not dot-sourced (tests stub
# Get-AuthenticodeSignature and Test-SignerChain).

param(
  [ValidateSet('authenticode', 'xmldsig')][string]$Mode = 'authenticode',
  [string]$ListFile
)

$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false } catch { }

$CODE_SIGNING = '1.3.6.1.5.5.7.3.3'
$DSIG_NS = 'http://www.w3.org/2000/09/xmldsig#'
$ALLOWED_TRANSFORMS = @(
  'http://www.w3.org/2000/09/xmldsig#enveloped-signature',
  'http://www.w3.org/TR/2001/REC-xml-c14n-20010315',
  'http://www.w3.org/TR/2001/REC-xml-c14n-20010315#WithComments',
  'http://www.w3.org/2001/10/xml-exc-c14n#'
)

# Printable ASCII only, capped.
function Get-Clean([object]$Value, [int]$Max = 300) {
  if ($null -eq $Value) { return '' }
  $s = ("$Value" -replace '[^\x20-\x7E]', '?').Trim()
  if ($s.Length -gt $Max) { $s = $s.Substring(0, $Max) }
  return $s
}

# Values of one RDN type (e.g. 'O', 'CN') from a certificate subject, one per line of
# SubjectName.Format($true). Surrounding double quotes are removed. Callers wrap in @().
function Get-RdnValues($Cert, [string]$Type) {
  $out = New-Object System.Collections.Generic.List[string]
  if ($null -eq $Cert) { return $out.ToArray() }
  $text = "$($Cert.SubjectName.Format($true))"
  foreach ($line in ($text -split "`r`n|`n|`r")) {
    $l = $line.Trim()
    if (-not $l.StartsWith($Type + '=', [System.StringComparison]::Ordinal)) { continue }
    $v = $l.Substring($Type.Length + 1).Trim()
    if ($v.Length -ge 2 -and $v.StartsWith('"') -and $v.EndsWith('"')) { $v = $v.Substring(1, $v.Length - 2).Replace('""', '"') }
    $out.Add((Get-Clean $v 200))
  }
  return $out.ToArray()
}

# True when the certificate's Enhanced Key Usage extension lists Code Signing.
function Test-CodeSigningEku($Cert) {
  if ($null -eq $Cert) { return $false }
  foreach ($ext in $Cert.Extensions) {
    if ($ext.Oid.Value -ne '2.5.29.37') { continue }
    $eku = New-Object System.Security.Cryptography.X509Certificates.X509EnhancedKeyUsageExtension -ArgumentList $ext, $ext.Critical
    foreach ($u in $eku.EnhancedKeyUsages) { if ($u.Value -eq $CODE_SIGNING) { return $true } }
  }
  return $false
}

# The list file: one absolute path per line.
function Read-PathList([string]$File) {
  if (-not $File -or -not (Test-Path -LiteralPath $File -PathType Leaf)) { throw 'The list of files to check was not found.' }
  $raw = Get-Content -Raw -Encoding UTF8 -LiteralPath $File
  $list = New-Object System.Collections.Generic.List[string]
  if ($null -eq $raw) { return $list.ToArray() }
  foreach ($line in ($raw -split "`r`n|`n|`r")) {
    $p = $line.Trim()
    if ($p) { $list.Add($p) }
  }
  return $list.ToArray()
}

function Test-GoodPath([string]$P) {
  return ([System.IO.Path]::IsPathRooted($P) -and $P.Length -le 259 -and $P.IndexOf([char]0) -lt 0)
}

# ---------------------------------------------------------------------------- authenticode

function Get-AuthenticodeResult([string]$P) {
  $r = [ordered]@{ path = $P; kind = 'file'; status = ''; orgs = @(); cns = @(); ekuCodeSign = $false; issuer = ''; thumbprint = ''; timeStamped = $false }
  if (-not (Test-GoodPath $P)) { $r.status = 'BadPath'; return $r }
  if (-not (Test-Path -LiteralPath $P -PathType Leaf)) { $r.status = 'Missing'; return $r }
  try {
    $s = Get-AuthenticodeSignature -LiteralPath $P
    $r.status = Get-Clean $s.Status 40
    $cert = $s.SignerCertificate
    if ($null -ne $cert) {
      $r.orgs = @(Get-RdnValues $cert 'O')
      $r.cns = @(Get-RdnValues $cert 'CN')
      $r.ekuCodeSign = [bool](Test-CodeSigningEku $cert)
      $r.issuer = Get-Clean $cert.Issuer 300
      $r.thumbprint = Get-Clean $cert.Thumbprint 64
    }
    $r.timeStamped = [bool]($null -ne $s.TimeStamperCertificate)
  } catch {
    $r.status = 'Error'
  }
  return $r
}

# ---------------------------------------------------------------------------- xmldsig

# Build the signer's chain for Code Signing, revocation checked online. A chain that
# fails only because revocation could not be checked (offline) is accepted as
# 'unchecked'; anything else (untrusted root, wrong usage, revoked, expired) fails.
function Test-SignerChain($Cert, $Extra) {
  $chain = New-Object System.Security.Cryptography.X509Certificates.X509Chain
  $p = $chain.ChainPolicy
  [void]$p.ApplicationPolicy.Add((New-Object System.Security.Cryptography.Oid $CODE_SIGNING))
  $p.RevocationMode = [System.Security.Cryptography.X509Certificates.X509RevocationMode]::Online
  $p.RevocationFlag = [System.Security.Cryptography.X509Certificates.X509RevocationFlag]::ExcludeRoot
  $p.UrlRetrievalTimeout = [TimeSpan]::FromSeconds(15)
  foreach ($c in @($Extra)) { if ($null -ne $c) { [void]$p.ExtraStore.Add($c) } }
  $built = $chain.Build($Cert)
  $statuses = @($chain.ChainStatus | ForEach-Object { Get-Clean $_.Status 60 })
  if ($built) { return @{ ok = $true; revocation = 'checked'; chain = $statuses } }
  $bad = @($statuses | Where-Object { $_ -ne 'RevocationStatusUnknown' -and $_ -ne 'OfflineRevocation' -and $_ -ne 'NoError' })
  if ($statuses.Count -gt 0 -and $bad.Count -eq 0) { return @{ ok = $true; revocation = 'unchecked'; chain = $statuses } }
  return @{ ok = $false; revocation = 'failed'; chain = $statuses }
}

function Test-IsCa($Cert) {
  foreach ($ext in $Cert.Extensions) {
    if ($ext.Oid.Value -ne '2.5.29.19') { continue }
    $bc = New-Object System.Security.Cryptography.X509Certificates.X509BasicConstraintsExtension -ArgumentList $ext, $ext.Critical
    return [bool]$bc.CertificateAuthority
  }
  return $false
}

function Get-XmlSignatureResult([string]$P) {
  $r = [ordered]@{ path = $P; kind = 'xml'; valid = $false; reason = ''; orgs = @(); cns = @(); ekuCodeSign = $false; revocation = ''; sigAlg = ''; chain = @() }
  if (-not (Test-GoodPath $P)) { $r.reason = 'bad path'; return $r }
  if (-not (Test-Path -LiteralPath $P -PathType Leaf)) { $r.reason = 'missing'; return $r }
  try {
    Add-Type -AssemblyName System.Security -ErrorAction SilentlyContinue
    $settings = New-Object System.Xml.XmlReaderSettings
    $settings.DtdProcessing = [System.Xml.DtdProcessing]::Prohibit
    $settings.XmlResolver = $null
    $doc = New-Object System.Xml.XmlDocument
    $doc.PreserveWhitespace = $true
    $doc.XmlResolver = $null
    $fs = [System.IO.File]::OpenRead($P)
    try {
      $reader = [System.Xml.XmlReader]::Create($fs, $settings)
      try { $doc.Load($reader) } finally { $reader.Dispose() }
    } finally { $fs.Dispose() }

    $sigs = $doc.GetElementsByTagName('Signature', $DSIG_NS)
    if ($sigs.Count -ne 1) { $r.reason = 'signature count'; return $r }
    $sig = $sigs.Item(0)
    if (-not [object]::ReferenceEquals($sig.ParentNode, $doc.DocumentElement)) { $r.reason = 'signature place'; return $r }

    $signed = New-Object System.Security.Cryptography.Xml.SignedXml -ArgumentList $doc
    $signed.LoadXml([System.Xml.XmlElement]$sig)
    $r.sigAlg = Get-Clean $signed.SignedInfo.SignatureMethod 120
    $refs = @($signed.SignedInfo.References)
    if ($refs.Count -ne 1) { $r.reason = 'reference count'; return $r }
    $ref = $refs[0]
    if ("$($ref.Uri)" -ne '') { $r.reason = 'reference uri'; return $r }
    # TransformChain is not IEnumerable, so PowerShell's foreach would see one object:
    # walk it by index.
    $tc = $ref.TransformChain
    for ($i = 0; $i -lt $tc.Count; $i++) {
      if ($ALLOWED_TRANSFORMS -notcontains "$($tc[$i].Algorithm)") { $r.reason = 'transform'; return $r }
    }

    $certs = New-Object System.Collections.Generic.List[object]
    foreach ($clause in $signed.KeyInfo) {
      if ($clause -is [System.Security.Cryptography.Xml.KeyInfoX509Data]) {
        foreach ($c in $clause.Certificates) { $certs.Add([System.Security.Cryptography.X509Certificates.X509Certificate2]$c) }
      }
    }
    $leaf = @($certs | Where-Object { -not (Test-IsCa $_) })
    if ($leaf.Count -ne 1) { $r.reason = 'certificate count'; return $r }
    $cert = $leaf[0]
    $r.orgs = @(Get-RdnValues $cert 'O')
    $r.cns = @(Get-RdnValues $cert 'CN')
    $r.ekuCodeSign = [bool](Test-CodeSigningEku $cert)
    if (-not $signed.CheckSignature($cert, $true)) { $r.reason = 'signature'; return $r }
    $others = @($certs | Where-Object { -not [object]::ReferenceEquals($_, $cert) })
    $ch = Test-SignerChain $cert $others
    $r.revocation = "$($ch.revocation)"
    $r.chain = @($ch.chain)
    if (-not $ch.ok) { $r.reason = 'chain'; return $r }
    if (-not $r.ekuCodeSign) { $r.reason = 'usage'; return $r }
    $r.valid = $true
  } catch [System.Xml.XmlException] {
    $r.reason = 'xml'
  } catch {
    $r.reason = 'error'
  }
  return $r
}

# ---------------------------------------------------------------------------- main

function Invoke-SigCheck([string]$CheckMode, [string]$File) {
  $paths = @(Read-PathList $File)
  $files = New-Object System.Collections.Generic.List[object]
  foreach ($p in $paths) {
    if ($CheckMode -eq 'xmldsig') { $files.Add((Get-XmlSignatureResult $p)) }
    else { $files.Add((Get-AuthenticodeResult $p)) }
  }
  return [ordered]@{ ok = $true; files = $files.ToArray() }
}

function Main {
  try {
    $res = Invoke-SigCheck $Mode $ListFile
    $res | ConvertTo-Json -Depth 6 -Compress
  } catch {
    [ordered]@{ ok = $false; error = (Get-Clean $_.Exception.Message 300) } | ConvertTo-Json -Depth 3 -Compress
  }
}

if ($MyInvocation.InvocationName -ne '.') { Main }
