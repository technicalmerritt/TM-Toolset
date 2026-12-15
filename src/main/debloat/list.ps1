# TM Toolset - Debloat: list installed software (registry Win32 + UWP appx) and
# flag likely bloatware/trialware. Read-only. ASCII-only; plain arrays.
$ErrorActionPreference = 'SilentlyContinue'
$ProgressPreference    = 'SilentlyContinue'
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false } catch { }
trap { try { [Console]::Out.WriteLine('{"ok":false,"error":"list-failed","apps":[]}') } catch { }; exit 0 }
function Clean { param($s) if ($null -eq $s) { return '' } (("" + $s) -replace '[^\x20-\x7E]', ' ').Trim() }

# Known junk that is flagged even when its name also contains a keep-list word
# such as "Security", "Driver" or "Update" (antivirus trials, driver updaters).
$JUNK = @(
  @{ re = 'McAfee|Norton|Avast|AVG Tech|WebAdvisor'; why = 'Pre-installed AV trial - usually unwanted' },
  @{ re = 'Driver ?(Updater|Booster|Easy|Reviver)|DriverFix|DriverUpdate'; why = 'Driver-updater utility - usually unwanted' }
)
# Store apps are listed by package name (no spaces, e.g. Microsoft.BingNews), so
# they need their own patterns. Checked for Store apps only.
$APPXBLOAT = @(
  @{ re = 'CandyCrush|BubbleWitch|FarmHeroes|MarchofEmpires|HiddenCity|RoyalRevolt|DolbyAccess'; why = 'Pre-installed game / promo app' },
  @{ re = 'PrimeVideo|WPSOffice'; why = 'Promotional / bundled third-party app' },
  @{ re = 'HPJumpStart|DellCustomerConnect|DellDigitalDelivery|LenovoNow|LenovoWelcome|LenovoHints|ASUSGiftBox|AcerCollection|AcerJumpstart'; why = 'OEM bloat / promo' },
  @{ re = 'MicrosoftSolitaireCollection|BingWeather|BingNews|Microsoft\.GetHelp|Microsoft\.Getstarted|MixedReality|WindowsFeedbackHub|Microsoft3DViewer|Microsoft\.MSPaint$|Microsoft\.People$|ZuneVideo'; why = 'Optional Windows app most users do not need' }
)
# Patterns that mark something as likely bloat/trialware, with a reason.
$BLOAT = @(
  @{ re = 'WildTangent|Candy Crush|King\.com|Bubble Witch|Farm Heroes|March of Empires|Hidden City|Royal Revolt|Asphalt|Disney|Dolby Access|Hidden'; why = 'Pre-installed game / promo app' },
  @{ re = 'Booking\.com|Amazon|TikTok|Instagram|Facebook|LinkedIn|Netflix|Spotify|Prime Video|ExpressVPN|Keeper|WPS Office|Wondershare|CyberLink|Power2Go'; why = 'Promotional / bundled third-party app' },
  @{ re = 'HP JumpStart|HP Support Solutions|HP Documentation|myHP|Dell Customer Connect|Dell Digital Delivery|Lenovo Now|Lenovo Welcome|Lenovo Hints|ASUS GiftBox|Acer Collection|Acer Jumpstart'; why = 'OEM bloat / promo' },
  @{ re = 'Microsoft Solitaire|Xbox|MSN Weather|MSN News|Bing News|Get Help|Microsoft Tips|Mixed Reality|Feedback Hub|3D Viewer|Paint 3D|Microsoft People|Movies . TV|Groove'; why = 'Optional Windows app most users do not need' }
)
# Never-touch (system / genuinely useful) - keep these out of the bloat flag.
$KEEP = 'Edge|Defender|Visual C\+\+|\.NET|Runtime|Redistributable|Driver|Framework|Store|Security|Update|Phone Link|Sticky Notes|Snipping|Terminal|Notepad|Calculator|Photos|Camera'

function IsBloat {
  param($name, [switch]$Appx)
  foreach ($b in $JUNK) { if ($name -match $b.re) { return $b.why } }
  if ($name -match $KEEP) { return '' }
  foreach ($b in $BLOAT) { if ($name -match $b.re) { return $b.why } }
  if ($Appx) { foreach ($b in $APPXBLOAT) { if ($name -match $b.re) { return $b.why } } }
  return ''
}

$apps = @()
$seen = @{}

$regPaths = @(
  'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*',
  'HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*',
  'HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*'
)
foreach ($p in $regPaths) {
  # 'user' = installed for this user only (HKCU), which needs no administrator
  # rights to write. The app warns before running such an uninstaller elevated.
  $scope = 'machine'
  if ($p -like 'HKCU:*') { $scope = 'user' }
  foreach ($k in (Get-ItemProperty $p -ErrorAction SilentlyContinue)) {
    $name = Clean $k.DisplayName
    if (-not $name) { continue }
    if ([int]$k.SystemComponent -eq 1) { continue }
    $uninst = ''
    if ($k.QuietUninstallString) { $uninst = "$($k.QuietUninstallString)" }
    elseif ($k.UninstallString) { $uninst = "$($k.UninstallString)" }
    if (-not $uninst) { continue }
    $key = $k.PSChildName
    if ($seen.ContainsKey($name.ToLower())) { continue }
    $seen[$name.ToLower()] = $true
    $sizeMB = 0; if ($k.EstimatedSize) { $sizeMB = [int]([double]$k.EstimatedSize / 1024) }
    $apps += [ordered]@{
      kind = 'win32'; name = $name; publisher = Clean $k.Publisher; version = Clean $k.DisplayVersion
      sizeMB = $sizeMB; key = Clean $key; bloat = (IsBloat $name); scope = $scope
    }
  }
}

# -AllUsers so apps installed for the logged-in user are listed even when this
# runs elevated (where "current user" can be the admin/SYSTEM account, not the
# person whose machine is being debloated). Requires administrator rights.
foreach ($a in (Get-AppxPackage -AllUsers -ErrorAction SilentlyContinue)) {
  if ($a.IsFramework) { continue }
  if ($a.NonRemovable -eq $true) { continue }
  $name = Clean $a.Name
  if (-not $name) { continue }
  $apps += [ordered]@{
    kind = 'appx'; name = $name; publisher = Clean $a.Publisher; version = Clean ("$($a.Version)")
    sizeMB = 0; key = Clean ("$($a.PackageFullName)"); bloat = (IsBloat $name -Appx)
  }
}

$bloatCount = @($apps | Where-Object { $_.bloat }).Count
[ordered]@{ ok = $true; count = @($apps).Count; bloatCount = $bloatCount; apps = @($apps) } | ConvertTo-Json -Depth 5 -Compress
