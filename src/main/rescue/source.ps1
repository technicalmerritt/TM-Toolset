# TM Rescue builder: copy the Windows files out of a library ISO into the build
# folder's Source folder, for PhoenixPE to build from (it wants an extracted ISO
# folder, not the .iso file). The ISO is mounted READ-ONLY and always dismounted
# again, unless it was already mounted before this script started.
#
# Paths come in environment variables, never on the command line:
#   TM_RSC_ISO   the ISO (main checked it is a file in the library's Windows folder)
#   TM_RSC_DEST  the build folder's Source folder (main made it, empty)
#
# Output: one JSON document on stdout: { ok, files } or { ok: false, error }.
# Native commands (robocopy) run with ErrorActionPreference Continue and are
# judged by $LASTEXITCODE (robocopy: below 8 is success).

$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false } catch { }

function Step([string]$m) { try { [Console]::Error.WriteLine('@@STEP@@' + ($m -replace '[\r\n{}]', ' ')) } catch { } }
function Emit($obj) { $obj | ConvertTo-Json -Depth 4 -Compress }

$iso = "$env:TM_RSC_ISO"
$dest = "$env:TM_RSC_DEST"
$mountedByUs = $false
$full = $null
try {
  if (-not $iso -or -not (Test-Path -LiteralPath $iso -PathType Leaf)) { throw 'The ISO was not found in the library.' }
  if (-not $dest -or -not (Test-Path -LiteralPath $dest -PathType Container)) { throw 'The build folder was not ready.' }
  $full = (Resolve-Path -LiteralPath $iso).ProviderPath

  Step 'Opening the ISO'
  $img = Get-DiskImage -ImagePath $full
  if (-not $img.Attached) {
    Step '#mounted'
    $img = Mount-DiskImage -ImagePath $full -Access ReadOnly -StorageType ISO -PassThru
    $mountedByUs = $true
  }
  $letter = $null
  for ($i = 0; $i -lt 20 -and -not $letter; $i++) {
    $v = Get-DiskImage -ImagePath $full | Get-Volume
    if ($v -and $v.DriveLetter) { $letter = "$($v.DriveLetter)" } else { Start-Sleep -Milliseconds 300 }
  }
  if (-not $letter) { throw 'Windows opened the ISO but gave it no drive letter. Close anything else using it and try again.' }
  if (-not (Test-Path -LiteralPath "$($letter):\sources\boot.wim")) { throw 'This ISO has no sources\boot.wim, so it is not a Windows installer.' }

  Step 'Copying the Windows files'
  $robo = Join-Path $env:SystemRoot 'System32\robocopy.exe'
  $ErrorActionPreference = 'Continue'
  & $robo "$($letter):\" "$dest" /E /R:1 /W:1 /XJ /NFL /NDL /NJH /NJS /NP | Out-Null
  $code = $LASTEXITCODE
  $ErrorActionPreference = 'Stop'
  if ($code -ge 8) { throw "Copying the files stopped (robocopy $code). Check there is enough free space, then try again." }

  $n = @(Get-ChildItem -LiteralPath $dest -Recurse -File -Force -ErrorAction SilentlyContinue).Count
  Emit ([ordered]@{ ok = $true; files = $n })
} catch {
  Emit ([ordered]@{ ok = $false; error = "$($_.Exception.Message)" })
} finally {
  if ($mountedByUs -and $full) { try { Dismount-DiskImage -ImagePath $full -ErrorAction SilentlyContinue | Out-Null } catch { } }
}
