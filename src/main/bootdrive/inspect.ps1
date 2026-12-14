# Boot drive: read what a Windows ISO contains, without booting it. READ-ONLY.
# Output is one JSON document on stdout.
#
#   -Path  D:\x\Win11.iso         the ISO to look at
#
# Whether the OOBE\BYPASSNRO script is inside the image is read with Windows' own
# DISM (/List-Image, read-only). DISM needs administrator rights; without them the
# answer is "not checked" (null).
#
# The ISO is mounted read-only (no admin needed), sources\install.wim or
# install.esd is located, and the image list is read from the WIM's XML block
# (plain UTF-16 text at the end of the file; nothing is decompressed). The ISO is
# dismounted again afterwards unless it was already mounted before we started.

param(
  [Parameter(Mandatory = $true)][string]$Path,
  [string]$ListFile = ''     # where DISM's file listing goes; the app deletes it afterwards
)

$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false } catch { }

function Step([string]$m) { try { [Console]::Error.WriteLine('@@STEP@@' + ($m -replace '[\r\n{}]', ' ')) } catch { } }
function Emit($obj) { $obj | ConvertTo-Json -Depth 6 -Compress }

# The XML block of a WIM/ESD file: header is 208 bytes, the XML resource entry is at
# offset 72 (7 bytes size, 1 byte flags, 8 bytes offset, 8 bytes original size).
function Read-WimXml([string]$File) {
  $fs = [IO.File]::Open($File, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
  try {
    $hdr = New-Object byte[] 208
    if ($fs.Read($hdr, 0, 208) -ne 208) { throw 'The Windows image file is too short.' }
    if ([Text.Encoding]::ASCII.GetString($hdr, 0, 5) -ne 'MSWIM') { throw 'The Windows image file has no WIM header.' }
    $sizeBytes = New-Object byte[] 8
    [Array]::Copy($hdr, 72, $sizeBytes, 0, 7)
    $size = [BitConverter]::ToInt64($sizeBytes, 0)
    $offset = [BitConverter]::ToInt64($hdr, 80)
    if ($size -le 0 -or $size -gt 64MB -or $offset -le 0 -or ($offset + $size) -gt $fs.Length) { throw 'The Windows image file has no readable image list.' }
    $buf = New-Object byte[] $size
    [void]$fs.Seek($offset, [IO.SeekOrigin]::Begin)
    $read = 0
    while ($read -lt $size) { $n = $fs.Read($buf, $read, [int]($size - $read)); if ($n -le 0) { break }; $read += $n }
    $text = [Text.Encoding]::Unicode.GetString($buf, 0, $read)
    return $text.TrimStart([char]0xFEFF)
  } finally { $fs.Dispose() }
}

$archNames = @{ '0' = 'x86'; '9' = 'x64'; '12' = 'arm64' }
$mountedByUs = $false
try {
  if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { throw "The file was not found: $Path" }
  $full = (Resolve-Path -LiteralPath $Path).ProviderPath   # .Path breaks network (UNC) paths

  Step 'Opening the ISO'
  $img = Get-DiskImage -ImagePath $full
  if (-not $img.Attached) {
    Step '#mounted'   # tells the app to dismount the ISO itself if this script is stopped
    $img = Mount-DiskImage -ImagePath $full -Access ReadOnly -PassThru; $mountedByUs = $true
  }
  $letter = $null
  for ($i = 0; $i -lt 20 -and -not $letter; $i++) {
    $v = Get-DiskImage -ImagePath $full | Get-Volume
    if ($v -and $v.DriveLetter) { $letter = "$($v.DriveLetter)" } else { Start-Sleep -Milliseconds 300 }
  }
  if (-not $letter) { throw 'Windows opened the ISO but gave it no drive letter. Close anything else using it and try again.' }
  $label = "$((Get-DiskImage -ImagePath $full | Get-Volume).FileSystemLabel)"

  $wim = $null
  foreach ($n in @('install.wim', 'install.esd', 'install.swm')) {
    $p = "$($letter):\sources\$n"
    if (Test-Path -LiteralPath $p) { $wim = $p; break }
  }
  if (-not $wim) { throw 'This ISO has no sources\install.wim or install.esd, so it is not a Windows installer.' }

  Step 'Reading the Windows version'
  $xml = $null
  # A failed [xml] cast puts the whole text in its error message, so never pass that on.
  try { $xml = [xml](Read-WimXml $wim) } catch { throw 'The Windows image list in this ISO could not be read. The ISO may be damaged; download it again.' }
  $images = @()
  foreach ($im in @($xml.WIM.IMAGE)) {
    $w = $im.WINDOWS
    if (-not $w) { continue }
    $ver = $w.VERSION
    $lang = "$($w.LANGUAGES.DEFAULT)"
    if (-not $lang) { $lang = "$(@($w.LANGUAGES.LANGUAGE)[0])" }
    $images += [ordered]@{
      index   = [int]$im.INDEX
      name    = "$($im.NAME)"
      edition = "$($w.EDITIONID)"
      arch    = if ($archNames.ContainsKey("$($w.ARCH)")) { $archNames["$($w.ARCH)"] } else { "$($w.ARCH)" }
      major   = [int]$ver.MAJOR
      build   = [int]$ver.BUILD
      ubr     = [int]$ver.SPBUILD
      lang    = $lang
    }
  }
  if (-not $images.Count) { throw 'The Windows image list in this ISO is empty.' }

  # Is the OOBE\BYPASSNRO script inside the image? DISM lists the image's files to a
  # temporary file (a few MB), which is searched and deleted. Limited to 3 minutes.
  $nro = $null
  $isAdmin = $false
  try { $isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator) } catch { }
  if ($isAdmin -and [int]$images[0].major -ge 10 -and [int]$images[0].build -ge 22000) {
    Step 'Looking for the OOBE\BYPASSNRO script'
    $list = if ($ListFile) { $ListFile } else { Join-Path ([IO.Path]::GetTempPath()) ("tm-bootdrive-" + [Guid]::NewGuid().ToString('N') + '.txt') }
    try {
      $dism = Join-Path $env:SystemRoot 'System32\dism.exe'
      $p = Start-Process -FilePath $dism -ArgumentList '/English', '/List-Image', ('/ImageFile:"' + $wim + '"'), ('/Index:' + [int]$images[0].index) -RedirectStandardOutput $list -WindowStyle Hidden -PassThru
      if ($p.WaitForExit(180000)) {
        $p.WaitForExit()
        # A real listing always contains \Windows\System32; anything else is a failed run.
        if (Select-String -LiteralPath $list -SimpleMatch '\Windows\System32\' -Quiet) {
          $nro = [bool](Select-String -LiteralPath $list -Pattern '\\oobe\\BypassNRO\.cmd\s*$' -Quiet)
        }
      } else { try { $p.Kill() } catch { } }
    } catch { $nro = $null }
    finally { Remove-Item -LiteralPath $list -Force -ErrorAction SilentlyContinue }
  }

  Emit ([ordered]@{
    ok            = $true
    imageFile     = [IO.Path]::GetFileName($wim)
    volumeLabel   = $label
    images        = $images
    bypassNroFile = $nro
  })
} catch {
  Emit ([ordered]@{ ok = $false; error = "$($_.Exception.Message)" })
} finally {
  if ($mountedByUs) { try { Dismount-DiskImage -ImagePath $full -ErrorAction SilentlyContinue | Out-Null } catch { } }
}
