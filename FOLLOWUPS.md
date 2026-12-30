# TM Toolset — follow-ups to test / decide later

Dev notes only. **Not shipped to the fleet** (the release zips stage specific `src/` files; this file is never included). A running list of things that need hardware, a live Windows box, or a decision from Jonny before they can be finished. We'll work through these in a dedicated testing session.

_Last updated: 2026-12-12 (first real Windows run of sections 13-15; fixes in 0.76.2)_

**Dev setup on Windows (12 Dec):** `npm install` doesn't run Electron's install
script (npm's allowScripts), and running `node node_modules/electron/install.js`
by hand under Node 26 downloads the zip but `extract-zip` silently writes only
the licence file. Fix: unzip `%LOCALAPPDATA%\electron\Cache\...\electron-v33.4.11-win32-x64.zip`
into `node_modules/electron/dist` and write `electron.exe` (no newline) to
`node_modules/electron/path.txt`. Start with
`node_modules\electron\dist\electron.exe . --tm-elevated` to skip the UAC relaunch
(non-admin), or run it from an elevated shell. Before 0.76.2 the UAC relaunch
under `npm start` opened Electron's empty default window.

---

## 1. PLD USB-C meter — current scale (needs the bench)
**File:** `src/renderer/board-power-ui.js` · **Status:** awaiting hardware measurement

The current-axis scale is self-contradictory. `PLD_A_SCALE = 0.0002` (1/5000), but the calibration note claims 5.1 V / 0.112 A at vRaw 1653 / iRaw ~124 — and 124 × 0.0002 = 0.0248 A, not 0.112 A (a ~4.5× discrepancy). The voltage scale (`PLD_V_SCALE = 0.003125`) is confirmed correct.

Most of the fault analysis uses scale-*invariant* ratios (sag %, swing, surges), so it still classifies correctly either way. Only two absolute thresholds depend on the scale: open-circuit `f.aMax < 0.004` and high-current `f.aMed > 0.05`.

**Bench procedure:** connect the PLD meter, put a known steady current (0.3–1.0 A mid-range) through the USB-C output via a load tester / series multimeter / known resistor, read the app's live "Amps" value, record **true vs shown**.

**Fix to apply once measured:** `k = true ÷ shown` → set `PLD_A_SCALE = 0.0002 × k`, multiply both absolute thresholds (`0.004`, `0.05`) by `k` to preserve every existing classification, and correct the calibration comment.

## 2. Make the GitHub repo private (deferred update-hardening)
**Status:** decision + migration needed · deferred earlier to keep shipping features

The repo `technicalmerritt/tm-toolset` is public, and the auto-updater fetches `update/latest.json` + the release zip from it over plain public HTTPS. Making the repo private is the security improvement we flagged, **but it breaks the updater unless we also:**
- give the updater an auth token (or a token-less signed mirror) to fetch `latest.json` and the zips, and
- store/rotate that token on the fleet safely (must never be logged or synced — same invariant as the Syncro key).

Already in place: self-update verifies SHA-256 (fail-closed) and guards zip-slip. So the remaining win from going private is mainly hiding source + release history, at the cost of updater auth complexity. **Decide:** private + authenticated updater, vs. keep public but sign releases. Revisit together.

## 3. Windows spot-check of the 0.70.72 PowerShell batch
**Status:** can't run PowerShell in the Linux build container — needs a real Windows box

Structurally validated only (brace balance, ASCII-only, LF, path confinement). Please spot-check on a healthy PC:
- System scan → no false drive-fail flag on a healthy disk
- Privacy: apply a tweak + rescan → shows "private" and a truthful restore-point result
- Debloat: list + uninstall one app
- Crash: decode a 32-bit dump if one is available

---

## 4. Windows spot-check of the 0.70.77 PowerShell batch
**Status:** structurally validated only (can't run PowerShell in the Linux build container) — needs a real Windows box

The deep-audit sweep (six reviewers over the ~28 renderer + ~25 PowerShell modules not covered by 0.70.62–0.70.74) is complete. 18 findings; all confirmed against the code and fixed in 0.70.76 (JS) and 0.70.77 (PowerShell). The PowerShell fixes need a live spot-check:
- **Diagnose → recent problems:** category counts are now real (were all showing the same number). Check a PC with a mix of event types shows different, plausible counts.
- **Disk Cleanup:** "space freed" is now the re-measured delta; run with a browser open (locked cache) and confirm the freed figure is realistic, and file counts look right.
- **Fake-drive capacity test:** on a drive where `Get-Volume` can't read the volume, "Reported size" shows **Unknown**, not 0 bytes.
- **Parts make/model + Information inventory:** vendor strings with ®/™/accents display correctly (UTF-8), and the make/model detector returns a clean result on a VM/headless SKU (no `WmiMonitorID`).
- **Backup unmount:** only ever removes its own `TM-WIM-*` temp folder.

## 6. Broader emoji → line-icon sweep — DONE (0.72.1)
Sidebar (0.70.79), top bar and dashboard (0.70.90), then every in-content
colour emoji (0.72.1, shared `icons.js` / `TMIcon`). What remains are plain
text symbols (⚠ ✓ ✕) inside status lines; they render in the text colour,
not as colour emoji, so they were left on purpose.

## 7. Windows bench check of GPU live sensors (0.71.0)
**File:** `src/main/gpu/collect-gpu-live.ps1` · **Status:** never run on Windows (Linux build container). The streaming path (main) and the panel (renderer) are covered by scripted tests against a fake collector; the PowerShell itself is only structurally checked (ASCII-only, balanced braces).

GPU tab -> Live sensors -> Start monitoring:
- **NVIDIA card:** all eight tiles fill and move under load (temp, utilisation, power vs limit, core/memory clock, fan, VRAM, PCIe link).
- **AMD or Intel (integrated counts):** utilisation and VRAM in use fill and move; the other six tiles read "n/a".
- **Over RDP:** GPU counters can behave differently in a remote session; confirm it reads or stops cleanly.
- If the panel stops after 20 s with "no readable sensor data", the Windows counter read is failing - note the Windows language (counter names are English-only; a locale-independent lookup is a possible follow-up).

## 8. Remaining GPU-tab ideas (not started)
From the original GPU plan, after live sensors: launch an installed DDU / OCCT from the tab, PCIe-link-under-load check, live pricing for upgrade targets via the parts search, a curated GPU compatibility list.

## 9. Windows check of the battery finder (0.72.0)

Tested in a browser with mocked Windows data only. On a real laptop, open
the Battery tab and confirm: the model line fills in (from Parts' "this PC"
detection), the fitted pack's reported id turns into a sensible part number
(Dell `DELL 1VX1H93` → `1VX1H`, HP `SS03050XL` → `SS03XL`, Lenovo FRU),
"Check live prices" returns prices, and "Quote this battery in Parts" opens
Parts with the number. A pack that reports only "Primary" should say so and
let you type the number from the label.

## 10. Amber status text on light themes — DONE (0.73.2)
Status text now uses `var(--warn-text|--ok-text|--bad-text|--info-text, <original>)`;
theme.js sets darker shades on light themes only (and a darker `--danger`) and
removes them on dark ones, so dark themes are pixel-identical. Canvas charts
(Board Repair power graph) still use fixed colours on their own dark plot.

## 11. PC Builder: first run with real Target keys (0.73.0)

Built and tested against mocked Target responses and the public in-store builder's
product list. On the shop PC (with Target keys saved in Parts & Quotes), open PC Builder
and check: every part type loads (Target's area names are matched by description, with a
fallback to the stock-code prefix: PR, MB, SD, HD, GR, PS, CA, FA, SW); product photos
appear with the white background removed; "Pick a build" gives sensible builds; Save quote
posts to the ticket; "Put parts in my Target basket" creates a basket (it only ever uses
CREATE, never SUBMIT); the delivery address in PC Builder settings is filled in first.
Questions for Target (build service via XML, rate limits, photo use, spec fields in the
product feed) are drafted in the session scratchpad as target-questions-email.txt.

## 12. Battery cross-reference: remaining research — DONE (11 Dec)
The 17 Dell models were re-researched and every pack adversarially checked
against Dell spec sheets and seller pages; all held up, with fixes (drive-bay
caveats on the long 4-cell packs, the G15 5520 69KF2/8FCTC pair fitting any
unit, WJPC4 belonging to the YRDD6 pack, 1PP63 removed from the 63Wh 7FMXV).
battery-packs.json now covers 189 laptops / 144 packs with nothing unverified.
The bundled copy in src/main/parts ships with the next app release.

## 13. Windows check of the Battery tab rework (0.73.5)
battery.ps1 was changed (unknown-value handling, per-battery try, -LiteralPath,
stale temp cleanup, live BatteryStatus fields, raw report handed to main) and
tested only under PowerShell 7 on Linux with stand-ins fed eight real battery
reports. On a Windows laptop (PowerShell 5.1): open Battery, confirm the card,
Refresh, Send to Syncro, and that %TEMP% has no tm_batt_*.xml afterwards. Also
try a two-battery ThinkPad if one comes in, and a desktop.
0.74.0 adds: the live power line (charging watts from root\wmi BatteryStatus),
"Open full Windows report" (powercfg /batteryreport to %TEMP%, opened in the
browser) and the capacity history chart. Check the watts look sensible while
charging and on battery, and that the report opens.

**Tested 12 Dec on a Dell XPS 15 9520 (PS 5.1, one pack, charging), non-elevated:**
card, Refresh, live line (15-20 W charging, matches BatteryStatus ChargeRate),
Open full Windows report all work; no tm_batt_*.xml left in %TEMP%. (powercfg
itself leaves %TEMP%\battery-report.xml on every /batteryreport run; not ours.)
Fixed in 0.76.2: the history chart never appeared with ~2 months of history
(span measured between month-end points) and its "short history" note was dead
code; plugged-in-but-discharging now has its own state; two-pack charge %.
**Still to do:** Send to Syncro (not pressed: posts to a live ticket), on-battery
watts, a two-battery ThinkPad (two-pack charge only tested with stub data), a desktop,
and the new "draining" state on an underpowered USB-C charger.


## 14. Windows check: PC Builder redesign, saved builds and PDF handout (0.75.0)

Tested here with mocked Target data in Chromium; needs a real Windows run with live Target keys:

- **Photos and zoom:** photos on white tiles in the build list, picker, case gallery and customer view; the zoom button opens the viewer, ← → step through, Esc closes and focus returns.
- **Margins:** Settings shows the researched per-part markups (processor 6% … case 25%); an older tools.json with a single 15% markup now uses the per-part defaults.
- **Profit check:** "We build it" / "Target builds it" switch is remembered; the figures add up against a real Target quote (delivery under £500, £35 build charge).
- **Locks:** lock the graphics card and case, then Pick a build: both stay.
- **Saved builds:** Save build… under a customer name, close the app, reopen: the build is listed and opens with today's prices; a discontinued part is named and left empty. `pcb-builds.json` sits in the data folder on the stick.
- **History:** picking, changing parts (after 45 s), saving a quote and making a PDF each add or refresh one history entry; nothing older than 60 days.
- **PDF handout:** the save dialog opens in Documents with a sensible name; the PDF opens in the default viewer, fits one A4 page, shows the logo from Branding (or the default logo), shop phone/email/address from PC Builder settings, photos, no trade prices or Target codes. Try with no internet (photos missing, PDF still made).

**12 Dec:** still no Target keys on the test PC, so none of the above was run live; the
tab loads cleanly and shows the keys screen. A code review fixed in 0.76.2: the Oaklands
preset logo was replaced by the TM logo on the handout (and another shop name without a
logo now prints as text); a part type that failed to load counted as "no longer sold";
PDF/Save as from a Builds row during Refresh stock gave the wrong message or saved the
build on screen; overlapping catalogue-cache writes could race. Check the Oaklands handout
and a Target load failure (e.g. go offline after loading) when keys are available.

## 15. Windows check: drive optimisation in Drive Health (0.76.0, reworked 0.76.1)

Tested here with stand-in Windows commands under PowerShell 7 and mocked drive data in Chromium; needs a real Windows run (the shipped app always runs as administrator):

- **Status:** TRIM on/off for the PC and the weekly "Optimize Drives" task on/off show once, on the first drive. Each drive shows "Last optimised N days ago (TRIM / defragmented)" from the storage optimiser's Application-log event 258: compare with Defragment and Optimize Drives (dfrgui) "Last run".
- **Fragmentation:** "Check fragmentation" uses Windows' own analysis (Win32_Volume DefragAnalysis), falling back to `defrag D: /A` ("Total fragmented space = N%"). Compare the figure with dfrgui's "Current status". Note how long the check takes on a large drive.
- **Actions:** Optimise now (TRIM) on an SSD; Defragment now on a hard drive asks first, shows Windows' progress messages in the card and the top-bar activity list, then checks the new level automatically. "Turn TRIM back on" only reports success if Windows now says TRIM is on.
- **Refusals:** no defragment is ever offered or run on an SSD; no TRIM on a hard drive.
- **Syncro:** a drive's note lists the work done (e.g. "D: defragmented, 22% → 3%", "C: TRIM run 10:41"); PC-wide settings appear once, and in a single-drive note only for the drive that holds Windows.

**Tested 12 Dec (XPS 15 9520, one NVMe SSD C:, no hard drive, non-elevated):** `-Action info`
returns in ~4.7 s and matches drives-opt.js field for field; the card shows TRIM On, weekly
task On, last started "Not recorded", C: SSD "No record", actions disabled with the
admin note. Those blanks are true: ScheduledDefrag has never run on this PC (result
267011) and there are no Microsoft-Windows-Defrag events at all. `analyse` refuses
without admin; an unknown letter says "not found". Fixed in 0.76.2: UTF-8 output
(non-English Windows messages and defrag progress were garbled to U+FFFD; proven with a
scratch script through ps-runner).

**Tested 14 Dec (same PC, elevated):** `-Action retrim -Letter C` returned
`{"ok":true,"letter":"C","action":"retrim"}`. `info` then gave `lastOptimised` =
`{"when":"2026-12-14T09:39:33.61…","kind":"trim"}` both elevated and non-elevated, so the
event-258 parsing works without admin. drives-opt.js shows that as "today (TRIM)"; the
7-digit fraction parses fine in JS. Seen in the script output only: the app had relaunched
itself elevated without the debug port, so the card itself wasn't checked. **Still to do:**
press Optimise now (TRIM) in the app (progress text, auto refresh, Syncro note), and
everything on a PC with a hard drive (analyse via WMI vs dfrgui, defrag progress, Syncro note).

**0.77.0 (14 Dec):** the owner's main PC showed "No record" in 0.76.2 although dfrgui had a
date. Event 258 isn't reliable: this laptop had a run on 12 Dec
(`LastRunFullDefragTime`) with no event at all. The date now comes from the same place
dfrgui reads, `HKLM\SOFTWARE\Microsoft\Dfrg\Statistics\Volume{GUID}\LastRunTime` (16-byte
SYSTEMTIME, readable without admin), matched to letters through `Get-Volume` `.Path`.
Event 258 only adds "(TRIM)" / "(defragmented)" when it's within 10 minutes; otherwise the
row says "Last run" because Windows updates that date after an analysis too. The Issue
Scanner now reports TRIM off, weekly task off, an SSD not trimmed for over 30 days, or no
record (button opens dfrgui). **Still to check:** the SYSTEMTIME is assumed to be UTC.
Tested only in December (UK time = UTC), so compare the app with dfrgui's "Last run"
during British Summer Time; at worst it's an hour out. Also check "Last run" on the main PC
now matches dfrgui.

## 16. Boot drive tab (0.78.0): stage 1 is the Windows ISO library only

Built and tested on the Windows 11 test laptop on 14 Dec. Stage 1 lists, checks, adds and
removes Windows ISOs in one folder (`<stick>:\TM-Boot\Windows` on a USB stick, or
`TM-Toolset-Data\Boot-Library\Windows` / a chosen folder on a PC), with a manifest
(`bootdrive.json`) holding build, SHA-256, date added and bench results. Nothing in it
formats or repartitions a drive.

**Tested for real:** Microsoft's release-information page and checksum tables fetched and
parsed live; `inspect.ps1` against an ISO built from this laptop's own Winre.wim (a real
WIM: build, language and architecture read correctly, ISO dismounted afterwards); copy with
checksum, cancel (no `.part` left), duplicate refusal, in-place check of a hand-copied
file, remove, bench result; bad file names refused; cancel while the ISO is being read (stops
in under a second and the ISO is dismounted); leftover `.part` files cleared; two bench
results saved at once; a damaged manifest record. Two independent review passes were run
and their confirmed findings fixed (library folder can no longer be a drive root or inside
Windows; file names are only accepted if the file is really in the folder).

**Tested with a real ISO and a real stick (14 Dec, afternoon):**
- "Get Windows 11…" opens Microsoft's download page in a locked-down window inside the
  app (sandboxed, Microsoft hosts only, throwaway session). The owner made the three
  choices; the app caught the 8.4 GB download into `Incoming`, read it, matched
  Microsoft's checksum ("Genuine") and filed it as
  `Windows11_26H2_26300.9457_en-US_x64.iso`. Cancel closes the window and leaves nothing.
- Real ISO facts: 11 images (Home/Education/Pro shown), `install.wim`, and
  `\Windows\System32\oobe\BypassNRO.cmd` **is present** in retail 26H2 (26300.9457).
  The DISM check took about 19 s as admin. Whether typing it still works at OOBE is a
  bench test; record it on the card.
- Run from a new Kingston DataTraveler 64 GB (FAT32 as shipped): stick mode detected,
  the 8.4 GB ISO refused with the FAT32 message in under 2 s, a 0.6 GB ISO copied in 45 s
  (about 14 MB/s). Sticks ship FAT32, so stage 2 must reformat (Ventoy uses exFAT).
- The Downloads watcher lists a finished Chrome download and hides it once the same
  file is in the library.

**Still not tested:**
- A Windows 10 ISO, an `install.esd` image, an ARM64 ISO, the English International
  ISO (the test download was en-US by mistake).
- The in-app download when Microsoft's page changes or refuses the app's window; the
  fallback is the "open Microsoft's page in my browser" link plus the Downloads watcher.
- A Ventoy stick (detection in `context.ps1`), since none exists yet.

**Stage 2: "Make a bootable stick" (0.79.0):**
- Files: `src/main/bootdrive/stick.js`, `sticks.ps1`, handlers `bootdrive:sticks` and
  `bootdrive:make` in main, `src/renderer/bootdrive-make-ui.js`.
- Ventoy is pinned (1.1.19, SHA-256 in `stick.js`, confirmed against GitHub's digest on
  14 Dec), downloaded at run time into `<data>\Ventoy`, never shipped. Moving the pin
  is a TM Toolset release. It is unpacked into an admin-only folder under
  `%SystemRoot%\Temp` and run as `Ventoy2Disk.exe VTOYCLI /I|/U /PhyDrive:N`
  (never `/NoUSBCheck`), MBR, Secure Boot support on.
- Guards: USB removable media only; never the disk the app, its data, the library or
  temp is on; typed `ERASE <letter>`; a fingerprint of what the screen showed; a full
  re-list and a single-disk re-check right before the write; a Ventoy stick is never
  erased; someone else's Ventoy stick keeps its own `ventoy.json`.
- Two review rounds (5 reviewers, each finding verified) found 27 issues; all fixed
  except: read-back check may be served from Windows' file cache (so it proves less
  than it says); "TM Toolset and your settings" is ticked by default (owner's call).
- Tested on the owner's Kingston DataTraveler (57.7 GB, D:) on 14 Dec: refusals (wrong
  phrase, unknown stick, stale fingerprint, bad file name); a full erase and make (Ventoy
  1.1.19, layout checked, 8.4 GB installer copied and checksum matched); the add-only
  update on the finished stick (installer skipped, boot loader left alone).
- **Not tested:** booting a PC from the stick (Secure Boot key enrolment); whether
  `VTOY_WIN11_BYPASS_NRO` still gives a local account on 26H2; copying the app itself
  (only possible from a packaged build); the saved-keys copy to a real stick (the screen
  was checked in a non-admin copy only).
- Saved keys and settings: a tick-box, on by default. Ticking it copies this PC's
  `tools.json` onto the stick each time, replacing the one already there.

**"Your USB sticks" on the Boot drive home page (0.80.0):**

- Each plugged-in stick gets a card: boot loader, installers, which TM Toolset is on
  it, and whether its keys and settings match this PC's. Buttons add or update TM
  Toolset (`bootdrive:toolset`, never erases), copy the settings, or open the Make
  screen with that stick chosen. A summary at the top lists what needs doing, with one
  button to update every stick (that button never copies keys).
- The app copy (here and in Make) now uses `original-fs`: Electron's own fs cannot copy
  `resources\app.asar`, so the 0.79.x "TM Toolset" tick-box would have failed in a packed
  build. A `.tm-copying` marker in `<stick>:\TM-Toolset` marks an unfinished copy.
- Links (symlinks, junctions) on the stick where TM Toolset's folders or files go are
  refused, never written through.
- Tested: unit tests; the page code against made-up sticks in a headless browser (all
  card states, batch update, confirms); a real copy of the packed build folder into a
  scratch folder with the app's runtime (285 MB, sizes matched, archive included);
  planted junctions refused; the real app with no stick plugged in.
- **Not tested: any of it against a real stick** (the Kingston was not plugged in), and
  not from an installed build. First bench run: Add TM Toolset to the Kingston from the
  installed app, then start TM Toolset from the stick.
- Not built: updating the stick the app is running from; erasing a Ventoy stick; GPT.

**"Other boot tools" (0.81.0):**

- A catalogue in `src/main/bootdrive/tools.js` of eight free tools (Memtest86+, Hiren's
  BootCD PE, Rescuezilla, Clonezilla, GParted Live, ShredOS, Linux Mint, Windows 10). Each
  card opens the maker's own download page; TM Toolset never downloads them itself.
- The technician adds the ISO (or the Memtest86+ zip) from the Downloads folder or
  anywhere else. It is copied into `<library>\Tools` and its SHA-256 recorded under
  `tools` in `bootdrive.json`. There is no publisher checksum check: the recorded hash
  is compared again whenever a tool is copied to a stick. Zips are unpacked in the
  system temp folder, never inside `TM-Boot`.
- Make a bootable stick ticks every tool by default and copies them to
  `<stick>:\TM-Boot\Tools`. Ventoy's search root is now `/TM-Boot` (was
  `/TM-Boot/Windows`); the menu names each tool. `TM-Boot\Incoming` gets a
  `.ventoyignore` and is cleared when the list loads. Sticks made before 0.81.0 keep the
  old root until they are made again. When the app runs from a stick, adding or removing
  a tool rewrites that stick's `ventoy.json` straight away.
- Windows 10 is a link only: its ISO goes in through Add a Windows ISO.
- Tested: unit tests against the makers' real file names; the real app (dev copy, not
  elevated) adding a made-up ISO and a zipped one, refusing an empty zip and duplicates,
  then removing both; the page and the Make screen tick rows in a headless browser.
- **Not tested: copying tools to a real stick and booting each tool from Ventoy.** Bench
  run: download two or three tools, make the Kingston again, boot a PC from it and check
  each menu entry starts.

**Later:** MemTest86 Pro (bring-your-own file), Medicat detect-only (its authors say it
isn't for commercial use, so never auto-download it).

## 17. PC Builder: what the extra money buys (0.82.0)

In the part picker, every part that is not the one in the build now carries a note:
the change in customer price against the part in the build, a verdict (worth it /
little gain / saves money but…), what the listing says you gain or lose, and what that
means in use (frame rates before and after in the games picked, room for games, cores
or memory against the uses picked). The part in the build shows its own frame rates.

- The wording comes from `compare()` and `nowFps()` in `pcbuilder-engine.js`; the
  picker only lays it out (`cmpBlock` in `pcbuilder-ui.js`). It uses the customer price
  only and never names a trade price or supplier code, so it also shows in Customer view.
- Frame rates are the app's existing estimate. Where a listing gives no figure (cooler
  noise, an unidentified graphics chip) the note says so and makes no claim.
- Contrast: the note's own grey and status text is mixed towards the main text colour
  in `styles.css`, so it reaches 4.5:1 on the part rows in every built-in theme. Themes
  themselves are unchanged.
- Parser fixes that the note relies on (`pcbuilder-parse.js`): a power supply's 80 Plus
  tier is read from the words next to "80 Plus" first (so "Silver coating" is no longer a
  rating, and "80 PLUS White" counts as the basic certificate); "Non-modular" now reads
  as fixed cables, and a listing that says nothing reads as unknown rather than fixed;
  Bronze or Silver from a well-known maker counts as a good unit; a case is only
  "sound-damped" when the listing says so, not because the maker is be quiet!.
- The note makes no claim from silence: no "not certified" when a listing just names no
  rating, no noise or loading-time claims without figures, no frame rates when the
  processor or built-in graphics has no performance figure, and no comparison at all for
  a part with no price. Cooler advice follows what the processor listing says about a
  cooler in the box (yes, no, or not stated).
- **Open, needs a sample first:** app-wide, grey text (`--text-dim`) on raised rows in
  light themes is about 3:1, and status text about 4:1, below the 4.5:1 target. A fix in
  `theme.js` was tried and taken out because it made the Board Power chart text
  unreadable on light themes and flattened grey into black on mid-tone custom themes.
  A proper fix needs a visual sample and approval.
- Tested in the Linux container: engine tests (every verdict rule, plus every catalogue
  part swapped into several builds); the picker in a headless browser in dark and light
  themes and at 820 to 1000 px widths; text contrast in every built-in theme; screen
  readers hear "Better:" or "Worse:" before each coloured item. A second independent
  review found a few more problems (power supply headroom ranked below efficiency, an
  undersized cooler in the build not spotted, a game picked hiding a video-editing
  shortfall, the processor note quoting the wrong frame rate, a SATA drive counted as
  using an M.2 slot); all are fixed and covered by tests.
- Kept as approved in the sample: a bigger drive is "Worth it for these games" once the
  picked games and Windows fill half the current drive, even if it still has room for a
  few more big games. Say if that should only trigger when the drive is nearly full.
- Not changed (older code, outside this feature): the upgrade check in `upgradeOf()`
  still says "No spare M.2 slot" when the build's only drive is a 2.5-inch SATA SSD.
- **Not tested: on Windows, in the packed app, or against live Target stock.** The mock
  catalogue's prices are not real, so the first real session should check that the
  verdicts read sensibly at real prices (the "big jump in price" and "cheaper part does
  the same" rules depend on them), and that listings with odd titles do not produce a
  wrong spec line.

## 18. Emsisoft blocked the app at launch, and full paths for system programs (0.82.1)

Emsisoft Business Security showed "intercepted an exploit attempt … TM Toolset.exe" the
moment the app opened (an unzipped 0.66.2 portable copy in Downloads). A static review of
what the app starts by itself at launch found, in order:

- `net session` (elevation check), then `reg query … MachineGuid` (licence ID).
- The Overview tab runs five PowerShell scripts at once: drives, battery, crash, devices,
  net. It runs them whichever tab is restored. All use `-ExecutionPolicy Bypass`.
- About 1 s after load, prefetch.js runs collect-inform (fast, then full), the privacy scan
  and the debloat list, one after another.
- `drives.ps1` is the most exploit-like step: `Add-Type` compiles C# (csc.exe, DLL in
  %TEMP%), opens `\\.\PhysicalDriveN` read/write and sends SMART and SCSI pass-through
  IOCTLs, including JMicron data-out commands to USB bridges.
- Only when not elevated: a hidden PowerShell with `-EncodedCommand` running
  `Start-Process -Verb RunAs`. The packed build is always elevated, so this should not run.

Which of these Emsisoft reacted to is not known. Its log on that PC names the blocked
action. **Do not change scripts just to get past antivirus.** The fixes are a monitoring
exclusion in the Emsisoft Cloud Console (exclusions are not set from Syncro policies), a
false-positive report to Emsisoft, or code signing (owner's decision; costs money).
Possible later decision for the owner: stop the Overview checks and the prefetch queue
running on every launch, and run them when the tab is first opened instead.

Fixed in 0.82.1 (security hardening, no visual change): every program main.js started by
a bare name (`net`, `reg`, `expand.exe`, `shutdown.exe`, `cmd.exe`, `powershell.exe`)
now uses its full System32 path. Node on Windows looks in the current folder before PATH,
and the app runs as administrator. The PowerShell fallback in ps-runner.js and
startup.js is now the full default path, never the bare name. `isElevated()` remembers a
"yes" (a launch runs `net session` once instead of two or three times) but re-checks a
"no", because `net session` also fails while the Server service is starting. The detached
launches for "Run as administrator" and "Restart to recovery" now handle a failed start
instead of crashing the main process.

- **Windows check:** launch the packed app and confirm the admin banner, licence status,
  "Run as administrator" (from `npm start`), Backup's "Restart to recovery" and the
  driver CAB extract still work.

## 19. Collapsible menu and Customer view full width (0.83.0)

Built from the approved sample (owner approved it as shown; the optional "Full screen"
button was not in the sample and was not built). New file `src/renderer/nav-rail.js`.

- Top-bar button at the far left, or Ctrl+B: full menu (212px) ↔ icons only (60px).
  Saved per PC in localStorage `tmNavRail`. Windows narrower than 1100px drop to icons
  without changing the saved choice.
- Icons only: names stay for screen readers (`.tab__text`, visually hidden); a label
  shows beside an icon on hover or keyboard focus (`.nav-tip`, fixed on `<body>` because
  the menu scrolls); group names become thin lines and stop being focusable; every item
  shows even in collapsed groups, and opening one leaves the collapsed groups alone.
  Count badges shrink to the icon's corner.
- PC Builder Customer view hides the menu, the button, Search (Ctrl+K too), the activity
  widget, the ticket box and the update, elevation and licence banners. A "Customer view"
  chip and "Back to tech view" button show in the top bar. Done in CSS with `:has()` on
  `#panel-pcbuilder[data-view="customer"]` while that panel is visible.
- Tests: `$SP/nav-rail.test.js` (67 checks: toggle, saved state, narrow window, labels,
  keyboard, collapsed groups, badges, Customer view in both modes, contrast in all 12
  built-in themes). Reviewed by two independent reviewers; all confirmed findings fixed.
- **Windows check:** in the packed app, try the button and Ctrl+B, a small window, and
  Customer view with a ticket loaded (the customer's name must not show). Also: in
  icons-only mode click an icon, Alt+Tab away and back; its name label should not reappear.
- Not changed: PC Builder's own intro still says "Customer view hides trade prices" in
  Customer view. Say if that line should hide there too.

## 20. Syncro agent enrolled PCs to the wrong customer: fail-safes (0.83.1)

What happened: two PCs installed with "Install agent" were filed in Syncro under a
customer from a ticket months earlier, with no policy. Cause: a per-customer installer
link (`/dl/rs/<token>`, token = base64 `v1-<customerId>-…`) saved by an older version was
still used for every install. Those installers ignore `--customerid`. The app also named
the installer file and its messages after the ticket's customer without checking, so it
showed the wrong customer's name as fact. (The account-wide link is also under `/dl/rs/`,
but its token has no `v1-<n>-` prefix.)

Rule now: the app only names a customer that Syncro has confirmed for that check, and
stops whenever a check fails. In order (`syncro-agent.js`, `main.js` agent handlers,
`syncro.js` `searchAssets`/`getCustomer`, `agent-ui.js`):
1. Links: per-customer links (a `v<n>-<id>-…` token in any path segment or query value,
   plain or base64, or a `SyncroSetup-<name>-v1-<id>` file name) are removed from
   `tools.json` on every read, refused when pasted and refused at install.
2. Before installing: the ticket is looked up again by number and must still belong to
   the same customer id; the customer's names (every form Syncro holds) come from Syncro,
   never from the screen. Syncro's existing assets for this PC (by BIOS serial, or by PC
   name when the serial is junk) are snapshotted. Any failure here means no install.
3. Download: redirects are followed one by one; any hop, the final URL or the
   Content-Disposition naming a customer means refusal. Signed-by-Servably check, then
   a SHA-256 re-check just before running. Fresh temp folder, deleted afterwards; the
   file is `SyncroSetup-account.exe` (never a customer name).
4. While running: an "installer for X" line where X is not exactly the customer (same
   words, company suffixes ignored, initials allowed), or cannot be read, kills the
   installer and its process tree.
5. After: Syncro is searched again (all pages). Evidence is one-sided: green needs a
   NEW asset (not in the snapshot) under the ticket's customer that also carries this
   PC's name; an existing asset that only checks in never confirms. Red "Wrong customer"
   (with the asset number) for any new asset under another customer, or an existing one
   that moved to, or changed under, another customer. Green only after the same result
   for 4 rounds in a row (about 30 s); a mismatch stops at once. If an older asset for
   this PC is still filed under another customer, the result is amber, asking for it to
   be deleted or moved. Otherwise amber "could not confirm".
- The manual "Run installer" / "Open folder" fallback is gone (it could not be checked).
- Installer links are no longer synced through the public update repository (nothing had
  been published). The link stays on the USB stick only.
- Logs record ticket/customer/asset ids, never customer names.
- Tests: `$SP/agent-safety.test.js` (114), `$SP/agent-handler.test.js` (24, real
  handlers against a scripted Syncro), `$SP/agent-ui-safety.test.js` (60). Two rounds of
  independent review; all confirmed findings fixed.

**Windows checks (on a spare PC and a test customer, not a real customer's PC):**
1. Settings → Syncro agent installer shows "An old installer link … has been removed" if
   an old link was saved. Paste the account-wide `$InstallerUrl` link.
2. Install for a test customer ticket: expect green "Confirmed in Syncro … asset #…", and
   check the asset gets the customer's default policy (no `--folderid` is passed).
3. Not yet seen on Windows, so watch for: the exact wording of Syncro's "installer for …"
   line (a line naming something other than the customer, e.g. a product name, would stop
   the install: tell the developer the line shown), the download's file name, and whether
   the Syncro token has the Assets permission (without it, installs are refused).
- **Owner action:** move the two misfiled PCs in Syncro to the right customers and check
  their policy.


## 21. Guided jobs (0.84.0)

**What it is:** the Overview asks "What are you doing on this PC?" and offers eight jobs
(New PC setup, Repair, Tune-up, Health check, Maintenance visit, Back up or move data,
Won't start, Second-hand check). The chosen job shows a numbered step list on the
Overview and a slim job bar under the top bar on every tab. Each step opens the right
tab; steps tick themselves when the tool reports a result.

- State is per PC, in `TM-Toolset-Data/jobs.json`, keyed by a salted machine id. It
  holds job id, step ids, tick times and short result notes from a fixed vocabulary
  (numbers and known words only). No customer name, ticket text, file name or serial.
- The question is asked on a PC the stick has not seen. "No job" is remembered for 30
  days. Finishing a job clears that PC. An unfinished job older than 12 hours shows
  "Carry on / Start again" and is treated as not running until answered.
- Entries are removed after 30 days, but only when the clock looks sane (after 1 Jan
  2026 and no entry more than a day in the future), so a PC with a flat CMOS battery
  cannot wipe the list.
- Presets: on "New PC setup" the Debloat and Privacy tabs pre-tick only choices that are
  safe for nearly everyone and can be put back (per-user settings, no policies, no
  services; a restore point is made first). **Antivirus trials are not pre-ticked**, a
  deliberate change from the approved sample: removing a customer's only antivirus by
  default is not safe. Presets are offered once per job run; a rescan never re-ticks.
- Tests (scratch folder): `jobs-store` 167, `jobs-data` 420, `jobs-ui` 128 and
  `jobs-fixes` 75 (the last two drive the real renderer in Chromium with stubbed IPC).
  Independent review in four passes (logic, security, signals, presets); every confirmed
  finding fixed.

**Not tested: anything on Windows or in the packaged app.** Checks:
1. First run on a PC: the question appears on the Overview. Pick "Tune-up". The job bar
   appears under the top bar and stays when you change tab.
2. Click a step: it opens the right tab (and the right sub-tab inside Storage and
   Checklists). Run the tool: the step ticks itself with a short result.
3. Close the app, reopen on the same PC: the job is still there with its ticks. Move
   the stick to another PC: the question is asked afresh.
4. New PC setup → Debloat: after the scan a notice says which apps were pre-ticked.
   Confirm no antivirus is ticked. Untick one, rescan: it stays unticked.
5. New PC setup → Privacy: only the safe choices are ticked; the notice counts them.
6. "Post summary to ticket" with a ticket loaded: the note in Syncro lists the steps
   and results and names no file or account.
7. Leave a job unfinished overnight: next day the Overview asks "Carry on / Start
   again" and the job bar is hidden until you answer.
8. Print a Service Report with a job running: the job bar is not on the print-out.

## 22. Audit fixes (0.84.0): what changed and what to check on Windows

A full audit (security, GDPR, bugs) ran over every tab. Scripts are now parse-checked
with real PowerShell 7 in the dev container (`psparse.sh`: every `.ps1`, plus a check
for PowerShell-7-only syntax). They still have not been *run* on Windows.

**Behaviour you will notice**
- My Tools: each existing entry that runs as administrator asks once, in a Windows
  dialog, "Run this program as administrator?". The answer is remembered for that exact
  program path and arguments; editing the entry asks again.
- Format, restore, image and partition actions show a second, native Windows
  confirmation built by the app itself (drive letter, size and label re-read at that
  moment). If the drive map changed since the page was drawn, the action is refused.
- Activity Log opens on "This session". Entries older than 90 days are removed at start.
- Checklists are not saved without a ticket, are removed after 90 days, and can be
  deleted with the new Delete button.
- eBay prices need your eBay keys (the page-scraping fallback is gone).
- Settings → Syncro: changing the subdomain without pasting the token removes the saved
  token (it must not be sent to a different address). Only `*.syncromsp.com` is allowed.
- Licence: the e-mail address is no longer shown in full; retype it to re-activate.
- Downloads (Emsisoft and others) refuse any redirect that is not https.
- Web requests identify the app honestly (`TM-Toolset`), no browser spoofing.

**Windows checks**
1. My Tools: run an elevated tool → the one-time question appears; run it again → no
   question. A `.bat` and an `.msi` entry both still launch.
2. Backup → image / restore / format on a spare USB drive: the native confirmation names
   the right drive and size; unplug and replug another drive between drawing the page
   and clicking → the action is refused with a clear message.
3. Emsisoft deploy still downloads and installs (https-only redirects).
4. Activity Log: old lines are gone after a restart; "All sessions" still shows the rest.
5. Checklists: tick items with no ticket → the "not saved" line shows; with a ticket →
   saved, reopen shows them; Delete removes it.
6. Parts & Quotes: eBay lookups work with keys, and say what to do without them.

**Network, Apple devices, GPU and thermals (0.84.0)**
Behaviour: Set to Private asks first (native question); Scan my network refuses
non-private address ranges ("Turn off any VPN…"); Ping with a blank box pings the router;
the speed test fills an 8-second window with up to 4 downloads of 50 MB (about 200 MB at
most on a very fast line, roughly 80–100 MB on 4G/5G) and takes about 15–20 s; the Apple
reading clears on unplug, two devices → "unplug one", a stale list cannot be registered;
installing the Apple tools shows the zip's SHA-256 and re-checks it after extracting;
nvidia-smi is only run from `C:\Windows\System32` or `C:\Program Files\NVIDIA
Corporation\NVSMI`; desktop Ryzen processor graphics (780M etc.) are no longer called a
soldered laptop chip.
Windows checks:
1. **Scan my network** on a real network: finishes well inside 3 minutes, lists devices,
   names the ones the router knows (net.ps1 has only run under PowerShell 7 on Linux).
2. **GPU tab on an NVIDIA PC**: live tiles show temperature, power and clocks; "Start live
   monitoring" updates every couple of seconds; [N/A] values show a dash, not 0. On a
   non-NVIDIA PC: no errors. **Thermals → Read** on both. If an NVIDIA PC shows no
   sensors, run `where nvidia-smi` and tell the developer the folder.
3. Set to Private on a Public network: the question names the right network; Cancel
   changes nothing.
4. Speed test on a fast and a slow line: compare with fast.com.
5. Apple Devices → Install from file with the real libimobiledevice zip; then read an
   iPhone, unplug it (reading disappears), plug in two devices (asks to unplug one).

**Issue Scanner, Information and reports (0.84.0)**
Behaviour: Windows 10 is shown as past support with a requirement-by-requirement Windows
11 list (Secure Boot switched off is not a blocker, the requirement is "capable");
out-of-support Windows 11 releases are flagged; fewer false warnings (recovery volumes,
third-party antivirus, memory maker codes, time source); a second program after
userinit.exe is now critical; exports and "Send to Syncro" need a scan from this session
and use the app's own copy; Information → Send to Syncro posts a short summary (no user
names, MAC addresses, USB history or program list); report files are saved in Documents
named by date, time and ticket number (no customer name); links to local or credentialed
addresses are refused; PowerShell scripts now start in System32.
Windows checks:
1. Issue Scan on a clean Windows 10 and Windows 11 PC: finishes, nothing about Userinit,
   BootExecute or exefile. On a test PC, append a program to Userinit: reported.
2. A Windows 10 PC that can upgrade and one that cannot: the Windows 11 rows match PC
   Health Check (TPM version and Secure Boot read correctly).
3. Information tab loads; activation shows "Activated"; Send to Syncro and Create asset
   against a test ticket.
4. Diagnose → Recent Problems on a PC with disk/Ntfs events: right headings.
5. Use several PowerShell tabs (Scan, Disk Tools, Backup, Drives, Battery): no path errors
   now that scripts start in System32.
6. Save dialogs open in Documents with the new names; Cancel shows no error.
7. A PC with third-party antivirus: no "definitions out of date" or "leftover antivirus".

**Backup, clean-up, drives and imaging (0.84.0)**
Behaviour: NAS backups are filed as `<job>\<PC name>\Files|Image\<date_time>` with a
delete-by date in `_manifest.json`, a backup register on the stick and a private ticket
note; a missing Desktop, Documents or Pictures folder ends as "Check before wiping" (the
guided-job step is left unticked); OneDrive and Public folders are copied; the saved NAS
password is removed when the host or account changes (backups then ask for it); host and
share names are checked (underscores allowed); Recycle Bin is unticked by default in
clean-up and clean-up no longer follows links; long jobs stop after 24 hours; Reboot into
recovery and the capacity test ask first; USB sticks appear in Drive Speed.
Windows checks:
1. Back up files on a PC with **OneDrive folder backup on**: OneDrive arrives with
   Desktop/Documents/Pictures inside, online-only files are not downloaded, no runaway copy.
2. New folder layout and `_manifest.json` (takenAt, deleteAfter, missing); Public folders
   copied; Test connection and Create image still work (named arguments bind on PS 5.1).
3. Pull the network cable mid-copy: afterwards `Get-SmbMapping` shows the share is gone.
4. Clean-up on PS 5.1 with a junction planted in %TEMP%: the junction is removed, its
   target untouched; time a clean on a PC with a large temp folder.
5. Restore an image onto a spare volume.
6. Capacity test on a stick with a leftover TM-CAPTEST folder; a junction called
   TM-CAPTEST is refused.
7. Reboot into recovery: one native question; Cancel does nothing.
8. Drive Speed: a USB stick and a card reader appear and can be tested.
- **Owner decisions:** (a) finding 45, the NAS password is still on the wbadmin command
  line during a full image; a bench test of wbadmin with the share already connected and
  no -user/-password would show whether it can come off. (b) Finding 142, backups now get
  a delete-by date, but nothing yet lists or deletes old backups on the NAS; a "Backups
  due for deletion" list would be new UI and needs a sample.

**Drivers, tools, Debloat, Repairs, BIOS and Identity Vault (0.84.0)**
Behaviour: the driverpack start-up option only checks and reports how many new packs
there are; Fix all from library installs only matching newer drivers, one at a time, and
the PC is rescanned afterwards; a failed Windows Update driver install shows Failed;
CrystalDiskInfo/Mark open the official page (no one-click Get); a download that is not a
program is refused and the old copy kept; feed addresses must be https; catalogue
downloads only from Microsoft; SDIO and the library/packs folders can only be set with
Locate/Change; Debloat labels per-user programs and warns before their uninstallers run
as administrator, and Norton/McAfee are now always flagged as trials (nothing is
pre-ticked); Debloat and Startup need a list read this session; Repairs says when no
restore point was made; Clear Temp no longer follows links; BitLocker keys to Syncro
confirm the ticket and customer, and the key file is offered on the stick with the serial
in its name; Identity Vault asks for a ticket number (not a name) and shows card age;
BIOS files over 256 MB are refused.
Windows checks:
1. Clear Temp with a junction (`mklink /J`) and a symbolic link in %TEMP% pointing at a
   test folder: the links go, the test folder's files stay.
2. Debloat list loads on PS 5.1; a per-user program shows "Installed for this user only";
   uninstall one with an unquoted path with spaces, one quoted, a Store app and an MSI.
3. Startup items: a Run value named `PSTest` appears and can be switched off and on.
4. Drivers: Fix all from library with two newer drivers; single Update driver; a Windows
   Update install; Locate SDIO and change the packs and library folders; Offline Library
   refresh/remove/install; start with the driverpack check ticked (no download starts).
5. Update Catalogue: download one driver from Microsoft.
6. My Tools: Get Autoruns, Process Explorer and Rufus, including over a copy that is
   running (expect a clear error and the old copy still working).
7. Repairs: SFC progress is readable; with System Restore off, the "No restore point"
   line appears.
8. BIOS: UEFI report twice on a real dump and once on a bad file; BitLocker keys saved
   (dialog starts on the stick) and sent to a test ticket.
- **Owner decision (finding 163):** a "Delete cards older than 90 days" button in the
  Identity Vault would be new UI. It may be covered by the new "Data on this stick" page
  (feature 6); say if you want it in the vault too.
- If a remote tools feed is used, drop `"direct"` for CrystalDiskInfo and CrystalDiskMark.

**App shell, dialogs, theme, licence and PC Builder Customer view (0.84.0)**
Behaviour: **confirmation questions open with Cancel selected**, so Enter straight away
cancels (Tab then Enter, or click, to confirm); Escape closes the Backup, Post to Syncro,
Syncro agent, Create asset and Apple device dialogs and Tab stays inside every dialog;
the Feedback mic button is now "Voice memo" (no live dictation); the webcam can no longer
be granted, only the microphone; stored branding is checked on load (a value in an
unusual old format is dropped); the licence window locks everything behind it; Customer
view no longer mentions Target or trade prices in normal use and the handout name box
starts empty there; saved Customer Report files block scripts.
Windows checks:
1. Feedback → Voice memo: records, saves and plays back (the microphone rule could only
   be tested against a fake Electron session). If it says "No microphone access", tell
   the developer.
2. Board Repair → Power Signatures: the USB-C meter still connects; Add marker from the
   keyboard adds one marker.
3. Settings → Branding: PNG, JPG and SVG logos, a custom app icon and the Oaklands preset
   survive a restart; existing branding still shows after the update.
4. Customer Report: save as HTML with a logo, open in Edge, print.
5. Licence: on a trial, open Activate; Tab stays inside; Escape returns to the app.
6. Backup partition/restore confirmation: focus starts on Cancel; Escape closes it.
7. Syncro agent dialog: Escape does not close it while an install is running.

**Syncro, Parts, Emsisoft and the parts database (0.84.0)**
Behaviour: parts added to a ticket no longer name the supplier on the invoice line; a
private "Part source" note goes on the ticket instead. The ticket picker lists all open
tickets (up to 200) and says when there are more; the number box and picker button are
greyed out while a number is looked up. "Create Syncro asset" warns when the serial is
already in Syncro and asks before creating a second asset. The Emsisoft dialog cannot be
closed mid-deploy and asks before reusing a workspace with the customer's name (no links
at all if two share it). A removed part number stays removed after a sync, even without
a GitHub token, and "Sync part numbers now" uploads your own changes too. Live prices are
labelled ex VAT or inc VAT. Percentage markups can differ by 1p from before (they now
match what Syncro bills). Old recovery copies and cut-off temp files beside the data
files are cleared automatically.
Windows and live checks:
1. On a scratch ticket, add a part from the Parts tab and check the line's price and cost
   in Syncro (the field names are now `price_retail` and `price_cost`). Try a token that
   can edit products and one that cannot. **Do this before 0.84.0 goes to the fleet.**
2. Ticket picker: it lists tickets older than the newest 25, leaves closed and resolved
   ones out, and loads in reasonable time.
3. "Create Syncro asset" on a PC that is already an asset: the "already in Syncro"
   question appears and "Create anyway" works.
4. Two sticks with a GitHub token: pin on one, remove on the other, sync both; the
   removal sticks and the pin arrives. Offline pin, reconnect, "Sync part numbers now"
   says it uploaded.
5. Emsisoft: a customer whose name matches an existing workspace gets the question;
   the ticket note says links were re-issued.
6. Print an invoice or estimate with a part line: no supplier name; the "Part source"
   note is hidden from the customer.
Owner decisions:
- Emsisoft still pre-fills the customer's email from Syncro and sends it as an invite if
  left in the box. Keep it, or start empty with a "Use the email from Syncro" button
  (needs a sample)? Is Emsisoft listed as a processor in the shop's privacy notice?
- Bulk or by-age delete for saved PC builds needs new buttons (the store can already do
  it). Which choices do you want? I can draw a sample.
- For shop and eBay rows priced inc VAT, the margin still treats the inc-VAT price as the
  cost. If the shop reclaims VAT, should the cost be price ÷ 1.2 for VAT-registered
  sellers only?

**Start-up, settings, PowerShell runner, boot stick and downloads (0.84.0)**
Behaviour: closing TM Toolset while a job runs asks "A job is still running. Close
anyway?"; Install update and Run as administrator wait until no job is running. Settings
are saved one at a time, so two quick saves no longer lose each other. A script that times
out or is cancelled now stops everything it started (chkdsk, DISM, winsat), not only
PowerShell. Downloads give up after a minute with nothing arriving and never leave half
files. A failed update copy says so and keeps the old version. After typing ERASE on the
boot stick screen a Windows box asks "Erase <stick>?" as well; the first time your API
keys go onto a stick another Windows box asks first. The portable build never offers its
own stick for erasing. A damaged tools.json leaves one `tools.json.corrupt`, deleted
after 30 days. The "not administrator" banner should no longer show wrongly in Safe Mode.
If the stick cannot be read, Settings says "The licence could not be checked" instead of
locking the app.
Windows checks:
1. Run each script that gained the UTF-8 line and check the result and any £ or accented
   text: `startup/toggle.ps1`, `scanner/collect.ps1`, `scanner/surface.ps1`,
   `drives/speedtest.ps1`, `drives/surfacetest.ps1`, `disktools/cleanup.ps1`,
   `disktools/volumes.ps1`.
2. Admin detection: normal start (admin), Safe Mode (no false banner), an unelevated dev
   copy (banner shows).
3. Cancel a surface test or let it time out; Task Manager shows no powershell.exe,
   chkdsk, winsat or DISM left.
4. Close the window during a job: the question appears; "Keep TM Toolset open" keeps it.
   No question when nothing runs. Install update and Run as administrator are refused
   during a job.
5. Install a real update; no `tmts-update-*` folder left in %TEMP%.
6. Spare stick: Make a boot stick in erase mode; the native "Erase <stick>?" box names
   the right stick; No leaves it untouched.
7. Keys onto a stick: the native question appears the first time only; No copies nothing.
8. A junction in place of the stick's TM-Boot or ventoy folder stops Make/Update with
   "There is a link on the stick".
9. Download a tool, the Emsisoft kit and an update; no `.download` file is left. Pull
   the network cable mid-download: a plain message within about a minute.
10. Put junk after the last brace in tools.json: settings recover and exactly one
    `tools.json.corrupt` appears.
11. Board Repair: importing with ".." as the model is refused with a message.
Owner decisions:
- The licence is enforced only by the page, and deleting tools.json restarts the 14-day
  trial. That matters only if you sell TM Toolset to other technicians. Enforce it in the
  main process too?
- On Make a boot stick, "Your saved keys and settings" still starts ticked (main now asks
  in its own window the first time). Should it start unticked?

## 23. Eight new features (0.85.0)

All eight were built from the approved sample, then reviewed by a second agent
that tried to break them. Every review ended "safe to merge" once its fixes
were in. They were tested in a Linux container against a scripted copy of
Syncro built from the swagger, and in the real Electron app under Xvfb. **None
of it has run on Windows or against the real Syncro account.** Do the Syncro
checks on a scratch ticket and a scratch customer first.

### 23.1 This PC in Syncro, and the wrong-customer guard

- At start-up the app reads this PC's BIOS serial and looks it up in Syncro.
  A chip beside the ticket box says whose PC it is. The ticket picker heads
  tickets linked to this PC "For this PC".
- When the loaded ticket belongs to a different customer from this PC's
  asset, an amber line appears. Every action that writes to Syncro or the
  customer's PC asks first: Install agent, Deploy Emsisoft, Send to Syncro,
  posting a scan, saving an asset, NAS backup. "This ticket is right" silences
  it for that ticket.
- Checks:
  - `GET /tickets?status=Not%20Closed&asset_serial=` returns only that
    asset's tickets, and each row carries an `assets` array.
  - "Not Closed" leaves out Resolved and Invoiced tickets.
  - `GET /customer_assets?query=<serial>` finds by serial.
  - The token needs Assets List/Search and Tickets List/Search. If assets are
    refused there is no chip and no warning.
  - On a slow PC, time the start-up lookup. Over 8 seconds lets actions
    through before the answer arrives.
  - A made-up BIOS serial: no chip, no warning.
- **Owner decision:** if the shop's own PCs are filed as Syncro assets under
  the shop's customer record, the amber line shows on every customer ticket
  loaded there until "This ticket is right" is pressed.

### 23.2 Ticket panel

- Click the customer name in the top bar for a side panel: what the customer
  reported, latest notes, parts and assets on the ticket, earlier jobs, and
  contact details behind "Show contact details". A status can be changed from
  the panel, after a question.
- Checks:
  - `GET /tickets/{id}`: does it return every comment, or only the first? If
    only the first, "Latest notes" wrongly says "No notes yet".
  - Are comment bodies HTML or plain text?
  - The real shape of `line_items` and `assets`.
  - Change a status on a test ticket: only the status changes. Note any
    automation that emails the customer.
  - Customer view: nothing from the panel is visible.

### 23.3 Labour timer

- Start, see and stop a Syncro ticket timer from the ticket box. Stop opens a
  dialog to correct the minutes, add a note and set billable. The minutes box
  is locked when the account charges timers automatically.
- Checks:
  - `GET /me` returns `user_id`. Without it, timers cannot be matched to you.
  - `GET /tickets/settings`: what `ticket_timer_charge_by_default` really
    returns.
  - Stop with corrected minutes. The ticket shows the corrected time and no
    extra charge line.
  - Stop with a note only. The time is unchanged.
  - Start when a timer is already running on another ticket.
  - A timer paused and resumed in Syncro is not over-counted.
  - A timer left running for 12 and for 24 hours shows the warnings.
  - Two technicians timing one ticket: you see and stop only your own.
  - Keep a timer running across an app restart and on a second PC.

### 23.4 Save this PC to Syncro without making duplicates

- The Information tab and Apple devices dialogs check Syncro first, then say
  one of: not in Syncro yet (Create and link), already saved for this customer
  (Update and link, newest first if there are several), or under a different
  customer. A different customer's asset is never named, and its button stays
  off until "I have checked" is ticked.
- Updating keeps the asset's existing name and custom fields. An asset the
  Syncro agent looks after is updated only after a question that opens on
  "Leave it". Saving also links the asset to the ticket.
- Creating a second asset with the same serial for the same customer is
  refused. The old "Create another asset anyway?" route is gone.
- Checks:
  - `PUT /tickets/{id}` with `asset_ids`: does it replace the list or add to
    it? Test on a ticket that already has two assets. The app sends the full
    list either way.
  - `PUT /customer_assets/{id}` with `properties`: a custom field the app does
    not set survives, and number fields stay numbers.
  - `rmm_links` and `external_rmm_link` are filled in for agent-made assets.
    If not, the agent question never appears.
  - Typing an asset type name when the list will not load: a matching name
    works, a wrong one gives a readable error.
  - Token permissions: Assets View Details, Assets Edit, Tickets Edit.
- **Owner decisions:**
  - Are you happy that duplicates are refused outright, with no override?
  - The dialog now stays open after a save with the result and a Close
    button. Is that acceptable?
  - Should "Could not check Syncro → Create anyway" also need a tick box?
  - The old `syncro:createAsset` channel is unused now. Can it be removed?

### 23.5 Settings > Data on this stick

- A table of every store on the stick that can hold job or customer details:
  what it holds, how many items, the oldest, how long it is kept, and
  Delete…. There is also "Delete everything about jobs and customers". Every
  delete asks again in a Windows box with Cancel as the default. Old items go
  automatically a few seconds after start-up. The defaults:
  - board identity cards: 180 days
  - settings copies: 14 days
  - the rest: 30 to 90 days, as in the sample.
- A list that cannot be read shows "Not read", never 0.
- Checks:
  - Put a junction and a symbolic link inside `Identity\`,
    `Firmware\extracted_*` and the data folder. Delete from each row. The
    links and what they point at must be untouched.
  - Run from FAT32, exFAT and a `subst` drive. The table must show counts,
    not "Not read".
  - In each native question, a held Enter cancels.
  - Start-up clean-up does not slow the window. The activity log shows only
    "deleted N from …" lines.
- **Owner decisions:**
  - How long to keep saved BitLocker keys (suggest 14 or 30 days), the NAS
    backup register, feedback notes, parts search history and unpacked BIOS
    packages. All are kept until deleted now.
  - Should saved PC builds expire, for example after 12 months?
  - Should the activity log be part of "Delete everything"? It is now.
  - Should imported firmware dumps get their own row? They can hold serials
    and keys.
  - A customer PC with its clock set in the future silently deletes board
    identity cards at start-up. Keep the automatic delete, or make it manual?
  - Should the Delete… prompt start at 0 days (everything) or at a number?
  - Cut-off `.tmp-*` leftovers are not listed. The existing tidy-up removes
    them after an hour.

### 23.6 Issue Scanner: Windows 11 and security check cards

- After a scan, two cards:
  - Windows 11 readiness: the verdict, a "Show details" toggle on PCs that
    already run Windows 11, and "Post verdict to ticket".
  - Security check: grouped rows and "Save handout".
- Notes are private and do not email the customer. The handout is built from
  main's own copy of the scan, dated with the scan time, and never shows the
  TM logo next to another shop's name.
- Checks:
  - Scan a real Windows 10 PC and a real Windows 11 PC. Every row fills in,
    especially TPM version, Secure Boot, disk size, tamper protection, last
    update, BitLocker and SMB1.
  - Firewall row: PowerShell 5.1 may send an all-on firewall as an empty list
    (null). A healthy PC then reads "Not checked". If so, it is a one-line
    `collect.ps1` fix (see the decision below).
  - Post both cards to a test ticket. The note is private, no email goes out,
    and `<br>` shows as line breaks.
  - Save the handout through the Windows save box. It fits one A4 page with
    the TM logo and with a preset logo.
  - Support-dates wording on Enterprise, LTSC and Server.
- **Owner decisions:**
  - Button wording: "Save handout" (the sample said "Save client handout").
  - The collapsed state on Windows 11 PCs is not drawn in the sample. Approve
    it or change it.
  - Fix `collect.ps1` for the firewall row? Done in 0.85.1 (see §24.1).

### 23.7 Diagnosis and quote in one pass

- Parts & Quotes has a new "Labour and services" sub-tab with six starter
  services, priced ex-VAT. **Set real prices first.**
- The job bar's "Diagnosis and quote" button opens one dialog. Write the
  diagnosis, pick labour lines and the last priced part, then post a note,
  add the lines to the ticket, or make an estimate. Labour lines never create
  or change Syncro products. A held Enter posts one note only.
- Checks:
  - `POST /tickets/{id}/add_line_item` with `price_retail`, `price_cost`,
    `quantity` and `taxable`: lines arrive priced with the right VAT. This is
    the same must-do check as 0.84.0.
  - `POST /estimates` and its line items: the estimate lands on the ticket's
    customer and the link opens.
  - `GET /tickets/{id}` returns `customer_id`. If not, every estimate is
    refused.
  - Prices persist in `tools.json` after a restart.
- **Owner decisions:**
  - Should the dialog also open from Overview, Parts, or the guided-job
    "Quote parts and labour" step? Any of these needs a sample.
  - Should estimates carry the diagnosis as their note?
  - Should labour become Syncro products?

### 23.8 Checks for all eight

- Narrator or NVDA and keyboard only:
  - Every new dialog is announced.
  - Esc closes it and focus goes back to the opener.
  - The amber line is read out when it appears.
- Look at each new screen in a light and a dark theme, and at the 820 px
  minimum window width.
- PC Builder Customer view: no ticket panel, timer dialog, asset dialog or
  quote dialog can show.

## 24. Polish, hands-on job steps and Back buttons (0.85.1)

Built and tested in the Linux container only. Each change has its own test
that fails on 0.85.0 and passes on 0.85.1. Nothing here has run on Windows, in
Windows PowerShell 5.1 or against real Syncro.

### 24.1 Loose ends from the 0.85.0 reviews

- After "Save this PC to Syncro", the "This PC" chip and the amber warning
  refresh straight away. Main also drops its 5-minute cached answer.
- Feedback notes: every writer (add, edit, remove, and "Data on this stick"
  delete) goes through one queue in `feedback-store.js`, with atomic writes.
- `tmSyncroPost` now reports whether the note was posted and ignores a second
  press while one is on its way. In "Diagnosis and quote", the button reads
  "Note posted" and stays off until the diagnosis is changed.
- `collect.ps1` firewall row: all profiles on now gives Pass, one or more off
  gives Fail naming them, and a failed read gives "Not checked". Tested in
  pwsh 7 with stubs only.
- "Data on this stick": the guided-jobs count uses the same clock rule as the
  delete. With a wrong clock, deleting jobs "older than N days" refuses and
  says to set the date and time (or enter 0).
- Accessibility: after a delete, focus goes to the card heading instead of the
  status line. The Boot drive maker's confirm box always has a label.
- **Check on Windows:**
  - Run the Issue Scanner on a PC with every firewall profile on, then on one
    with a single profile off. Expect Pass, then Fail naming that profile.
  - On the bench, save a PC that Syncro files under another customer. The
    amber warning and chip should update without a restart.
  - With NVDA or Narrator, delete something in "Data on this stick". The
    heading should be read, then the result.

### 24.2 App-wide sweep (held Enter, wrong ticket, Customer view, clocks)

- Held Enter or a double click now does one thing only on: Customer Report
  "Send to Syncro" (it posted 40 notes before), the Parts Syncro buttons,
  BIOS "Capture this PC" and "Save identity to Vault", the Tools "Get" dialog
  (it now opens with Close focused; main refuses a second download of the same
  file), and the PC Builder save form.
- The wrong-customer question is now asked when stopping the labour timer
  ("Log this time on the ticket"), and again at Emsisoft "Deploy now" and when
  fetching install links. Emsisoft refuses if the top-bar ticket changed.
- PC Builder "Save quote" and the guided-job "Post summary" post nothing if
  the ticket changed while they were checking or asking. The Customer Report
  always posts to the ticket it was built for.
- PC Builder Customer view: the button reads "Save quote", and no toast shows
  a ticket number or Syncro error text. The ticket "found" toast is not shown.
- The NAS backup log always says whether the delete-by note reached the ticket.
- Checklists are not aged out or restamped on a PC whose clock reads before
  2026 or is behind the saved checklists.
- The backup register keeps an unreadable file as
  `backup-register.json.corrupt-<ms>.bak` and never drops an entry that is not
  yet due (so it can grow past 500).
- Settings saves that used read-then-write now go through the config lock
  (feed URLs, driver library, SDI, XGpro, driver packs, PC Builder settings,
  agent link, boot drive folder and others).
- Syncro requests give up after 20 seconds (reads) or 30 seconds (writes):
  "Could not reach Syncro: Syncro did not answer within N seconds". The
  ticket-customer check and the parts database test have 20-second limits.
- **Owner decisions:**
  - Are 20 and 30 seconds right? A note or line item that times out may still
    have reached Syncro, and a retry could duplicate it.
  - The backup register now grows past 500 when every entry is still due.
    Would you prefer a hard cap with a warning?
  - A clock that is **ahead** still ages out checklists, guided jobs and stick
    data at start-up. From the stick alone it looks the same as a stick not
    used for 90 days. One app-wide fix: remember the newest date seen on the
    stick and skip pruning when the clock is more than a day past it, or check
    against Syncro's server time. Which do you want?
  - A checklist saved on a PC whose clock is ahead holds back ageing on
    correct PCs until that date. Nothing is lost; it only keeps data longer.
  - "No ticket #n found." still shows in Customer view (number only, no
    name). Hide it too?
- **Still to do (small, not yet changed):** all done in 0.85.2 (see §25).
  - Older handlers still read then write the config outside the lock:
    `tools:list` (path healing), `tools:save`, `tools:delete`, `tools:launch`,
    `tools:importFile`, `addPackScope`, and the agent store clean-up.
  - The Syncro agent installer download has no time limit.
  - The Customer Report preview uses `style=""`, which the CSP refuses on
    screen (console only; the PDF is fine).
  - Minor: the labour timer's Stop question has no held-Enter filter (it fails
    safe); "Save identity to Vault" during a capture does nothing and says
    nothing; a second NAS backup started while the first one's ticket note is
    still posting can get that note line in its log.

### 24.3 Hands-on steps in every guided job

- New hand-ticked steps, with no Open button: check it arrived undamaged,
  look it over, open it up, clean out dust, check the fans, replace thermal
  paste (optional), check the charger (laptops), check the screen and keys,
  listen to the drives, check the simple things, drain power, reseat parts,
  and check the cables. The battery step now mentions swelling (a lifting
  trackpad, a bulging case, a gap at the seams).
- Tune-up is now 45 minutes, with "Look first", "Clean it inside", "Speed it
  up" and "Hand it over". Health check, maintenance visit, data, dead PC and
  used PC all gained the hands-on steps that fit them.
- **Owner check:** read through each job on the bench and say if a step is
  missing, in the wrong place, or should be optional.

### 24.4 Back buttons in guided jobs (approved sample)

- The step list has "← Back to jobs" top left, replacing "Change job".
- The job list, opened from a running job, has "← Back to <job>". The "Keep
  the current job" link is gone in that case.
- Focus moves to the heading of the screen you land on.

## 25. Tidy-up fixes (0.85.2)

Built and tested in the Linux container only. Every fix has a check in
`fix-tidy` or `rv-tidy` that fails on 0.85.1 and passes on 0.85.2.

- **Config lock:** the last settings saves that read then wrote outside the
  lock now go through it: My Tools list, save, delete, launch approval and
  import, pack scopes, the agent store clean-up, the damaged-file recovery
  write, the missing-file write in "Show tools.json" and the old Syncro
  settings migration. "Run as administrator?" is asked outside the lock, and
  the approval is saved only if the tool still has the same program,
  arguments and folder.
- **Time limits on network calls:**
  - Syncro agent installer: 30 seconds to start, then one minute with nothing
    arriving. A slow but steady download is never cut off.
  - Tool downloads (GitHub release lookup) 20 seconds; Update Catalogue 30
    seconds; SDI driver pack list 60 seconds.
  - The update manifest, tools and M365 feeds, the M365 roadmap, news feeds
    and the eBay parts search now cover reading the reply too, not only the
    headers.
  - Self-update's SHA-256 check and zip-slip guard are unchanged.
- **Customer Report preview:** the grey notes and spacing the security policy
  dropped on screen now show, using styles instead of inline style
  attributes. The saved report and the Syncro note are byte-for-byte as
  before. A printout from the preview now matches the saved report.
- **Labour timer:** a held Enter on "Stop and log" no longer answers the
  wrong-customer question.
- **BIOS:** pressing the other Vault button while one is working now says to
  wait, instead of doing nothing.
- **NAS backup:** the delete-by note line can no longer land in a newer
  backup's log. If it is dropped, the toast gives the dates to add by hand.
- **Data on this stick:** deleting guided jobs older than N days with none
  stored says there is nothing to delete, even with a wrong clock.
- **Owner decisions:**
  - Are the time limits right for the shop's connections?
  - NAS: is dropping the first backup's note line acceptable when a second
    backup starts, or should Back up stay off until the note has posted?
- **Check on Windows:** download the Syncro agent installer, a tool from
  GitHub and an SDI pack list over the shop connection; open the M365
  roadmap; build a Customer Report and look at the preview and a printout.

### 25.1 Install agent: tell the truth quickly (owner hit this on a laptop)

Symptom: the dialog said an agent was already present, then sat on "Waiting
for this PC to appear in Syncro" with Close disabled. No asset appeared and
there was no Syncro tray icon. Causes: the installer's exit code and output
were ignored, and "present" only checked for files, so leftovers from an
earlier attempt fooled it.

- The installer's exit code is checked. Anything other than 0 fails at once,
  with the exit code and the installer's last few lines in the dialog (never
  in the log and never in Customer view).
- "Present" now asks Windows for the Syncro services: running, stopped,
  leftovers (files but no service), none, or unknown. The dialog wording
  follows the state. Leftovers: remove the old agent (Settings > Apps; it may
  ask for the uninstall code from the asset's policy in Syncro), reboot, then
  install again.
- After a clean exit it waits up to 90 seconds for the service to run. If it
  never does, it fails straight away instead of waiting 4 minutes.
- The 4-minute Syncro check still runs whenever an agent is running or its
  state can't be read, so a wrong-customer enrolment is still caught. It now
  shows a countdown, and Close works during it (never while the installer
  runs). A wrong-customer, stopped or failed result reopens the dialog.
- **Check on Windows (first real test):**
  - On the laptop with leftovers: open Install agent. Expect the "parts of an
    old Syncro agent" line. Remove the old agent, reboot, install again.
  - A clean install: the countdown, then Confirmed. Check the asset's customer
    in Syncro.
  - The service names the app looks for (Syncro, SyncroOvermind, SyncroLive)
    come from a community script, not Syncro's docs. If a healthy agent is
    reported as not running, the names are wrong.
- **Owner decisions:** does your Syncro account use "Require Asset Approval"?
  If so, the 4-minute check will usually end "not confirmed". Should a plain
  "not confirmed" reopen the dialog too (it is a 12-second message now)?

### 25.2 Stick name and icon

- When run from a USB stick, the app writes `autorun.inf` (label and icon
  only, no "open" line) and `TM-Toolset.ico` to the stick's root, once. The
  stick then shows as "TM Toolset" with the app's icon. Windows does not let
  programs start themselves from USB sticks.
- It never touches a file it did not write, a fixed or network drive, or the
  Windows drive. Failures (for example antivirus blocking it) are logged once
  and nothing is shown. "Delete everything" in Data on this stick leaves both
  files alone. Delete `autorun.inf` to undo; an empty `autorun.inf` of your own
  stops it coming back.
- USB SSDs that Windows reports as fixed drives get nothing.
- **Check on Windows 10 and 11:** run from the stick, wait about 10 seconds,
  replug, and look at the drive in File Explorer. Check Defender and Emsisoft
  don't complain.

## 26. Download installer button (0.85.3)

- The owner confirmed "Require Asset Approval" is **off** in Syncro, so the
  4-minute check in §25.1 should end Confirmed or a clear failure, not "not
  confirmed".
- Install agent has a new **Download installer** button. It re-checks the
  ticket's customer with Syncro, downloads the account-wide installer through
  the same checks as Install agent (allowed hosts, one-customer link refused,
  valid Syncro signature, hash checked again when saving), and saves two files
  to Downloads > TM Toolset - Syncro agent:
  - `SyncroSetup-account.exe`
  - `Install Syncro agent for customer <id>.cmd`: fixed text plus the numeric
    customer id. It checks for administrator rights (`fltmc`); if not
    elevated it says "Right-click this file and choose Run as administrator".
    Otherwise it runs the installer with `--customerid <id> --console` and
    pauses.
  Then File Explorer opens with the `.cmd` selected. Older scripts for other
  customers in that folder are deleted first. A link or file in place of the
  folder is refused. The app never runs either file.
- The "leftovers" and "stopped" warnings now read the Windows uninstall list
  (read-only, 15 s limit). If there is no Syncro entry they no longer say to
  uninstall from Settings > Apps; they say to use Install agent or Download
  installer. If the list can't be read, the old advice stays.
- **Check on Windows:**
  - Press Download installer with a ticket loaded. Explorer should open with
    the `.cmd` selected. Double-click it: expect the Run as administrator
    message. Right-click > Run as administrator: the installer should name
    the ticket's customer. Then check the asset in Syncro.
  - On the laptop with leftovers and no Apps entry: the warning should say
    there is nothing to uninstall.
  - Not known: whether Syncro's installer asks for elevation by itself (its
    docs could not be reached), hence the admin check in the `.cmd`.
  - Not checked: `app.getPath('downloads')` when UAC was approved with a
    different admin account (the files then go to that account's Downloads).

## 27. Drive serial in the Syncro note (0.85.4)

- Drive Health's Send to Syncro (per drive and all drives) now includes each
  drive's serial and firmware, for warranty claims. A serial that a USB
  adapter hides (all zeros) is posted as "not readable" with a hint to connect
  the drive directly.
- **Check on Windows:** send one internal drive and one in a USB caddy to a
  test ticket and compare the serial with the drive's label.

## 28. Journey-audit fixes and backup carry-on (0.85.5)

The whole-journey audit (44 findings) was split into three groups. Group A (19
findings, no new layout) is in this release. Group B goes into the customer
report rework. Group C needs mock-ups first.

### Customer-data safety (findings 8, 10, 34, 36, 37, 38)
- A NAS backup that fails or stops part-way is now registered with a delete-by
  date (`partial: true`) and noted on the ticket as NOT COMPLETE. The screen
  lists the files robocopy could not copy (screen only, never logs, the
  manifest or Syncro).
- The "CHECK BEFORE WIPING" warning about missing folders now goes into the
  ticket note, with counts per account (account numbers, never names).
- BitLocker on: before a NAS file backup or image, a prompt explains that the
  NAS copy is not encrypted and offers to save the recovery key first.
- Intake's "Customer data present" / "Backup required" answers feed the guided
  job; a skipped backup that intake required is flagged in the job summary.
- Debloat makes a restore point before removing anything (asks if one cannot
  be made). Repairs > Clear Temp Files ticks the job's clean-up step.
- A PC that may be infected (ticket subject or Issue Scan signs) gets a prompt
  to leave browser extension folders out of the backup; the backup is marked
  on the register and ticket note, with "scan before restoring".
- Partial: no "save recovery key" job step, no BitLocker prompt on part swaps,
  no "scan before restoring" job step, and the Repairs restore point does not
  get round Windows' 24-hour limit.

### Accuracy (findings 2, 3, 7, 12, 18, 19, 20, 24, 31, 32, 33, 39, 42)
- Report wording follows the job type and no longer claims work that was not
  recorded. One privacy scorer and one set of bands (90/75/50) for the report
  and the Privacy tab.
- One drive-health verdict (`tmDriveAssess`, includes the surface read test)
  for Drive Health, report, Overview and job. Scanner and Information use Drive
  Health's wear bands. The app's own stick is left out (`appStick`); the drive
  holding %SystemDrive% is always the customer's (`systemDisk`).
- Crash count uses the Crash tab's 30-day tally. Issue Scan and Startup check
  every Windows account (signed-out accounts named, their registry not loaded).
- SFC/DISM/CHKDSK outcomes read (English output only). New "Antivirus working"
  step. en-GB dates everywhere. Tool names: "File-system check", "Surface read
  test". "Diagnose by symptom" step is now "Recent problems".

### File backup carries on from the earlier one
- Running Back up files again for the same ticket and PC continues the newest
  `Files\<stamp>` folder: robocopy skips what is already there and copies what
  is missing. Nothing on the NAS is ever deleted (no /PURGE, /MIR or /MOV).
  /XC keeps a good copy if a damaged file on a failing drive has the same time
  but a different size. A file changed since (new time) replaces its copy.
- The confirm dialog says it is carrying on, with "Start a separate new backup
  instead". Without a ticket, carrying on must be ticked (generic PC names).
- `_manifest.json` holds totals for the whole backup and a list of runs (counts
  and times only). The register entry is updated in place (`runs`), and the
  delete-by date is counted from the latest run.
- Important folders first: Desktop, Documents, Pictures for every account,
  then OneDrive, Outlook, Public, Downloads and the rest, browsers last.
- Gentle mode (`/MT:1 /R:0 /W:0`) for failing drives: pre-ticked when the
  drive holding C: is under 55% on the Drives tab or Windows reports it
  Warning/Unhealthy. Bad files are skipped fast; the next run retries them.
- A run that stops part-way (killed, NAS dropped, 24-hour limit) is registered
  under the folder it was writing to, so the next run carries on from it.

### Check on Windows (none of this has run on a real PC yet)
1. Real robocopy with a locked file (open Outlook .pst): the failed-file list
   is right and no names appear in progress lines, the manifest or the log.
2. Pull the NAS cable mid-copy: "Not complete", registered with a delete-by
   date, ticket note NOT COMPLETE. Reconnect and run again: no new folder, the
   result says "carried on (run 2)" with copied/skipped counts, one register
   entry with `runs: 2`, the half-copied file is complete afterwards.
3. Run a finished backup again straight away: nearly everything is skipped. If
   it copies everything again, the NAS is rounding file times (needs /FFT).
4. /XC: shorten a test file, put its old time back, carry on: the NAS copy
   stays the old one.
5. Gentle mode: one robocopy thread in Task Manager; pre-ticked on an At-risk
   drive after opening the Drives tab.
6. No ticket, two runs the same day: the "same PC" box is unticked by default.
7. -SkipExtensions leaves out only browser extension folders.
8. BitLocker: the disk map reads an encrypted volume as on; "Save the key
   first" opens Safeguards and finds the key.
9. Debloat restore point with System Restore on, off, and within 24 hours of
   an earlier point (ask before running on the owner's own PC).
10. SFC, DISM /RestoreHealth and chkdsk /scan on Windows 10 and 11, including
    pending-reboot and corrupt-store cases: Repairs shows the right outcome.
11. Two profiles (one signed out), and an Entra ID joined PC: Issue Scan and
    Startup find every account; toggling another account's Run item works.
12. Emsisoft current / out of date / Defender only / Defender off: the
    "Antivirus working" step ticks only when it should.
13. Run from the stick and from a copy on C:, and on an eMMC laptop: the stick
    is left out, the system disk never is.
14. Surface read test on a bad drive, restart the app: the capped health
    survives; swapping two same-size drives in one dock never mixes results.
15. wbadmin failing part-way across several volumes is registered.

### Owner's systems (context for later work, no addresses here)
- The shop has Microsoft 365 (OneDrive), a self-hosted Nextcloud and a TrueNAS
  server. TrueNAS is LAN-only (backups). Nextcloud is the preferred way to get
  the customer report PDF onto a Syncro ticket (upload, expiring share link,
  Syncro `attach_file_url`); still to confirm whether it is reachable from the
  internet. OneDrive Graph download URLs are the fallback.

## 29. Customer report filled in by the job (0.86.0)

Stage A records what a guided job did, so the customer report (stages B and
C) can say it. Nothing on screen changes yet apart from two new optional job
steps and the Data on this stick listing.

- **Job record store** (`src/main/job-record-store.js`, IPC in
  `src/main/report-ipc.js`, channels `jobrec:get/update/findRun/clear`):
  `job-records.json` in the data folder, one record per Syncro ticket id,
  rebuilt from a strict shape on every read and write (like
  `checklist-store.js`). Removed after 90 days, newest 300 kept, listed in
  Settings > Data on this stick as "Job records for customer reports"
  (included in "delete everything about jobs"). A corrupt file is kept as a
  `.corrupt-<time>.bak` copy and read as empty.
- **What a record holds:** the job and its run id, the three yes/no answers,
  step ticks with their short results (the jobs.json word rules), the
  technician's name, a note for the customer, readings before and after
  (counts, health percentages, on/off values), the Issue Scan as counts only,
  the **names** of removed programs, start-up items switched off or on and
  privacy settings applied, numbers of drivers installed and junk cleared, the
  repairs run, and flags for agent, Emsisoft, asset, quote and backup.
- **What it never holds:** the customer's name, any path, file name or
  command line (a name that looks like one is dropped whole), volume labels,
  finding titles from the Issue Scan, or a raw serial. Drives and batteries
  are kept as a salted hash of the serial (model and size when there is no
  usable serial), so the report can tell a replaced part. The record also
  holds a salted hash of this PC's id: a record made on another PC is never
  changed or used. A Windows account SID in a name (scheduled tasks such as
  "OneDrive Startup Task-S-1-5-21-…") and the PC's Windows user name are cut
  out, keeping the readable part. The in-memory copy (no ticket, or the record
  refused) follows the same name rules.
- **One job per ticket:** while a record is unfinished and was touched in the
  last 12 hours, a different job on the same ticket is refused with "Ticket #N
  already has a job in progress on this stick…". Picking another job on this
  PC (Back to jobs) deletes the first job's record, since its ticks are
  cleared too.
- **Before readings** are taken when a job starts: from the reads made when
  the app opened (Overview and background reads, kept by
  `TMPrefetch.peekFirst`, which a tab cannot use up) if the app opened less
  than 12 hours ago, otherwise read fresh. Start-up items and
  `report/snapshot.ps1` (updates installed since the start, updates waiting,
  restart pending, antivirus, activation) are always read fresh. Each reading
  is kept once and never replaced. None are taken after a restart part-way
  through a job. Work done before the job was picked is included when the app
  opened less than 12 hours ago.
- **Ticket:** the record goes to the ticket loaded when the job starts (or the
  first one loaded after), and stays there if another ticket is looked at.
  With no ticket it is kept in memory only, until the app closes.
- `jobs.json` and §21's promise are unchanged: Finish still clears the step
  list. Finish now also marks the job record finished.
- New optional steps: "Fit a new drive" (repair, tune-up) and "Fit a new
  battery" (repair, laptops). New PC gains the Issue Scan and the report;
  Data recovery and Dead PC end with the report.
- `report:snapshot`, `report:scanFacts`, `report:backupHeld`,
  `report:branding` and `report:setTechnician` are in place for stages B and
  C. Logs record counts only.
- **Check on Windows:**
  - Run `src/main/report/snapshot.ps1` as administrator with and without
    `-Pending`, and with `-Since` set to an hour ago: compare installedSince
    with Settings > Windows Update > Update history, pending with what Windows
    Update offers (try it offline too), and reboot with a PC waiting to
    restart. Check antivirus with Defender alone and with Emsisoft installed,
    and activation on an activated and an unactivated PC. Time it.
  - Start a New PC job with a ticket loaded and check `job-records.json`:
    before readings present, no serial, no customer name, no path.
  - Restart the app part-way through a job: the record should carry on
    against the same ticket with no new before readings.
  - Swap a drive (and a laptop battery) between start and Finish: the
    hashes should differ. A drive in a USB caddy with no serial should fall
    back to the model hash.
  - Switch a start-up item off and on again: it should net out.
  - On a PC with OneDrive or Google/Edge/Zoom update tasks in the Start-up
    list, switch one off during a job: `job-records.json` and the technician
    copy should show the task name without the "S-1-5-21-…" part, and no
    Windows user name anywhere. Startup-folder shortcuts (".lnk") are dropped
    whole by the name rules, so check how often that leaves the "Stopped N
    programs" line short.
  - Two PCs, one stick, same ticket: the second PC's job should be refused
    while the first is unfinished, and never use the first PC's record.
- **Open questions for the owner:**
  - Picking another job part-way deletes the first job's record. Is that
    right, or should it be kept as an unfinished job?
  - The note for the customer is free text and is kept on the stick for 90
    days with the record. A technician could type the customer's name in it.
    Should the report warn, or should the note not be kept after the report
    is made?
  - A second job on the same ticket is blocked for 12 hours after the first
    one's last change, unless the first is finished or its record deleted.
    Is 12 hours right?
- Stage C adds Finish and make report (the progress panel), the timer and
  ticket status, and extends this section.

### 29b. The report itself (stage B)

- **One builder, two copies** (`src/renderer/report-build.js`, a pure module
  also loaded by Node tests): `buildReport(data, { audience })` gives the
  customer copy (the approved sample: verdict, What we did, Before and after,
  Advisories, Health now, Quality checks, footer) or the technician copy (job
  steps with their detail, everything read before and after with where it
  came from, all advisories, BIOS, network, graphics, time on job, record
  status). The Report tab shows a switch between them. Print, Save as PDF and
  Save as HTML always use the customer copy.
- **Wording rules:** a line in What we did only when the record shows the work
  (Emsisoft only when its step is ticked; repairs only when they worked;
  junk only from 100 MB). Before and after only shows a row when both
  readings exist and something changed; crashes are never a row. A replaced
  drive or battery reads "New drive, N% health". Privacy uses the Privacy
  tab's bands. The words "Passed" and "full health check" are never used. A
  ticked quality check that a measurement contradicts (drive At risk,
  updates waiting, device problems, antivirus off) is left off the customer
  copy and shown on the technician copy as "Ticked, but the check found: …".
- **Advisories** come from Information's insights (single-channel wording
  depends on built-in or separate graphics), plus worn battery, Windows 10 end
  of support (worded by the Windows 11 check), antivirus off, not activated,
  low disk space and a serious Issue Scan finding. At most six on the
  customer copy, most serious first. Drive warnings are dropped when the
  drive was replaced (noted on the technician copy).
- **Health now** adds Secure Boot, TPM and antivirus (Security), and the
  condition and items when the PC came in. The free-text intake note goes on
  the technician copy on screen only, since its box invites things like
  passwords; it is never in the private Syncro note (§29e).
- **Branding:** shop name and logo from Settings > Branding (bundled logos
  inlined by main as images; `report:logo` is gone), contact line in the
  footer from the PC Builder handout settings.
- **PDF:** `report:savePdf` renders the customer copy in a hidden sandboxed
  window with scripts off, its own partition, only the page itself and data:
  images allowed, navigation and new windows blocked. The page must carry the
  report's own CSP. The temporary file (which holds the customer's name) is
  deleted before the save dialog opens. Default name
  `Service-Report-Ticket-<number>-<date>.pdf`, never the customer's name.
  `report:revealPdf` shows the saved file in its folder.
- **Send to Syncro** asks once, then posts the technician copy as a private
  note and a short customer summary as a public comment (plain HTML, no
  customer name, no styles or images). The question warns that Syncro may
  email the public comment. If the public post fails, a warning says only the
  private note went on, so it is not posted twice. After sending, the folder
  opens with the saved PDF selected (attach it by hand).
- Building the report no longer ticks the Report step; saving, printing or
  sending does, and is recorded on the ticket's job record.
- The Health Passport is gone: the Overview button and Quick Find now say
  "Build customer report".
- **Check on Windows:**
  - Save as PDF: open the PDF; check fonts, the logo, page breaks with many
    advisories, A4 margins, and that nothing is left in `%TEMP%`
    (`tm-report-*.html`).
  - Send to Syncro on a test ticket: both posts appear, the public comment
    reads well in the customer portal and in Syncro's email (if your settings
    send one); the private note stays private.
  - Show the PDF in its folder: Explorer opens with the file selected.
  - Print to a real printer from the Report tab: customer copy only.
  - A custom logo (PNG and SVG) and each bundled logo on the PDF.
- **Open questions for the owner:**
  - Should the public Syncro comment be optional (a tick box), for customers
    who should not get an email?
  - Print counts as "report made" even if the print dialog is cancelled
    (the browser does not say). Is that acceptable?
  - Should "Condition when received" be on the customer copy at all, or only
    on the technician copy?

### 29c. Finish and make report (stage C)

- **Finish and make report** replaces "Finish job" in the step list and
  "Finish up" in the job bar. When only the Customer report step is left, the
  bar reads "<job> · ticket #N · X of Y steps done" (the report step is not
  counted) with "Back to steps" and "Finish and make report".
- Finish asks first only when steps other than the report are still open
  ("…checks the PC again (about a minute) and opens the customer report… the
  job record stays with the ticket"). It writes the final ticks and the finish
  time to the job record **before** clearing jobs.json. If the record cannot
  be saved, jobs.json is kept and the toast says to check the stick and press
  Finish again. If another job already holds the ticket's record, Finish goes
  ahead and the report uses this session's record (kept in memory).
- The Report tab then opens with "Checking the PC again for the report": privacy
  settings, installed programs, drives and battery, start-up programs and
  Windows updates, devices and drivers, and the Issue Scan only when one was
  run during the job (it has a "Skip the Issue Scan" button). Each line shows
  a tick and its seconds, "could not check", or "skipped". These are the
  "after" readings in the record, and the report is built from the same reads
  (nothing is read twice). If anything failed or was skipped, the report
  carries "Some readings could not be taken today…" and the list stays on
  screen; otherwise the list goes once the report is built.
- If the ticket loaded at Finish is not the job's ticket, no report is built
  and the panel says which ticket to load.
- While PC Builder's Customer view is showing, Finish shows no toast and the
  report waits until Customer view is closed before it opens.
- After Send to Syncro, the Sent box also offers (each only on a click):
  "Stop the labour timer…" when a timer is running on that ticket (opens the
  usual Stop dialog with "<job>: N tasks done. Report sent." as the note;
  nothing is logged until its Stop button is pressed), and "Set the ticket
  status" with Syncro's own statuses, "Ready for collection" (or any status
  with "ready"/"collect") chosen, through the wrong-customer guard and a
  question that warns Syncro may email the customer.
- The Report step is ticked only by saving, printing or sending the report
  (after Finish, as `reported` on the ticket's record). A restart part-way
  through a job keeps the record and never takes new "before" readings.
- **Check on Windows:**
  - A full New PC job with a ticket, including a restart for updates, then
    Finish: time each after-check line (the sample says "about a minute"; the
    Windows Update line with the online search may take longer), and check the
    report's before/after rows against what was done.
  - Finish with the Issue Scan run during the job: the scan runs again from
    the Report tab, and Skip stops it cleanly. The Issue Scan tab keeps
    showing the scan from during the job (the new result is on the report
    only). If the Issue Scan tab is still scanning at Finish, the report waits
    for that scan and uses it instead of starting a second one.
  - Finish with the Startup tab open, then use the Startup tab: toggles still
    work after the after-check's `startup:list` (main's `startupKnown` reset).
  - Stop the labour timer from the Sent box on a real ticket: the minutes and
    note arrive in Syncro.
  - Set status from the Sent box on a test ticket: the status changes, and any
    Syncro automation on that status behaves as expected.
- **Open questions for the owner:**
  - Should the after-checks list stay on screen even when everything was read
    (it disappears now once the report is built)?
  - Should Finish offer the timer and status right away, before the report is
    sent? (Now they only appear in the Sent box after Send to Syncro.)


### 29d. Merged with 0.85.5, and the owner's answers

- **Merged with main (0.85.5).** The report keeps every 0.85.5 rule:
  - Drives: Drive Health's shared verdict (`tmDriveAssess`, with the surface
    read test). The app's own stick (`appStick`) is never listed or kept in
    the job record. Other USB drives are listed after the PC's own as "(USB
    drive)" and never count against the PC; the job record keeps only the
    customer's drives. The drive holding Windows is always the customer's.
  - Privacy: the Privacy tab's `TMPrivacy.rate` (the settings recommended
    for this job) and its bands (Excellent 90+, Good 75+, Fair 50+, Needs
    attention), for the before, after and "Health now" figures.
  - Crashes: the Crash tab's 30-day tally. Dates in en-GB.
  - Title by job type, as in 0.85.5: New PC Handover, Health Check Report,
    Maintenance Report, Condition Report, otherwise Service Report (also the
    Syncro subjects and the saved file's title). The approved sample showed
    "Service Report"; say if every job should use that instead.
  - Repairs: "What we did" says "repaired" only when SFC, DISM or Check Disk
    found and fixed something (0.85.5's outcomes); "found nothing" is a check;
    unfixed, waiting-for-restart and failed runs are not claimed and are
    named on the technician copy.
  - Health now has a Devices line ("Outstanding: N devices still show a
    driver problem"), and the privacy line says "N of the M settings we
    recommend are private".
  - Drive Health's shared verdict gives the "Drive is failing" (below 55%)
    or "wearing out" (below 85%) advisory for the PC's own drives, even when
    Information's quick look missed it.
  - The "Antivirus working" step, Recent problems, intake facts and the
    restore point before Debloat are unchanged.
- **Owner's answers applied:**
  1. Send to Syncro has a tick box "Post a private note only (the customer
     will not see it)", unticked by default. Ticked, only the technician copy
     is posted; it still ticks the report step.
  2. Print counts as the report made (unchanged).
  3. The job's "Post summary to ticket" button is gone; the report is the one
     way to post. The 0.85.5 warning (intake said a backup was required but
     the backup step was skipped, not done or left out) is now on the
     technician copy and the private note, never the customer's copy.
  4. The technician's name is remembered per stick from the report form (no
     Settings field).
  5. Privacy wording uses the Privacy tab's bands.
  6. Work done in the same session before the job was picked (within 12
     hours) counts in "What we did" (unchanged).
  7. The ticket's "reported problem" text stays off the customer report.
  8. No per-step notes and no boot-time before/after.
  9. `report:logo` was already gone; nothing on merged main calls it.
- **Check on Windows:**
  - SFC on a clean PC, then on one with damaged files: the report says
    "Checked Windows system files: no damage found" for the first and "Found
    and repaired" for the second; an SFC waiting for a restart is not claimed.
  - Run from the stick with a second USB drive plugged in: the stick is not on
    the report, the USB drive is listed last as "(USB drive)" and does not
    make the Storage quality check or verdict warn.
  - Send to Syncro with the private-only box ticked: one private note on the
    ticket, nothing the customer can see, no email to the customer.

### 29e. Privacy and security review (second pass, whole branch)

- **Intake note:** the checklist's Intake notes box invites "passwords left".
  It stays on the technician copy on screen and is no longer part of the
  private Syncro note.
- **PDF window:** the request filter now matches the temporary page by its
  file path, not by the text of its URL, so a different spelling of the same
  file (escaping, drive-letter case, a short 8.3 folder name) cannot block the
  page itself. Every other file, share and network request is still refused.
  Main also refuses a page whose CSP is not the first thing in `<head>`.
- **Temporary pages:** a `tm-report-*.html` page (it holds the customer's
  name) left in the temp folder by a run that was cut off is deleted when the
  app next starts.
- **Customer view:** the "ticket already has a job in progress" toast is not
  shown while PC Builder's Customer view is on screen.
- **Left as they are (for the owner):**
  - The job record is bound to the first ticket loaded after the job starts.
    If the wrong ticket is loaded first, the record (and the report's Finish
    message) follow that ticket; the technician has to spot the customer's
    name on the report before sending it.
  - The in-memory copy of the record (used when no ticket is loaded, or the
    stick refused the record) drops paths, command lines and SIDs like the
    stick does, but cannot cut the PC's Windows user name out of program
    names: only main knows it. That copy can reach the private Syncro note.
  - The note typed for the customer is free text kept for 90 days with the
    job record, so a name could be typed into it (open question in §29).
- **Check on Windows:**
  - Save as PDF from an account whose temp folder has a short 8.3 name (for
    example `C:\Users\ALEXRO~1\AppData\Local\Temp`) and from one with a
    space or an accented letter in the user name: the PDF is made, and no
    `tm-report-*.html` is left in `%TEMP%` afterwards.
  - Close the app while "Making the PDF…" is showing, start it again: no
    `tm-report-*.html` is left in `%TEMP%`.

### 29f. Correctness review (whole branch)

What was fixed so the report never claims more than was measured:

- **Before and after (customer copy):**
  - The Storage row only appears for a replaced drive. The same drive's
    health can read differently at Finish because Drive Health's surface
    read test ran, or SMART drifted by a point; neither is the work's doing.
    The technician copy still shows both readings.
  - The Privacy row only appears when both readings were rated on the same
    number of settings.
  - A "before" reading that came back after the job (or work adopted from
    earlier in the session) had changed it is left out and listed under
    "Not read" on the technician copy. The start-up list, which is always
    read fresh at the start, is the usual case.
  - The job's first Issue Scan is marked as run after work started when
    something had already been changed (or a step that changes the PC was
    ticked, or the app was restarted part-way). It is then not shown under
    "When it came in". New PC setup runs its scan late in the job, so its
    scores are on the technician copy only.
- **Wording:** "Our final scan" only when the scan was re-run at Finish
  (otherwise "Our last scan"). Emsisoft that was already running when the job
  started reads "Checked that Emsisoft Anti-Malware is running", not "Set up".
  Built-in graphics are only mentioned when the PC's graphics were read. A
  quality-check issue on its own points the verdict at Quality checks.
- **Windows updates installed:** only updates with a KB number count. Microsoft
  Defender's definition and platform updates (Windows installs them several
  times a day) and Windows Update drivers (counted by the Drivers tab) are
  left out.
- **Drivers installed:** a library driver that Windows added but did not use
  (the rescan shows it kept its own driver) is no longer counted as a driver
  update on the report. One waiting for a restart still counts.
- **Rebuild later:** the updates found waiting at Finish are kept, so a ticked
  "Windows updates applied" is still left off the customer copy when updates
  were waiting.
- **Send to Syncro:** pressing it again after a full send posts nothing and
  says the report is already on the ticket. After the public summary failed,
  pressing it again posts only the summary. The private-note-only post no
  longer says a public comment was posted.
- **Finish with no ticket:** when the ticket is loaded afterwards to send the
  report and it has no job record of its own, the report still uses this
  job's record instead of an empty one.

**Check on Windows:**
- On a PC with Defender running, start a job, leave it an hour or more, install
  one cumulative update, Finish: the report says 1 Windows update (not the
  definition updates Windows installed meanwhile). Also check the count after
  a feature update (it has no KB number, so it is not counted).
- Start a Tune-up, switch off a start-up item straight away (within a few
  seconds), Finish: no "Programs starting with Windows" row; the technician
  copy lists startup under "Not read".
- New PC setup: the Issue Scan step near the end, then Finish: no health score
  row on the customer copy; the technician copy shows both scores.
- Finish a job with no ticket loaded, then load the ticket and build: the
  report still shows what the job did.
- Send to Syncro twice on a test ticket: only one private note and one public
  comment.

**Owner question:** the Data and Won't start jobs now end with the report. When
TM Toolset runs on a bench PC rather than the customer's (for example, copying
files from a customer's drive on a USB caddy), "Health now" describes the bench
PC. Should those jobs' reports leave out Health now and the advisories?

### 29g. Release 0.86.0

0.86.0 ships the whole report rework (sections 29 to 29f) on top of 0.85.5.
Both reviews passed: privacy and security (four fixes), then correctness
(fifteen fixes). Built and tested in a Linux container only.

**Bench test on Windows before relying on it (one test ticket is enough):**
1. Load a test ticket, pick a Tune-up job, do two or three steps (switch off a
   start-up item, run Clear Temp, apply a privacy setting).
2. Press Finish. The after-checks run and the report opens with "When it came
   in" and "Now" columns that match what you did.
3. Save as PDF: an A4 PDF named after the ticket, with the shop footer and no
   trade prices.
4. Send to Syncro: one private note (technician copy) and one public comment
   (customer summary). Check both in Syncro and on the customer portal, and
   whether Syncro emailed the customer. Then try again with "Post a private
   note only" ticked on another ticket.
5. Drag the PDF onto the ticket by hand.

**Still open for the owner:**
- Report title: by job type as in 0.85.5 (New PC Handover, Health Check
  Report and so on), or "Service Report" for every job as in the sample?
- Data and Won't start jobs on a bench PC: leave out Health now (29f)?
- The record follows the first ticket loaded after a job starts (29e).

## 30. Boot repair screen (0.87.0 to 0.88.2)

A new **Boot repair** item in the menu, under Boot drive. It rebuilds a PC's
Windows boot files (the diskpart and bcdboot steps) without the command line.
It is built on the boot repair engine (`src/main/bootrepair/`: the PowerShell
engine, `rules.js`, `bootrepair-ipc.js` and `TM-BootFix.cmd`), merged here on
top of 0.86.0. The screen follows the approved sample as drawn. Released in
0.87.0 (see 30e). Built and tested in a Linux container only, so nothing here
has run against a real disk.

### 30a. What was built

- **Where it is running.** Before the first look, two cards explain the bench
  (customer's drive in a caddy or dock) and the rescue stick (Medicat's Mini
  Windows 10). After a look, one card says which it is and what is protected.
- **Pick the Windows install.** Each install is a radio card: Windows name,
  build and letter; the drive (model, size, USB caddy or dock, GPT or MBR); the
  Windows partition (size, used, last used); and the boot partition's state.
  Pills say "Boot files missing", "Not locked", "BitLocker on", "Older install"
  and so on. Nothing is picked for you. Installs that cannot be repaired are
  shown greyed out with the reason in plain words.
- **Protected, can't be picked.** The drives the app will never touch (this
  PC's own drive, the TM Toolset stick, a Ventoy or Medicat stick, clones,
  offline or read-only drives) are listed with a padlock. The engine now
  reports these drives (model, size, letters and a fixed reason); nothing from
  that list is logged.
- **The plan.** Numbered steps in plain words, any warnings, and the commands
  (shown by default; "Hide the commands" is remembered). A "Boot manager
  certificate" choice sits under the commands: Automatic (same family as the
  current boot manager; 2011 with a warning when it cannot be read), 2011, or
  2023 when this system can write it.
- **Repair.** Main asks in its own dialog first. The progress list ticks off
  each step with its time; "Stop" works until writing starts, then says it is
  too late to stop safely. The result card always comes from the repair itself.
- **After a repair.** "Boot files rebuilt and checked", what to do next (bench:
  put the drive back; rescue: take the stick out and restart), "Show the
  checks", "Add a note to the ticket" (only when pressed, through the shared
  Syncro note helper) and "Show the backup".
- **When it fails.** The reason, the checks, "Show what Windows said", and only
  when the engine offers them: "Try again with a fresh boot menu" and "Format
  the EFI partition and rebuild…". The format card asks for `FORMAT <disk
  number>` to be typed, then main asks once more with a box to tick. When the
  boot partition cannot be read at all, the plan offers the same format card
  instead of a repair.
- **BitLocker.** A locked drive's card says it is locked and to unlock it with
  the 48-digit recovery key first, then press Look again. Unlocking inside the
  app is not built (owner's decision).
- **Another operating system on the boot partition.** When the scan finds a
  Linux or other boot loader (for example `\EFI\ubuntu`, `shimx64.efi`,
  `grubx64.efi`), the plan warns that Windows will probably start by default
  afterwards and the other system may need choosing from the boot menu. OEM
  folders such as `\EFI\HP` do not count. Folder names are never shown or
  logged.
- **TM-BootFix.cmd on the stick.** At start-up the packaged app puts a small
  `TM-BootFix.cmd` next to `TM Toolset.exe` when it is missing, or when it is
  an older copy of TM Toolset's own launcher. Any other file of that name is
  left alone. The launcher calls the real script inside the app folder, which
  the code-only update zip carries, so updating to this version and starting
  the app once puts it on the stick.
- **One job at a time.** NAS and USB backups, system images, partition changes
  and the boot stick maker (which erases the stick) now refuse to start while a
  boot repair is running ("A boot repair is running. Wait for it to finish,
  then try again."). Boot repair already refused to start while any of those
  ran.
- Customer view lives only inside PC Builder, so it can never be on screen at
  the same time as this page; nothing extra was needed.

### 30b. Windows bench test (in this order; scrap disk for the format test)

1. **Bench PC, customer disk on a caddy.** Connect a Windows 10 or 11 disk
   whose boot files have been deleted (copy them off first). Open Boot repair
   and press Look for Windows. Check: the bench PC's own drive and the TM stick
   are under "Protected, can't be picked"; the customer disk shows "Boot files
   missing"; the drive model, size and last-used date look right.
2. Pick it, press Next, read the plan and the commands, then Repair boot
   files. Check the progress ticks, the result card and "Show the checks".
   Then check `bcdedit /enum firmware` on the bench PC is unchanged and the
   bench PC still starts normally.
3. Put the disk back in its PC and start it. It should start Windows.
4. "Show the backup" opens the dated folder under
   `TM-Toolset-Data\boot-repair-backups`, with `manifest.json` and
   `README.txt`. "Add a note to the ticket" on a test ticket posts one private
   note.
5. While a repair runs, try to start a NAS backup and to make a boot stick:
   both must refuse with the boot repair message.
6. **Mini Windows 10 from the Ventoy/Medicat stick.** Start a test PC from the
   Medicat stick, plug in the TM stick and open TM Toolset from it. Note:
   whether it opens at all; whether the screen says "Running in a rescue
   environment"; that the Medicat stick and the TM stick are protected; whether
   PowerShell, the Storage cmdlets, manage-bde and mountvol are there (the
   engine reports what is missing). Repair a PC whose boot files were deleted
   and check it starts without choosing anything in its boot menu.
7. **TM-BootFix.cmd fallback.** On the stick, check `TM-BootFix.cmd` is next to
   `TM Toolset.exe`. In Mini Windows 10, double-click it: it should list the
   Windows installs, show the plan, and repair after typing REPAIR. If
   PowerShell is missing there, it should print the manual steps and run
   nothing.
8. **Format path, scrap disk only.** On a scrap disk, wipe the EFI partition's
   file system (for example with diskpart `format fs=ntfs quick` on that
   partition only). Look again: the card should say the boot partition cannot
   be read and offer "Format the EFI partition and rebuild…". Type
   `FORMAT <disk number>`, tick the box in the dialog, and check the partition
   is FAT32 again and Windows on that disk starts.
9. A dual-boot disk with Linux: the plan shows the other-system warning. After
   the repair, check Linux can still be chosen from the PC's boot menu.
10. A BitLocker-locked disk: the card says it is locked and offers nothing.
    Unlock it (double-click on the bench PC, recovery key), press Look again:
    it is offered, with the warning that the PC may ask for the recovery key
    once.

**Still needs Windows from the engine notes:** `\\?\Volume{...}\` paths in
PowerShell 5.1, `Add-PartitionAccessPath` on a USB-caddy ESP, real diskpart
output for the fallback tier, `format.com` on a volume GUID path, and
`Get-SecureBootUEFI -Name dbx` in Mini Windows 10.

### 30c. Safety review of the screen (fixes on feat/boot-repair-ui)

Checked: the page only ever sends a scan key or a plan id (preload coerces,
main checks 32 hex); plans stay single use and expire; the engine's re-checks
before the letter, before `#writing` and before a format are unchanged by the
merge; `FORMAT <n>` is checked in main and the tick box is in main's own
dialog; no `innerHTML`, inline handlers or style attributes; drive models and
Windows names go in with `textContent`; logs carry codes, counts, sizes, build
and disk number only; the ticket note is built only when "Add a note to the
ticket" is pressed and goes through `tmSyncroPost` (wrong-customer guard
included). Fixed:
- **Two engines at once from one stick.** The app's busy flag cannot see
  TM-BootFix.cmd running in another window, or a copy of the engine still
  finishing after "Close anyway" on the close question. Two engines could then
  write the same boot partition, and the next scan's leftover-letter clean-up
  could pull the temporary letter out from under an engine still writing. The
  engine now holds `boot-repair-backups\.engine.lock` (an open handle with no
  sharing, so Windows drops it when the process ends: never stale) for run,
  format and console, and clean-up waits up to 10 seconds for it, then
  refuses. A second engine gets "A boot repair is already running, here or in
  a TM-BootFix command window".
- **Restart into recovery** (Backup tab) restarted the PC even in the middle
  of a boot repair. It now refuses while one runs, asks again after its own
  question, and the page shows that reason instead of "restart another way".
  The capacity test (fills a drive with test files) and Optimise (trim/defrag)
  also refuse while a boot repair runs.
- **Asked again after the questions.** Backup restore (apply) and partition
  format check for a boot repair again after their confirm dialog, and boot
  repair checks for other jobs again after its own (main now passes a check
  that leaves boot repair itself out, `otherJobsRunning`).
- **TM-BootFix.cmd placement never follows a link.** A symbolic link,
  junction, folder or oversized file of that name is left alone; a new file is
  created only if nothing is there; an update is written beside it and renamed
  over it, so a hard link to another file is never written through.

Bench test additions (30b): 11. Start TM-BootFix.cmd in a command window and
leave it at its first question; in TM Toolset press Look, then try a repair:
it must refuse with the "already running ... TM-BootFix command window"
message and leave no letter. Close the command window and try again: it runs.
12. During a repair, press Restart into recovery on the Backup tab: it must
refuse with the boot repair message.

### 30d. Correctness and usability review of the screen

Checked against the approved drawing: menu place and NEW mark, where-it-runs
card, the list with pills and the protected drives, the plan with its steps
and commands, progress, the success card with "Add a note to the ticket" and
"Show the backup", the failure card with "Format the EFI partition and
rebuild…" and "Try again with a fresh boot menu", the format card (typed
`FORMAT <n>` plus the tick box in main's own dialog), the locked-drive card
(no unlock box, as decided), the Linux loader warning, no Windows found, and
the console fallback. Every engine result code and warning has plain-words
text. Fixed:
- **Progress after a failure ticked steps that never ran.** The engine removes
  the temporary letter in its clean-up after any failed step, and the list
  ticked everything before that, so a failed bcdboot showed "Fresh boot files
  written" and "New boot files checked" as done and the letter removal as the
  failure (and a stopped run showed the same). Now only steps the engine
  started can be done, the failed step is taken from the engine's code (or is
  the last one it started), steps it never reached stay unticked, and the
  letter removal is done or failed from its own check.
- **Older BIOS drive with Windows on the active partition** showed the whole
  Windows partition as "the 476937 MB boot partition" in the card, the plan
  and the ticket note. It now says the boot files are at the top of that
  Windows partition.
- **Rescue system with no firmware boot menu entry**: the engine's note (choose
  the drive once from the PC's boot menu) was hidden in "Show the checks" with
  a tick. It is now shown on the result card and never as a passed check.
- **Missing PowerShell and the console fallback**: the screen said
  TM-BootFix.cmd "runs the same repair", which is not true when PowerShell or
  the disk tools are missing (it shows the manual steps then). The messages
  now say where the file is (next to TM Toolset.exe on the stick) and how to
  get the manual steps (`TM-BootFix.cmd manual` in a command prompt).
- **Keyboard focus** was dropped to the page after each look, when a run
  started, after Back, Leave it and Escape on the format card. It now goes to
  Look again, the progress list, the picked install or the plan's button. The
  lead line is read out after each look, and the result is named by its
  heading.
- The locked-drive text says where the customer finds the recovery key
  (aka.ms/myrecoverykey), as drawn. With no Windows found, the Next button and
  its note are hidden.

Left as drawn or noted (not bugs): the console fallback asks for REPAIR rather
than the drawn "Y" (stricter); the plan lists the temporary letter before the
copy (the copy needs the letter); after a success the way back is Look again,
as drawn. The electron-builder portable .exe runs from a temporary folder, so
its TM-BootFix.cmd launcher lands there, not on the stick: the stick install
(unpacked folder, the one that self-updates) is the one that gets it.

### 30e. Release 0.87.0

0.87.0 ships the boot repair engine and the Boot repair screen (sections 30 to
30d) on top of 0.86.0. Both reviews passed: safety (four fixes, including one
engine per stick and no restart or drive fill while a repair runs), then
correctness and usability (six fixes, including honest progress after a
failed step). Built and tested in a Linux container only.

**Do not use it on a customer's PC until bench tests 1 to 12 in 30b pass on a
scrap disk.** Until then, keep using the command line or TM-BootFix.cmd's
manual steps for real jobs.

### 30f. Temporary letter check (fix after the first bench run)

**What went wrong.** On the first real bench run (0.87.0/0.88.0) "Drive
checked, still the same one" ticked, then "Give the boot partition a
temporary drive letter" failed with "The temporary drive letter did not point
at the boot partition, so nothing was written." Nothing was written, as
designed.

**Cause (inferred, not yet confirmed on Windows).** The engine checked the
new letter in one place only: Windows' partition list from the Storage
cmdlets (Get-Partition), read once, straight after the letter was given.
Microsoft's documentation says that list is a cache (Update-HostStorageCache
"re-enumerates Disk, Partition and Volume objects"), and that the Storage
service may refuse a letter for an EFI partition, in which case the engine
gives it with mountvol instead. A letter given that way, or one Windows has
not finished adding, is not in the cached list, so a correct letter looked
missing. The same check ran again after the backup.

**What changed** (branch fix/bootrepair-letter):
- The letter is accepted if the partition list shows it on exactly the
  planned boot partition, **or** if Windows' own drive-letter list (mountvol;
  Win32_Volume only on a system with no mountvol) says it is the planned
  partition's volume and the
  partition list has that volume on exactly the planned partition (same disk
  ID, offset, size and partition ID). The two must agree. A letter shown on
  another partition, or on two, is still refused at once.
- It asks again for up to about 10 seconds, refreshing the Storage list
  first (when the system has Update-HostStorageCache). Same check after the
  backup. The diskpart fallback tier is unchanged (no volume IDs there).
- If giving the letter reports failure but the letter is on the planned
  partition, the repair carries on; if it is on something else, it is left
  alone. Removing the letter waits for it to go and still only uses
  mountvol /D while the letter points at the planned partition. If the
  Storage cmdlets and mountvol both refuse, diskpart gives the letter (disk
  ID read again first).
- Safety review on the same branch: while two connected drives carry the
  planned disk ID (a clone), no letter is accepted (label `two-disks`).
  diskpart only gives or removes the letter after `detail partition` shows
  that partition number is the planned partition (offset and partition ID),
  and only removes it while diskpart shows the letter on it, in both tiers.
  Each Update-HostStorageCache is run as a job and given 15 seconds; one that
  runs over is stopped and no more refreshes are asked for in that run.
- A failure now adds one sentence saying which part failed, for example
  "Windows did not show the new letter on the boot partition in time." or
  "That letter was already in use by another drive." The app log and
  TM-BootFix.cmd show the same short label (never a letter or an ID).

- Correctness review on the same branch: mountvol's exit code is not
  documented, so its answer is read from what it prints (exactly one volume;
  its usage text, which lists every volume, never counts). A way of giving
  the letter that reports success but leaves no letter no longer stops the
  next way (Storage cmdlet, then mountvol, then diskpart). The log and
  TM-BootFix.cmd now also say which way gave the letter (`how storage`,
  `how mountvol` or `how diskpart`). If the check after the backup fails, the
  progress list shows the backup as done (it finished) and the letter step as
  the failed one.

**Re-test on the same PC:** bench tests 1 to 6 in 30b again. If the letter
step fails again, note the extra sentence on the failure card (or the label
in the log, for example `detail not-seen, how mountvol`): it says which part
failed and which way the letter was given. Even when it works, the `how`
label in the log confirms which cause it was.

### 30g. Failing-drive warning and Windows recovery after a repair

**Failing drive.** The scan now reads the health of each drive that holds a
Windows install: Windows' health and operational status, the reliability
counter (wear, temperature, power-on hours) and SMART's failure prediction.
It is given 20 seconds in all; a read that hangs is left behind and the drive
shows as unknown. Serial numbers are never read.
- Same bands as the Drives tab: health is 100 minus wear, capped at 40 when
  Windows' health is anything but Healthy (as the Drives tab does; for
  "Unknown" only with live readings on an internal drive, so a USB caddy is
  never a false alarm). **Below 55% is failing** (the Drives tab's Failing
  band), 55 to 84% is worn. Windows' own failure flags (Unhealthy, Warning,
  Predictive Failure, SMART PredictFailure) also count as failing; when only
  a flag says so, no percentage is shown (never "failing, 98% health").
- A USB caddy that does not pass SMART on (no temperature or power-on hours)
  is unknown: no warning, no pill.
- Failing: a warning first on the plan ("This drive is failing (1% health
  left). Copy the customer's data off first: ..."), one line in the start
  confirmation (and the format dialog), a red pill on the install card, a
  line in the ticket note, and the same in TM-BootFix.cmd. Worn: an amber
  pill and a note line only. The repair is never blocked.
- The page and the log only get the state and a whole percentage.
- A health read stuck in a driver or WMI call is left on its own thread, and
  PowerShell would wait for it before the process ends. So when a read was
  given up on, the engine ends its process as soon as its answer is written
  (scan and TM-BootFix.cmd).
- The Drives tab also uses full SMART (ATA attributes, NVMe spare, media
  errors), so its percentage can differ from this one on the same drive.
  Fixed in the app by 30i (the worse of the two counts); TM-BootFix.cmd still
  uses this check only and now says so.

**Windows recovery (WinRE).** Microsoft's BCDBoot page says bcdboot erases an
existing boot entry for that Windows and its values unless /m is used, so a
repair can unlink Windows recovery. Not automated, on purpose: `/m` merges
from "the current BCD store" (unclear which store on a bench PC, and old values
may carry the fault), and `reagentc /enable` or `/setreimage` act on the
running PC's own boot menu and firmware, not the customer's drive. Microsoft
documents that a lone `reagentc /enable` does not put back a deleted recovery
boot entry while reagentc still thinks recovery is on (the push-button reset
article: the first run cleans up, the second enables), and its "Add an update
package to Windows RE" page uses `reagentc /disable` then `reagentc /enable`
so recovery is "correctly configured for your Windows installation". Instead,
the check after bcdboot reads the same `bcdedit /store` output it already
reads (no new command, still on the checked temporary letter). It looks for the
Windows entry's `recoverysequence` pointing at a RAM-disk `.wim` entry. Linked:
a passed check. Not linked or unclear: the result card, the ticket note and
TM-BootFix.cmd say "When Windows starts, open Command Prompt as administrator
and type reagentc /disable, then reagentc /enable. That switches Windows
recovery back on: reagentc /info should then say Enabled." It is never a
failed check. The log says `recovery recovery-linked`, `-not-linked` or
`-unknown`.

**Bench test (Windows):**
1. A good drive in a caddy, then a USB stick or caddy known to hide SMART:
   look for no health pill and no warning. Check the scan time is no
   longer than before. The log line `scan ok ... failing 0`.
2. A worn or failing drive (or a scrap one the Drives tab shows as Caution or
   Failing): the pill and percentage should match the Drives tab, give or take
   the full-SMART difference. On a failing drive, check the plan warning, the
   start confirmation line, the note and `health failing` in the plan log
   line. Do not repair a customer drive to test this.
3. Repair a drive whose Windows has recovery on (`reagentc /info` on that PC
   said Enabled). After the repair, note what the result card says about
   recovery. Start the PC and run `reagentc /info` (note the status and the
   BCD identifier), then try the recovery screen (Shift + Restart). Run
   `reagentc /disable` then `reagentc /enable` and check `reagentc /info`
   says Enabled and recovery starts. Report all of it, so the check
   can be confirmed (or the wording changed) against real bcdboot behaviour.
4. Same with "Repair with a fresh boot menu" (expect the next step every time)
   and in TM-BootFix.cmd (same lines in the console).

### 30h. Release 0.88.1

0.88.1 is a fix release for Boot repair on top of 0.88.0 (sections 30f and
30g). Both reviews passed (SAFE_TO_MERGE).

- The temporary drive letter is accepted when Windows' disk list lags behind,
  but only when it points at exactly the planned boot partition (30f).
- The plan warns when the drive holding Windows is failing or worn, using
  the Drives tab's sums. It does not block the repair (30g).
- After a repair, if Windows recovery is no longer linked, the result card,
  ticket note and console say to run reagentc /disable then reagentc /enable
  once Windows starts (30g).

Known gap: the health check reads only Windows' own counters, not full SMART.
A hard drive the Drives tab marks as failing from reallocated or pending
sectors can still show no warning here. Reusing the Drives tab's SMART read
is the next fix.

Bench: re-run 30b tests 1 to 6, then the 30f and 30g bench steps, on a scrap
disk before using it on a customer's PC.

### 30i. Boot repair uses the Drives tab's full SMART reading (fix/bootrepair-smart)

**What went wrong.** Boot repair's failing-drive warning (30g) read only
Windows' own counters. The Drives tab (Drive Health) also reads full SMART:
reallocated and pending sectors on a hard drive, spare and media errors on an
NVMe drive. So a drive the Drives tab showed as 1% Failing could get no
warning in Boot repair, and the ticket note could even say 100%. This
happened on the bench: a repair was tried on a drive the Drives tab showed at
1%.

**What changed.**
- The health sums and bands moved out of `drives-ui.js` into one shared file,
  `src/renderer/drive-verdict.js` (`window.TMDriveVerdict`, loaded by a
  script tag just before `drives-ui.js`). Drive Health uses it, Boot repair
  uses it, and main's boot repair rules require the same file for the "worse
  of two readings" rule. The code was moved, not rewritten: Drive Health gives
  exactly the same answers and the same page (checked on 2,500 drives and in
  Chromium, before and after).
- When a plan is shown, Boot repair reads Drive Health's view of every disk in
  that scan through the existing `drives:list` (once per scan; Look again reads
  again). No new IPC channel. A record counts only if it has the same disk
  number and the same size (Drive Health gives GiB, the scan GB; within
  1.5 GB). Only when a size is missing does the model have to match. Its
  verdict is Drive Health's own (`tmDriveAssess`): SMART plus any surface read
  test Drive Health already has of that very drive. Drive Health only reuses a
  surface test for the same number, size and its own drive hash, so a test of
  another drive in the same bay is never used. The records are reduced to a
  state and a percentage straight away; Boot repair never reads, keeps, shows
  or logs a serial number.
- The worse of the two verdicts counts (Windows' own check from the scan, and
  Drive Health's). Unknown never hides a known reading; both unknown means no
  warning, as before. For the same state the lower percentage is shown.
  Failing in either: the plan warning, the start confirmation line (and the
  format dialog), the red pill and the ticket line, with the same words as 30g.
  Worn: the amber pill. A better Drive Health reading never removes Windows'
  failing warning.
- Main words everything: the page sends the reading with the plan, start and
  format requests (`health: { state, pct }` only, coerced in the preload);
  main keeps the worse of it and its own, so the page can only make the
  warning stronger. The ticket note uses the health main confirmed with.
- Timing: the plan shows at once; when the reading arrives (`drives:list` can
  take a while) the plan is made again with it and the warning appears. If
  Start is pressed while the reading is still on its way, the screen says
  "Reading the drive's health first. This can take up to a minute" and waits
  for it (up to 65 seconds: `drives:list` itself is stopped after 60), then
  main's confirmation uses the latest verdict. A reading that fails or never
  comes does not stop the repair; Windows' own check stands.
- The ticket note says where the health came from: "(Drive Health and
  Windows' own check)" when Drive Health's reading was used, "(as Windows
  reads it)" otherwise. (Not "full SMART": Drive Health's reading can come
  from Windows' reliability counters or a surface read test alone.) The app log adds `smart failing` (or ok, worn) beside `health`
  on the plan and start lines: state codes only.
- TM-BootFix.cmd (no app, no Drive Health) keeps Windows' own check and now
  says so under the list: "Drive health here is Windows' own check only (not
  full SMART), so a failing drive can show no warning. If in doubt, copy the
  customer's data off first."

**Choices made.**
- A Drive Health reading from earlier in the session (before this scan) is
  not used on its own: without the serial, Boot repair cannot prove it is the
  same physical drive (disk numbers move when caddies are swapped). The fresh
  read is matched by number and size instead, and Drive Health's kept surface
  tests are matched by its own drive hash.
- Matching is by disk number and size, not model: the scan's model comes from
  the Storage cmdlets and the Drives tab's from Win32_DiskDrive or the USB
  bridge, and they may not match word for word (not checked on Windows). So if
  a drive is swapped for another of the same size in the same bay after Look
  again, the plan can show the new drive's reading. The repair itself is still
  safe: the engine re-checks the disk ID before writing and refuses a changed
  drive, and Look again reads both again.
- Start waits for the whole of `drives:list` (review fix: it first gave up
  after 8 seconds). A failing drive is often what makes the SMART read slow,
  so giving up early would have dropped the warning on exactly that drive.
  The wait only happens when Start is pressed before the reading is back,
  and the reading starts as soon as the plan is shown.

**Tests (Linux, stubbed IPC).** `scratchpad/fix-brsmart.test.js`: 100 checks
on the branch; on c204bfe 60 fail (the new checks). Boot repair suites as
before (only the known version and FOLLOWUPS checks fail); the old preload
check in rv-bootrepair fails because plan/run/formatEsp now also send the
reading (an adapted copy passes). Two Drive Health suites read drives-ui.js on
its own and need drive-verdict.js loaded first (adapted copies pass).

**Bench test (Windows).**
1. A drive the Drives tab shows as Failing because of reallocated or pending
   sectors while Windows still calls it Healthy (a scrap drive). In Boot
   repair, pick it: the plan should show "This drive is failing (N% health
   left)" within a few seconds, with the same N as the Drives tab. Press Back:
   the card has the red pill. Press Repair at once after the plan shows: the
   start confirmation must have the failing line. Cancel there. Check the log
   line `plan ok ... health failing, smart failing`.
2. A good drive in a caddy: no pill, no warning; the plan shows as quickly as
   before. Note how long `drives:list` takes on that PC (Drives tab Refresh),
   and in the rescue system (Medicat): Start waits for it when pressed
   straight after the plan shows, for up to a minute.
3. A caddy that hides SMART: no warning, and the note says "(as Windows reads
   it)".
4. Compare the model names: note whether the Drives tab and Boot repair show
   the same model for the same drive (internal and in a caddy). If they
   always match, matching could also require the model (see Choices).
5. TM-BootFix.cmd: the new line under the list reads correctly at 80 columns.

### 30j. Release 0.88.2

0.88.2 adds section 30i on top of 0.88.1: Boot repair's drive health verdict
is now the worse of Windows' own check and the Drives tab's reading, so a
drive the Drives tab calls Failing is always warned about. Review passed
(SAFE_TO_MERGE) after one fix: Start now waits up to 65 seconds for the Drive
Health reading, where it used to give up after 8.

It also adds one line to the result card after a repair: if Windows begins to
start and then stops with a blue screen, try Safe Mode and then "Disable
driver signature enforcement" from Startup Settings. This came from a real
job where the fault was a start-up driver, not the boot files.

This closes the known gap listed in 30h. TM-BootFix.cmd still uses Windows'
own check only, and says so.

Bench: the 30i steps, plus one check that the new line shows on the result
card and that F8 on the laptop's error screen opens Startup Settings.

## 31. Group C: NAS backups, more guided jobs, hand-over and tickets (0.89.0)

Built on branch `feat/groupc` from the approved Group C designs
(`groupc-sample.html`, `groupc/bk.html`), taking the drawn choice each time.
Approval reached the build only through the workflow text. **Merging and
releasing still need the owner's own go-ahead.** No version bump, no zip.

### Stage 1: backups on the NAS (screens 1-8)

**What was built**
- Due-for-deletion nudge: once a day at start-up the app reads the NAS and,
  if any backups are past their delete-by date, shows one line with "Review"
  and "Not now". "Not now" hides it until tomorrow.
- Backup & Clone, **Stored backups** sub-tab: the NAS backups read from the
  configured backup folder (ticket, customer, PC, files or image, taken,
  delete-by, size, marks). Filter "Due for deletion" or "All". Register
  entries whose folder has gone from the NAS are listed separately with
  "Remove from the register".
- Delete: the confirm names every folder that goes, with its size, starts on
  Cancel and has a "Add a private note to ticket #N" box. Main re-checks every
  folder (inside the configured backup root, no `..`, no junction or link is
  followed, the manifest has not changed since the list was read, still due)
  before deleting. The register entry is marked deleted (kept, not removed).
  Logs record counts and bytes only, never folder or customer names.
- Backup & Clone, **Restore files** sub-tab (replaces the data job's whole-drive
  restore): 1 pick the backup, 2 choose accounts and folders and where each
  goes, 3 check this PC (robocopy list-only: counts new, same, newer on this
  PC, older on this PC; newer files on this PC are never replaced), 4 copy and
  count each folder three ways (manifest, NAS now, this PC). Older copies are
  kept aside only if ticked (Desktop\Older copies from backup N). OneDrive,
  the Outlook local store (.pst only) and the Chrome profile go to separate
  folders and start unticked. Optional Defender scan. "All there" only when
  all three counts agree; otherwise the folder and the shortfall are named.
  The ticket note gives counts only.
- File backups taken with "may be infected" ticked carry an infected mark in
  the manifest; the restore then starts Downloads and browser profiles
  unticked and ticks the Defender scan.
- Data job: the old PC's half ends with "Check the backup is all there"
  (ticked automatically when a complete file backup finishes). On the new PC
  a "carry on the data job here" line appears when the loaded ticket has a
  file backup from another PC; the job then opens with the old PC's steps
  already ticked from the manifest. The New PC job gains an optional "Their
  files are coming from another PC" question and the restore steps.

**Choices made where the drawing was silent (change if wanted)**
- The NEW pills on both sub-tabs are shown as drawn; take them off in the
  next release.
- Only backups past their delete-by date can be deleted. There is no "Keep
  longer" and no typed DELETE (neither is drawn).
- Empty parent folders (PC, then ticket) are removed too, only if nothing
  else is left in them.
- The note box in the delete confirm shows only when every ticked backup is
  for the same ticket.
- Register-only entries are removed by their id, never by a path from the
  renderer.
- Backups with no `_manifest.json` (older ones, and images) are listed but
  the Restore files tool doesn't offer them; images still go through Restore
  & Clone.
- "Check the backup is all there" runs on its own after a complete file
  backup; there is no button for it.
- Ticket notes allow comma-grouped counts ("48,213 files match").
- Sizes use 1024-based GB, as elsewhere in the app.
- The carry-on line shows when a ticket is loaded and no job is open (or the
  job picker is open). "Not now" hides it for this session only.
- The old "Verify" step is kept in the data list for Stage 2.
- The confirm's Delete button is the red one drawn (`deleteStyle` in
  `tmConfirm`, class `btn--destroy`), not the orange primary button.
- The app has a light theme as well as the dark one (Settings > Appearance);
  both are now compared (see "Design fidelity and accessibility review").

**Bench checks on Windows (not possible in the Linux container)**
1. Stored backups on the real NAS share: the list, sizes and marks match what
   Explorer shows; a backup taken with another stick shows correctly.
2. Delete one due test backup: only that folder goes, the empty PC and ticket
   folders go with it, the register shows it as deleted, the private note
   appears on the test ticket.
3. Make a junction inside a test backup pointing elsewhere: delete must not
   follow it (the target folder is untouched).
4. Restore a test backup with two accounts (one signed in with a Microsoft
   account), a OneDrive folder and a .pst: files land where step 2 said,
   newer files on this PC are kept, older copies go aside only when ticked.
5. Defender scan after a restore: the result line appears.
6. robocopy's list-only output is parsed in English only. Try once on a
   Windows set to another display language; if the counts are wrong, note it.
7. Run stored.ps1 and restore-files.ps1 under Windows PowerShell 5.1 (they
   were tested with PowerShell 7 on Linux against stubs).

### Stage 2: more guided jobs (screens 9-16)

**What was built**
- Job picker: two new cards, **Virus / malware clean-up** and **Windows
  reinstall**, marked New. Repair gains the question "Part being swapped" and
  New PC setup gains "Custom build". Every job now ends with **Hand it over**
  (Final checks, Customer report, Post the summary to the ticket).
- Virus clean-up: Book it in (the backup step is tagged "May be infected"),
  Find it, Clear it ("Repair Windows files" is ticked by the Repairs tab's
  DISM/SFC result, the same signal as Repair's "Do the repair" note), Check
  it's clean, Protect it, Hand it over. The Backup tab shows an amber "This
  PC may be infected" box while this job runs. The first Issue scan's counts
  per area are kept with the job (numbers only); the second scan ticks "Issue
  scan again, and compare" with "7 problems before, 1 now" and shows the
  compare panel at the top of the scan results.
- Windows reinstall: "Install Windows" can't be ticked while "Back up first"
  or "Check the copy opens" is still open. After the reinstall, with the same
  ticket in the top bar, the picker offers **Carry on the job**: the stick
  keeps a salted fingerprint of the PC's BIOS serial and of the ticket id
  (`jobs-salt` in the data folder, made once), never the values. Both must
  match, the job must not be expired, and this Windows must have no job of its
  own. The job record for the ticket moves with it, so the report covers the
  whole job.
- Repair with a part swap: "Record the part fitted" lists the ticket's lines
  (labour lines turned off, "Something else" last) and a kind of part guessed
  from the name. The stick keeps the kind only; the product name stays in the
  session and goes on the technician copy of the report. "Re-test the new part"
  opens Drive health, the memory test, Battery or Temperatures for that kind.
  "Update the Syncro asset" updates the PC's asset straight away only when
  exactly one asset with this PC's serial belongs to the ticket's customer,
  none belongs to anyone else and the Syncro agent does not look after it.
  Otherwise Information opens with "Save this PC to Syncro".
- Custom build: "Check the build against the order" at the top of Information
  sets the build saved in PC Builder for the ticket beside what Windows reads
  (titles only, never supplier codes or prices; the build's name is shown on
  screen and never saved with the job). Steps: check it, BIOS, memory speed
  (XMP/EXPO, ticked at 97% of the kit's speed), burn-in, temperatures under
  load, memory test (ticked by Diagnose's memory test result).
- Won't start: when "Work through it" is finished, "Found the fault?" offers
  "Carry on: quote and repair" and "Add steps from another job…" (tick boxes
  that list each group's steps; the OK button counts the steps it adds). Added
  steps have a dashed edge and an "Added" tag on their group, go before Hand
  it over and are never added twice.
- Customer report: lead sentences for the two new jobs ("…and checked it is
  clear." only when the second scan ran and found no problems), a recorded
  storage or battery part counts as replaced, steps added from another job
  are listed, and sending the report to Syncro ticks the summary step.

**Choices made where the drawing was silent (change if wanted)**
- Q1: 0.86.0 removed the job summary post. "Post the summary to the ticket"
  is shown after Finish (it is not counted in "Step N of 18"), its Open button
  goes to the customer report, and it is ticked when the report is sent to
  Syncro. There is no second posting button ("Post summary to ticket" in the
  drawing is not built).
- Card counts are worked out from the step lists, so a few differ from the
  drawing: New PC 20 (26 for a custom build), Tune-up 19, Health check 9,
  Back up or move data 10, Won't start 14.
- The asset dialog cannot show the asset's old values (the app does not read
  them from Syncro). It shows the values that will be sent, with the fitted
  part's row marked "New part", instead of the drawn old/new pair.
- "Different" in the build check only warns; the step stays open until it is
  ticked by hand or everything matches. Power supply, case and cooler are
  always "Check by eye".
- Memory speed uses the speed Windows reports (MT/s on most PCs) against the
  MHz in the part's title.
- "Temperatures under load" is ticked by hand until Stage 3 adds the load
  reading.
- Once "Carry on: quote and repair" has been used, that button is hidden;
  "Add steps from another job…" stays.
- `jobs-salt` is not listed in the "Data on this stick" view (it holds no
  customer data).
- Health check gains only the summary step, as drawn (no Final checks).
- The NEW pills on the two job cards stay until someone takes them off.
- A PC reinstalled twice for the same ticket can carry the job on again; the
  job is only ever held under one Windows.
- In a repair with the customer's files and a part swap, one NAS backup
  ticks both "Back up first" and "Back up or clone" (they wait for the same
  backup result). Untick one by hand if a second copy is wanted.
- A job can now hold up to 80 steps on the stick (was 60), so every step,
  added ones included, is kept.

**Bench checks on Windows (not possible in the Linux container)**
1. Virus job: run Repairs' DISM and SFC on a test PC and check that "Repair
   Windows files" is ticked with the result, and that the report shows it in
   "What we did" (customer copy only for a successful run).
2. Reinstall carry-on: start a reinstall job with a ticket, reinstall Windows
   on the same PC, open the app with the same ticket and check that "Carry on
   the job" appears, the ticks keep their dates and the report covers both
   halves. Repeat with a PC whose serial is "To be filled by O.E.M.": nothing
   must be offered.
3. Custom build: run the check on a real custom build saved in PC Builder;
   look at the memory speed (XMP/EXPO off and on) and the drive size row.
4. Memory test: read a real Windows Memory Diagnostic result and check that
   "Memory test" (or "Re-test the new part" for memory) is ticked.
5. Part swap: update a test asset in Syncro from the dialog, and check a PC
   with two assets of the same serial opens "Save this PC to Syncro".

### Stage 3: hand-over and tickets (screens 20-28)

**What was built**
- Quote from the ticket box: the ticket box has a **Quote** button and the
  Parts tab has **Diagnosis and quote**; both open the same dialog as the job
  bar. With no ticket loaded the dialog says so and offers **Pick a ticket**
  and **Create ticket…** (screen 21) instead of a dead end.
- Create ticket for a walk-in (screens 22-24): a slide-in panel. Step 1
  searches Syncro's customers (name, business, number of earlier tickets and
  the newest one; a "Same name" pill when two match). Phone, email and address
  are never sent to the page. Step 2 fills the subject and the first note from
  the job's answers and lists Syncro's own issue types and statuses. Nothing
  is made until **Create ticket…** and the confirm; the ticket then loads in
  the top bar. "Add a new customer" is offered only after a search, and asks
  for a name and one phone number or email.
- No duplicates: each create uses a one-off request id in main. A double
  click, a replay or a second window can't make a second ticket. If Syncro
  doesn't answer, the panel says it can't tell, and the same request can only
  be sent again after **Look for it now** has looked at the customer's newest
  tickets and found nothing. A new customer is added at most once per request.
  If Syncro doesn't answer while the customer is being added, that request
  stops there (search again and pick them).
- Carry the work over: work done before a ticket existed (results, readings,
  the job's ticks) carries over to the new ticket or a picked one, after
  "Bring it across…" is confirmed.
- Temperatures (screens 25-26): a 3-minute load test **before** and **after**
  the clean-out, run in main (a utility process at below-normal priority with
  one worker per core). It stops at 3 minutes, at 95 °C, on Stop now, when the
  charger is pulled, when the tab is left, when the page stops sending its
  heartbeat (15 s) and when the app closes. The worker also stops itself after
  200 s. The idle and peak CPU readings (and drive and GPU when they can be
  read) are kept with the job and the job record. With no CPU sensor, the
  peak can be typed in from HWiNFO (20-120 °C) and is marked "Typed in". The
  "Temperatures under load" step and the "Thermals" step are now ticked by
  these readings.
- Show customer (screens 27-28): one switch for every customer view
  (`body[data-present="customer"]`, `present.js`), used by PC Builder's
  Customer view and by new **Show customer** buttons on the Overview and the
  Customer report. It hides the sidebar, ticket box, job bar, banners, toasts
  and every technician control. **Back to tech view** or Esc leaves it.
- Customer report: a **Temperatures** section after Health ("Before cleaning
  it reached 94 °C. After cleaning it reached 79 °C, so it now runs 15 °C
  cooler…"), shown only with a before and after load reading, with a note
  about how they were read. The technician copy has a Temperatures row; the
  Syncro copy gets one line.

**Choices made where the drawing was silent (change if wanted)**
- Issue type and status default to Hardware and New when Syncro has them,
  otherwise the first in each list.
- Esc closes the create panel from any of its three views (search, details,
  result); a running create can't be closed until Syncro answers or times out.
- Phase rule: a run counts as "before" until a before load reading exists;
  after that every run is "after", and a repeat run replaces the earlier
  "after" reading.
- After "Not now" on "Bring it across", the intake ticks stay on screen,
  unsaved, until the app closes, and the checklist keeps a "Bring them across"
  button, so it can still be done later in the session.
- No summary post is added (Q1 from Stage 2 stands: the report is what goes to
  the ticket).
- The load test runs without a CPU sensor, but then the 95 °C stop can't work;
  only the 3-minute limit and the other stops apply. The screen asks for the
  HWiNFO figure, but does not say the heat stop is off (a risk to check on the
  bench).
- The card's sub line shows the job name only, not the PC name or charger
  state.
- Only runs that reach 3 minutes or 95 °C record a figure; a run stopped any
  other way records nothing.
- Leaving the Thermals tab stops the load at once (no grace period).
- The peak CPU reading during the run is recorded, not the last one.
- "Try again" is shown only after "Look for it now" has looked.
- The customer copy uses the CPU under load only; the technician row also
  lists idle and the hottest drive when they were read.

**Bench checks on Windows (not possible in the Linux container)**
1. Syncro: the field name of the issue-type list in `/tickets/settings`
   (`problem_types` is assumed), that POST `/tickets` takes the first note as
   `comments_attributes` with `do_not_email`, and that POST `/customers`
   accepts the fields sent. Use a test customer only.
2. The "didn't answer" path: pull the network during a create and check that
   Look for it now finds the ticket and nothing is made twice.
3. `thermal.ps1`: the drive temperature read (`Get-StorageReliabilityCounter`
   needs admin; the packaged build runs as admin) and the charger read
   (`Win32_Battery` BatteryStatus) on a laptop and a desktop.
4. Load test on a laptop (charger in, then pulled mid-run: it must stop) and on
   a desktop. Check the CPU reaches full load, the app stays usable (utility
   process priority on Windows) and Task Manager shows nothing left running
   after Stop now, after leaving the tab and after closing the app.
5. DISM/SFC: the result parsing depends on English Windows output. Run both on
   a test PC and check the report's "What we did" line and the technician row.

### Privacy and security review (whole branch)

Tried to break: the NAS delete (path tricks, links, UNC, `..`, a folder that
changed after the list, the stick), Restore files (newer files, links,
OneDrive and Outlook, the stick), customer and NAS folder names (logs, sync,
uploads, Syncro notes, HTML), Create ticket (duplicates, writes without a
button press, the token, logs), Show customer (prices, part codes, saved
builds, technician notes), the load test (limits, leaving the app, the
renderer), and CSP, `innerHTML`, inline handlers and preload channels.
Regression tests: `rv-groupc.test.js` (scratchpad), each one fails without
its fix.

**Fixed**
- Restore files wrote through links already on this PC. Robocopy's `/XJ` only
  covers the backup's side; a junction or symbolic link inside a folder being
  restored to (say `Documents\Tools` pointing at `C:\Windows`) was written
  through, as administrator. Every link inside a folder restored to is now
  found first, without following it, and the backup's folder or file at that
  place is left out (`/XD`, `/XF` with full source paths), in the check and in
  the copy. The progress says "N places are links on this PC, so nothing was
  copied into them" and that folder is not counted as all there. The older
  copies put to one side are not written through a link either. A folder with
  more than 100 such links is not copied at all.
- NAS delete: a backup folder that is itself a link when the delete starts
  (swapped in after the checks) is refused, so what it points at is never
  emptied. The result says "reached through a link".
- Create ticket: closing the panel after "Syncro didn't answer" and filling it
  in again made a new request id, so the same ticket could be made twice. A
  new request for the same customer and subject while an earlier one is still
  going, or never got an answer, now joins the earlier one: it is told to look
  first, and Look for it now from the new panel looks for the earlier request.
  (Once a ticket was made and shown, a new panel is a new ticket.)
- The "Edit target" error in `stored.ps1` and `restore-files.ps1` used curly
  quotes in a file with no BOM, which Windows PowerShell 5.1 shows garbled.

**Checked and found sound**
- The page names backups only by ids from main's last list; main builds
  every NAS path from the list; `stored.ps1` checks each folder again (plain
  names, no link on the way down, inside the backups folder, manifest SHA
  unchanged, still due) and never follows a link inside it. Logs: counts and
  GB only. Syncro notes from delete and restore: counts only, private.
- Restore: `/XO` keeps newer files; OneDrive and browser data go to separate
  "Restored ..." folders on the Desktop, the Outlook store as `.pst` only;
  every destination is under `C:\Users\<listed account>`.
- Create ticket: only on the button and the confirm; phone, email and address
  never reach the page; the token stays in main; logs hold ids and counts.
- Show customer: the report shows only the customer copy (the technician copy
  is not in the page); Overview shows plain-words tiles only; the ticket box,
  job bar, quote and part-swap dialogs, toasts and banners are hidden.
- Load test: main owns every limit (180 s, 95 °C, battery, heartbeat, window
  close, crash, quit); the worker stops itself after 200 s.
- No `innerHTML` with outside data, no inline handlers, CSP unchanged,
  301 preload channels each with exactly one handler.

**For the owner (not changed)**
- "Open the … folder on the NAS" (Restore files, when a count is short)
  opens a path built from the backup's own manifest with `shell.openPath`.
  If someone with write access to the NAS made that place a file, Windows
  would open (run) it. Anyone who can write to the NAS is already trusted
  (Restore files copies what is there onto customer PCs), so this was left.
  Say if it should only ever show the folder in Explorer instead.
- What the customer reported goes on the new ticket as a public "Initial
  Issue" comment (not emailed), as Syncro does by default. Say if it should be
  private.
- Samba (Synology and similar) can show a NAS-side symbolic link as a plain
  folder, so neither the list nor the delete can tell it is a link. Only
  someone working on the NAS itself can make one; TM Toolset's own backups
  never contain links.

**Bench checks on Windows (add to the list above)**
6. Restore files with a junction inside the destination: `mklink /J
   C:\Users\<test>\Documents\Tools C:\Temp\target`, and a `Tools` folder with
   a file in the backup's Documents. The file must not appear in
   `C:\Temp\target`, the progress must say a place is a link, and the result
   must not say "All there". Check robocopy accepts the full source paths
   after `/XD` and `/XF`.
7. The legacy junctions in Documents (`My Music`, `My Pictures`, `My Videos`)
   must not stop a normal Documents restore (the backup has nothing there).

### Correctness review (whole branch)

Tried to break: the NAS list and delete (NAS not reached, slow, read-only,
register and NAS disagreeing, part-done backups with several runs, delete-by
dates at the edges of the day), Restore files (counts; newer, same and older
files; Outlook and OneDrive; disk full and locked files), the new jobs' step
lists (jobs-data.js against jobs-store.js and job-record-store.js), the report
for the new jobs and part swaps, carrying a job on after a reinstall, the
custom build check, Create ticket (no token, Syncro errors, no answer,
customer already there), the load test with no sensor, and Show customer.
Regression tests: `rv-groupc.test.js` (scratchpad), each one fails without
its fix.

**Fixed**
- Custom build check said "Different" for the right part when the supplier's
  title carried a clock speed ("Core i3 12100 ... 3.3GHz up to 4.3GHz"), a
  graphics card's memory ("RX 7800 XT ... 16G"), core and thread counts
  ("20C/28T") or an M.2 length ("2280"), and told the technician to fit the
  right part. These are no longer read as model numbers; 5600G against 5600
  and 4060 against 4060 Ti are still different.
- Customer report for a Repair with "Part being swapped: Yes": the job has no
  Do the repair, new drive or new battery step, so the report only said "We
  have checked your computer" and nothing about the part. A recorded part now
  gives "We have finished the repair and checked your computer." and a What
  we did line from the kind only ("Fitted new memory.", "Fitted a new power
  supply.", a storage part as a replaced drive). The part's name never
  reaches the customer copy.
- The first Issue scan after the virus job's malware scan, browser clean-up or
  Windows repair, after the reinstall itself, or after a part was fitted, is
  now marked as run after work had started (so the customer copy does not
  show it as "when it came in").
- Thermals: a second job on the same PC in the same session showed the first
  job's before and after temperatures on its report and the Overview. The
  readings now start empty when a different job starts. Readings taken with no
  job running go with the next job; a finished job keeps them for hand-over.
- Create ticket: an unexpected error part-way left the request "still being
  created" until the app was restarted, so Look for it now could not look. It
  now ends as not answered (while adding a new customer, as the existing "search
  for the customer again" dead end).
- Stored backups: a NAS list cut short (over 1,000 backups) offered "Remove
  from the register" for entries it simply had not read. Not offered then.

**Checked and found sound**
- NAS not reached: the list falls back to this stick's register and says so;
  the start-up line counts the register only and reads again next start.
  Read-only or locked files: the delete stops with "not deleted" and the
  register is not marked. A part-done backup carried on later has its
  delete-by date moved on in its manifest at the start of the run, so it is
  never due while it is being written.
- Delete-by dates are compared as local calendar days in main and in
  `stored.ps1` the same way ("due" only the day after the date); shown as
  "4 Jan 2026" style.
- Restore counts: files left as "new" after the copy (locked, disk full) and
  places skipped because of a link are taken off the "on this PC" figure, so
  the folder is not "All there"; robocopy's answer not being readable leaves
  the count unknown, never matched.
- Jobs: every step id in every job plan (all answers, all added groups) is in
  jobs-store.js's list; job ids agree in all three places; the longest plan
  has 39 steps (limit 80). Carry on after a reinstall needs both the serial and
  the ticket fingerprint to match and moves the job record of that same run.

**For the owner (not changed)**
- A new customer whose add got no answer cannot be added again from that
  panel, but a new panel with the same details can add them (the panel tells
  the technician to search first). Say if a second add should be blocked for
  the rest of the session instead.
- The thermal "after" readings replace the earlier "after" when the load is run
  again; there is no way to redo the "before" once it is saved, except by
  starting a new job.

**Bench checks on Windows (add to the list above)**
8. Custom build check against a real build with a supplier title that has a
   GHz figure: every part that is right must show Matches.

### Design fidelity and accessibility review (whole branch)

Compared screens 1-25 of the approved drawings with the real screens (stubbed
bridge, placeholder names) in the dark and light themes, at 1280 px and at the
app's smallest width (820 px), and used each new screen with the keyboard
only. Regression tests: the "design fidelity" section of `rv-groupc.test.js`
(scratchpad); 20 of its checks fail without the fixes.

**Fixed to match the drawings**
- Stored backups (screen 2): the ticket number is bold and "in N days" on a
  backup that is not due yet is green, as drawn. At 820 px the PC name and
  the dates broke one letter per line; they now stay on one line.
- Delete confirm (screen 3): the Delete button was the orange primary button;
  it is now the red one drawn.
- Restore files (screens 5 and 7): "Runs of the backup you picked" is open, as
  drawn. Newer files were shown as "alexr\Documents → alexr\Documents\
  Budget 2027.xlsx"; they are now shown as where they are on this PC, as drawn.
- Scan compare (screen 11): one problem left said "They are listed below"; it
  now says "It is listed below".
- Carry on after a reinstall (screen 16): the offer said "3 of 17 steps done"
  and the job it opened said "3 of 19 done". Both now count every step.
- Part swap (screen 13): the re-test line said only "100% health"; it now
  names the test ("Drive health: 100% health").

**Fixed for the keyboard**
- After deleting backups, after Create ticket (made, or no answer) and after
  "Record this part", the focus fell back to the top of the page. It now goes
  to the result heading (or back to the step's button). Esc on a finished
  Create ticket panel returns the focus to the ticket box.

**Fixed in the light theme (text now 4.5:1 or better)**
- "Delete N backups…" and the confirm's Delete button (dark text on red,
  2.9:1), the NEW tags and pills (2.6-2.9:1), the green "ok" badge (4.1:1) and
  the small grey text in the new panels (3.2-4.0:1).

**Checked and as drawn**
- Focus order and labels in every new panel; Cancel has the focus when a
  confirm opens and Esc returns to the button that opened it; the results
  have role="status"/aria-live; Next and Copy in Restore files move the focus
  to the new step's heading; the Won't start and Carry on buttons keep focus.
- Wording is plain UK English throughout.

**Choices (the drawing doesn't settle these; safer or simpler kept)**
- At 820 px the Stored backups table is wider than the window; it scrolls
  sideways inside its own box (Marks and Delete are off to the right; Tab
  brings them into view). The page itself never scrolls sideways.
- The ticket nudge uses the app's existing amber warning colour (a shade less
  orange than the drawing) and the selects use the app's own style.

**Not Group C, seen during the review (for the owner)**
- Light theme, app-wide: the dim grey text (`--text-dim`) is about 4.0:1 on
  many older screens (the menu, job cards, sub-tabs). The new panels override
  it; the rest of the app does not.
- The customer report's orange section headings are 3.2:1 on white in both
  themes (0.86 work). Say if they should be darker.

### Merged onto 0.88.0 (boot repair and OneDrive), for 0.89.0

- The confirm box (`tmConfirm`) keeps both sides' options: OneDrive's greyed
  tick box with a reason under it (`disabled`, `hint`) and Group C's `detail`,
  `items`, `note`, `deleteStyle` and `okLabelFor`. A tick box can have both a
  detail and a hint.
- Restore files writes to this PC's drive, so **Copy** refuses with "A boot
  repair is running. Wait for it to finish, then try again." while a boot
  repair runs, as the backup and partition jobs already do. The restore
  check (list only), the stored backups list, Count and Delete on the NAS
  carry on: they never write to a drive in this PC.
- A boot repair refuses to start while a restore runs. The restore counts
  from the moment Copy or the check is accepted, not only once its
  PowerShell has started (it reads the NAS login first); quitting and
  updating wait for it too (integration review).
- The 3-minute load test and a boot repair now wait for each other: a
  thermal trip part way through a repair would leave the boot files half
  written. The boot repair "another job" message names a restore and a load
  test.
- The job's "Post the summary to the ticket" step now says Send to Syncro
  posts your copy as a private note **and the customer's summary as a public
  comment** (it said only the private note). There is still only one way to
  post: the report's Send to Syncro.
- Not changed, for the owner to decide: the load test is not stopped by a
  backup, a restore or a partition change running at the same time (only a
  boot repair). The app stops the load at 95 °C, but a PC that overheats
  badly could still switch itself off part way through a partition resize.

**Bench checks on Windows (add to the list above)**
- Start a boot repair, then press Copy in Restore files and Start the load
  test: both say a boot repair is running, and nothing is copied or started.
- Start the load test, then try a boot repair: it says another job is
  running. Stop the load test and the repair starts.

### Release 0.89.0

0.89.0 is Group C (this section) built on 0.88.2: stored backups on the NAS
and Restore files, the Virus clean-up and Windows reinstall jobs, the part
swap, custom build check and 3-minute load test, Hand it over, Quote from
the ticket box and Create ticket for a walk-in. It carries everything in
0.88.1 and 0.88.2 (sections 30f to 30j) unchanged.

- Boot repair 0.88.2 was merged into the Group C branch. Only this file
  conflicted; the code merged cleanly and keeps both sides: Group C's guards
  (see "Merged onto 0.88.0" above) and 0.88.2's letter check, health
  warning, wait for the Drive Health reading and recovery next step.
- While Boot repair's Start waits for the Drive Health reading (up to 65
  seconds), a load test or a restore can still be started. The repair then
  refuses with the "another job" message and nothing is changed.
- Found in the review of this merge: in that same wait, Show customer (on
  the Overview or the report) or PC Builder's Customer view could be put on
  screen, and the "Repair boot files?" question (or the format question)
  then opened in front of the customer. Now, if a customer view is on screen
  when the wait ends, the repair is not started and nothing is sent to main.
  Boot repair says "The repair did not start" and why, and keeps the plan,
  so Repair can be pressed again. Leaving for another tab in tech view is
  unchanged: the repair still starts. Regression test:
  `adv0890-present.test.js`; the guards in the real app:
  `adv0890-app.test.js`.
- The version is bumped to 0.89.0. No zip is built yet and
  `update/latest.json` still says 0.88.2, so the fleet is not offered it.
  **Releasing still needs the owner's own go-ahead.**

Built and tested in a Linux container only. Bench: the 30b, 30f, 30g and
30i steps, then the Group C bench checks above, before using it on a
customer's PC. One more: press Repair boot files as soon as the plan shows,
go straight to the Overview and press Show customer. No question should
appear; after Esc, Boot repair says the repair did not start.

## 32. Report PDF attached to the Syncro ticket through OneDrive (0.88.0)

Built from the approved sample (sign-in remembered on the stick). Released in
0.88.0 (see 32f). Built and tested in a Linux container only, against stub servers
standing in for Microsoft and Syncro: **nothing has touched the shop's
Microsoft 365 tenant or Syncro account.** The feature stays switched off
(the tick is greyed out) until the two IDs are saved and someone signs in.

### 32a. What was built

- **Settings → Connections → Microsoft 365 (report PDFs).** Client ID and
  tenant ID boxes (checked as GUIDs in main, kept in `tools.json` under
  `msGraph`, never sent back to the page), **Save and sign in**, **Setup
  steps** (the Entra steps below, in an in-app dialog), and once signed in
  **Sign out** and **Test** (renews the sign-in and reads the app folder;
  changes nothing). No email address is shown anywhere.
- **Sign-in** (`src/main/ms-auth.js`, Node built-ins only, no npm library):
  auth code flow with PKCE (S256) in the system browser. A one-off listener
  on 127.0.0.1 (and ::1 on the same port when free) on a random port takes
  exactly one request, checks the state and the Host header, answers with a
  static page with no scripts and gives up after 5 minutes. No client
  secret, no device code, no password flow, no app window. Scope:
  `offline_access Files.ReadWrite.AppFolder`.
- **Remembered on the stick:** the refresh token sits in `tools.json` under
  `msGraph.refresh`, base64 like the Syncro token. It is replaced on every
  renewal, wiped on Sign out, when either ID changes, and when Microsoft says
  it is no longer good (invalid_grant / interaction_required). The access
  token stays in memory. **Make boot stick** copies the IDs but not the
  sign-in, so the other stick signs in for itself.
- **Send to Syncro** has a new tick: "Add the PDF to the ticket’s
  attachments (staff only until you make it public in Syncro)". Ticked by
  default when signed in, greyed out with "Sign in to Microsoft 365 in
  Settings" when not. It works with "Post a private note only". If the PDF
  has not been saved it is saved first (cancelling the save posts nothing).
  The notes go on exactly as in 0.86.0; the PDF is added after them and a
  failure never repeats or undoes a note.
- **Per report** (`src/main/report-attach.js`): main uses the last PDF it
  saved, and only for the ticket it was saved for (the page sends only the
  ticket number). Under 20 MB → ticket number to id (the usual lookup) →
  `PUT /me/drive/special/approot:/<uuid>.pdf:/content` (conflictBehavior
  fail) → the item's `@microsoft.graph.downloadUrl` → `POST
  /tickets/{id}/attach_file_url` with `TM-Report-<ticket>-<yyyymmdd-hhmm>.pdf`
  → read the ticket every 15 seconds for up to 5 minutes (same name, or one
  more attachment) → `permanentDelete` (plain DELETE if that is refused) in a
  finally. Never retried by itself, except that a Syncro rate-limit refusal
  (HTTP 429) is waited out for a minute and asked once more; **Try again**
  first reads the ticket for the name sent last time, so there are never two
  copies.
- **Start-up clean-up:** 30 seconds after start, when a sign-in is saved,
  leftover `<uuid>.pdf` files older than 15 minutes in the app folder are
  deleted. Only the count is logged.
- **Status box** under Send to Syncro: adding, done, not collected (Try
  again, Show the PDF), sign in (Sign in, Show the PDF; it carries on by
  itself after signing in), and the other failures (no internet, Syncro
  refused, ticket not found, over 20 MB, app folder refused, OneDrive full,
  consent missing, blocked by the organisation) in plain words.
- **Never logged, shown or sent elsewhere:** tokens, the code, the PKCE
  verifier, the state, the download link, the tenant ID, the account's
  address and Microsoft's error descriptions. The log has step names, HTTP
  status and AADSTS numbers only.
- New channels: `ms:status`, `ms:saveIds`, `ms:signIn`, `ms:signOut`,
  `ms:test`, `report:attachToTicket`.

### 32b. Owner's one-off setup in Entra (also behind Setup steps)

1. Go to entra.microsoft.com and sign in as a Global Administrator (or an
   Application Administrator, with a Privileged Role Administrator for the
   consent step).
2. Entra ID → App registrations → New registration.
3. Name: **TM Toolset Reports** (this becomes the OneDrive folder
   `Apps/TM Toolset Reports`; don't rename it later).
4. Supported account types: this organisational directory only (single
   tenant).
5. Redirect URI: **Public client/native (mobile & desktop)**,
   `http://localhost`. Register.
6. Copy the Application (client) ID and Directory (tenant) ID into the new
   card.
7. Authentication: check `http://localhost` is under Mobile and desktop
   applications. Leave **Allow public client flows** on No; set it to Yes
   only if the first sign-in fails with AADSTS7000218 (the app says so).
8. Certificates & secrets: no client secrets.
9. API permissions → Microsoft Graph → Delegated → **Files.ReadWrite.AppFolder**
   only (User.Read can be removed).
10. **Grant admin consent** for the organisation.
11. Sign in with a separate licensed account such as reports@ with OneDrive
    and nothing else; open OneDrive in a browser once with it first.
12. Nothing to change in Conditional Access; if the tenant has a Token
    protection or Require compliant device policy, say so before testing.
13. Check the Syncro API token has Tickets – Edit and Tickets – View Details.
14. In TM Toolset: paste the IDs, Save and sign in, then Test.

If a stick is lost: **Revoke sessions** on that account in Microsoft 365.

### 32c. Go/no-go bench test (dummy ticket, dummy PDF, no customer data)

**T6 decides whether this can be used at all.** If the attachment does not
still open in Syncro after the OneDrive copy is deleted, the feature must be
switched off (leave the IDs empty, or remove the card) before real use.

| # | Test | Pass when |
|---|---|---|
| T1 | Sign in with "Allow public client flows" = No | Signs in; if AADSTS7000218, set Yes and note it |
| T2 | Test button with only Files.ReadWrite.AppFolder consented | "the app’s OneDrive folder can be reached" |
| T3 | Send a dummy report with the tick on | Upload, download link and permanent delete all work under AppFolder only (log: uploaded, syncro accepted, confirmed, temp file deleted, no "recycle bin") |
| T4 | Time from Send to "Sent to ticket" | Note how long Syncro takes to collect the file |
| T5 | Look at the ticket's attachment in the Syncro API (GET /tickets/{id}) | Note the real field names (the app matches any field equal to the file name, or one more attachment) |
| **T6** | **After T3, wait 10 minutes, then open and download the attachment in Syncro (web app and API)** | **It still opens. If not, switch the feature off.** |
| T7 | View the ticket in the customer portal as a test portal user | The PDF is not visible until "Make Public on Customer Portal" is ticked |
| T8 | (Developer) send a download link older than 1 hour | Syncro adds nothing; the app shows "not collected" after 5 minutes |
| T9 | (Developer) open the download link straight after the delete | Note whether it stops working at once |
| T10 | Sign in from Edge and from Chrome on Windows 11 | The browser reaches the app (localhost to 127.0.0.1 or ::1) |
| T11 | Purview → Data lifecycle management | Note any retention policy that would keep copies of OneDrive files |
| T12 | Send a report PDF close to 20 MB | Syncro takes it (the app refuses 20 MB and over) |

Also check on Windows: Sign out removes `msGraph.refresh` from `tools.json`;
the activity log has no tokens, links or addresses; leaving the app closed
mid-send leaves a file that the next start deletes after 15 minutes.

**Owner decisions taken:** built-in protocol code (no MSAL), sign-in
remembered on the stick (base64), AppFolder permission only, a separate
reports@ account recommended. **Not built:** the Files.ReadWrite fallback
folder (the app says "Ask the developer" if the app folder is refused).

### 32d. Security and privacy review (fixed on the branch)

An adversarial review of the sign-in, token storage, download link, OneDrive
clean-up and IPC found no leak of tokens, the download link, the tenant ID or
customer data to the page, the log, Syncro notes or a stick copy. It fixed:

- **Sign out (or a change of IDs) while a sign-in was still open in the
  browser** left the listener running, so finishing that old sign-in later
  stored it anyway (beside new IDs, if they had changed). Sign out and a
  change of IDs now stop the listener at once, and a sign-in that finishes
  after either is dropped.
- **Syncro answering 5xx after taking the file** (a gateway timing out)
  made Try again send a second copy under a new name. Only a 4xx now counts
  as a certain refusal; after a 5xx, Try again first looks for the name it
  sent.
- **The PDF is checked before it leaves the PC:** main records the SHA-256
  of the bytes it writes when it saves the PDF, and the attach refuses
  ("changed since TM Toolset saved it") if the file no longer matches, before
  any lookup or upload.
- **Upload answer lost, or a 2xx/5xx without the item's ids:** the copy
  could sit in OneDrive until the next start-up. The random name is now
  looked up and the copy deleted straight away.
- **Make boot stick** always showed the keys as "not the same" once a
  sign-in existed (the copy leaves it out). The comparison now ignores the
  sign-in only.
- The `::1` listener got an error handler, so a late socket error can't
  stop the app.

Left as designed: the listener also answers on `::1` (loopback) when the
port is free; any first request that is not the right one ends the sign-in
(another program on the PC can cancel it but never complete it); the
start-up clean-up reads the first 200 items of the app folder only.

### 32e. Correctness and UX review (fixed on the branch)

Checked against the design and the approved sample: every Graph and Syncro
call and status, token renewal timing, the poll, the private-note-only path,
report rebuilt or ticket changed mid-send, PDF not yet saved, app closed
mid-send, offline, Syncro 401/403/404/422/429, Graph 401/403/404/507, the
AADSTS messages, the Settings card, the Setup steps and accessibility. Notes
still post exactly as in 0.86.0. Fixed:

- **A second report sent while the first PDF was still being added** posted
  both notes but left the status box blank (no "sent", no Try again). It now
  says the notes went on and offers Try again for the PDF.
- **Syncro rate limit (HTTP 429)** on the request to collect the PDF, or on
  the ticket read before the upload, failed at once. As the design says, it
  now waits a minute once and asks once more (a 429 takes nothing, so this
  can't make a second copy), then says "Syncro is busy".
- **Syncro 422** (a fault in the request itself) offered Try again, which
  can't help. It now says to add the PDF by hand and tell the developer.
- **PC went offline after Syncro took the request:** the app said "Syncro
  didn't pick up the report within 5 minutes", which may be untrue. It now
  says the PC went offline before it could check, and Try again checks the
  ticket first.
- **The Settings card kept saying "Signed in"** after Microsoft refused the
  saved sign-in during a send (it is wiped in main). The card now refreshes
  after every send.
- **Keyboard focus** was lost when Try again, Sign in, Save and sign in or
  Sign out was pressed (the button is replaced or hidden). It now moves to
  the status box or the button that takes its place.
- **The greyed-out tick** was read with its reason twice by screen readers
  (name and description). The reason is now the description only.
- **Report rebuilt while the Send question was open** with the PDF not yet
  saved: the new build's PDF was saved and the app then said it wasn't. It
  now stops before saving anything.
- **Setup steps** now match the design: the consent step needs a Privileged
  Role Administrator if you're not a Global Administrator, the
  public-client error can mention a client assertion, and a note on
  Conditional Access.

Left as designed: if Sign out is pressed while a send is still running, its
OneDrive copy can't be deleted (no sign-in) and stays in the app folder until
the next start with a sign-in; the clean-up runs at start-up only.

### 32f. Release 0.88.0

0.88.0 ships the OneDrive PDF attach (sections 32 to 32e) on top of 0.87.0.
Both reviews passed: security and privacy (six fixes), then correctness and
UX (nine fixes). Built and tested in a Linux container only, against stub
servers.

The tick stays greyed out until the owner does the Entra setup (32b), saves
the two IDs in Settings and signs in, so nothing changes for anyone until
then. **Before using it on a real ticket, run T1 to T12 in 32c on a dummy
ticket. T6 decides it: if the attachment stops opening in Syncro once the
OneDrive copy is deleted, untick it and tell the developer, and it gets
switched off.**


## 33. Check this Windows (0.90.0)

Built from the approved sample (`win-check-sample.html`, frames 1 to 4 and 7)
and the plan, on branch `feat/win-check` from 0.89.0. **Not released and not
in a zip.** The version is still 0.89.0: bump MINOR (0.90.0) when it ships.
Built and tested in a Linux container only (PowerShell 7 against stubs,
Chromium with a stubbed `window.bootRepair`). **Nothing here has run on
Windows**: every Windows assumption is a step in 33c.

Stage 2 (the Start-up drivers card on the Drivers tab) is in 33e to 33h.

Owner's decisions applied: Stage 1 only (no "Repair Windows files": no
`repairfiles` mode, channel, button or dialog; file repair stays a "Try next"
line); the check runs only when its button is pressed; "Start boot repair
anyway" is kept; bench only.

### 33a. What was built

- **Engine** (`bootrepair.ps1`): `-Mode check` takes the same identity
  arguments as a repair and runs only on the bench (rescue is refused with
  `check-bench-only`). It takes the stick's engine lock (no wait) and the
  bench-wide mutex `Global\TMToolset-WinCheck`, re-checks the disk is the
  planned one (`changed`, `ambiguous-disk`, `protected-disk`,
  `bitlocker-locked` refuse before anything is read), makes a workspace
  `%SystemRoot%\Temp\tm-wincheck-<32 hex>` (admins and SYSTEM only; refuses
  with `check-no-temp` / `check-no-space` under 1 GB free), copies the BCD,
  SYSTEM, SOFTWARE and both event logs into it, loads the hive copies as
  `HKLM\TMWC_SYS` / `HKLM\TMWC_SW`, reads the nine rows, then unloads both
  (three tries each) and removes the workspace in a `finally`. Every read of
  the customer's disk is time-limited; a hung read stops every later read and
  the answer still comes back (`left: true` when the workspace could not be
  removed). Soft limit 3 minutes. `-Mode checktidy` unloads the two mounts
  and removes leftover workspaces (only folders matching the pattern, never
  through a link). Only `reg.exe` (load, query, unload) and `bcdedit /store
  <copy>` run; no DISM, SFC, chkdsk, mountvol, diskpart, bcdboot, fsutil or
  vssadmin.
- **The nine rows** (codes only; the sentences are made in `rules.js`): Boot
  files, Last good start, Windows updates, Windows files (CBS.log tail, last
  32 MB), Driver packages (setupapi.dev.log, last 4 MB, last 7 days before
  the last shutdown), Start-up drivers, Blocked-driver log (Code Integrity),
  Version match, Restore points (`Win32_ShadowCopy`). The verdict comes from
  the boot files row only: a problem gives "A boot repair should help", all
  read and fine gives "A boot repair is unlikely to help", anything else
  "Could not tell if a boot repair will help".
- **Main** (`bootrepair-ipc.js`): `bootRepair:check` (the eighth bootRepair
  channel; 315 in preload). Refuses while busy, while another disk job runs,
  without the system's own powershell.exe, for an unknown plan, in rescue
  mode, and with the data folder on X:. The plan is peeked, not used up; a
  finished check hands the page a fresh plan id (the old one is dead), so
  "Start boot repair anyway" runs with it. A refusal that proves a different
  disk kills the plan; a timeout keeps it. Stop writes the cancel file; if the
  engine has not ended 10 seconds later, main ends it and runs `checktidy`.
  `checktidy` also runs after a timeout or failure, when the engine says
  `left`, and once per session after the first bench scan (never while a job
  runs). ps-runner's error text is never used (it can quote driver names).
  Other screens refuse with "A Windows check is running on the Boot repair
  screen…" while it runs.
- **Page** (`bootrepair-ui.js`, `index.html`, `styles.css`): the offer at the
  top of the bench plan card (NEW until first used), the seven-line progress
  card with Stop, the verdict box, "What the check found" with pills and the
  legend, "Try next, in this order", and the buttons per verdict. Add to
  ticket note sends main's sentences (escaped) through `tmSyncroPost`, only
  on the button.
- **Privacy:** driver and INF names are shown on the page only (plain names,
  at most 5 per row, checked against a pattern as sent); never in the ticket
  note or the log. The log has codes and counts only (verdict, row states,
  gate, ms).

### 33b. Choices made where the sample or plan left one

- The progress title says "Checking Windows 11 on E:" (no version name such
  as 26H2): the scan does not know it yet; the result's sub line does.
- "Try next" leaves out "If it starts, run the Start-up drivers check from the
  stick" until Stage 2 is built (`HAS_STARTUP_CHECK` in `rules.js`), and adds
  "At the laptop, check the firmware (BIOS) settings" when the boot files look
  fine.
- No greyed "Repair Windows files" button (Stage 3 not built).
- The Windows files row adds "Recorded on 9 Dec." (and the ticket note
  "(recorded 9 Dec)"), so an old log is not read as today's.
- With no "Try next" (boot files damaged, nothing else), the page shows all
  nine rows (the sample draws three) in the narrow layout, with the buttons
  under them.
- Dates are turned into words in main (bench PC's local time).
- "Could not tell" uses the plain box (neither green nor amber).

### 33c. Windows bench test (Stage 1; bench PC, customer disk in a USB caddy)

Hash the caddy disk's EFI files, both hives and both event logs before and
after every check (they must not change). Use the shop's own scrap disks.

1. `\\?\Volume{GUID}\` paths: `[IO.File]::Exists`, `[IO.File]::Copy` and
   `FileStream` reach the EFI partition's files with no drive letter, in
   Windows PowerShell 5.1.
2. `bcdedit /store <copy> /enum all /v` on a copy of the BCD: the loader's
   `device` and `osdevice` print `partition=E:`; the default test is right on
   a good disk and on one whose BCD was deleted. Hash the copy before and
   after (does bcdedit write to a store it opens?). **Also on a German or
   French Windows bench:** the identifier element is printed as
   `Bezeichner` / `identificateur`; the check must still say "Present and
   pointing at this Windows". (The repair's own check after a repair,
   `Test-BcdStore`, still looks for `identifier` only: note whether a repair
   on such a bench reports "not verified".)
3. `reg load` of the copied SYSTEM and SOFTWARE (with `.LOG1`, `.LOG2`):
   works, including from a Windows newer than the bench PC; `reg unload`
   always succeeds; elevated `reg.exe` needs no extra privilege step.
4. The offline SYSTEM hive has no `CurrentControlSet`; `Select\Default` names
   the control set. `reg query` data lines are the same on a non-English
   bench; `/s /v <name>` output and exit code when nothing matches;
   `REG_MULTI_SZ` shows `\0`; what non-ASCII key names look like.
5. Does `HKLM\TMWC_SYS\DriverDatabase` exist, and whose data does it show? Is
   `System32\config\DRIVERS` on every supported build?
6. `EventLogReader` on a `System.evtx` from a PC powered off hard, and from a
   newer Windows: does it open, or report it as corrupt?
7. Sizes and times on real disks, USB 3 and USB 2: each step and the whole
   check. Are the time limits right (3 minutes soft, 4 in main)?
8. One disk each for a clean shutdown, a Fast Start-up shutdown, a hard
   power-off, sleep then a flat battery, and hibernate: which of
   Kernel-General 12 / 13, EventLog 6005 / 6006 / 6008 / 6009, Kernel-Power
   41 / 42 appear, and does "Last good start" say the right thing?
9. A disk with a failed update: WindowsUpdateClient 20 and 19 are there, the
   EventData holds a GUID, and the count is right.
10. A disk shut down part-way through an update (`pending.xml`,
    `RebootPending`, `PackagesPending`), and three healthy disks (none set).
11. CBS.log: English on a non-English Windows; the summary block; the exact
    `[SR]` lines; encoding; rotation size; time to scan 32 MB.
12. setupapi.dev.log: the section titles from `pnputil /delete-driver`, Disk
    Clean-up's "Device driver packages" and Windows Update; the `cmd:` line;
    both "Section start" forms; that `ActiveTimeBias` lines its times up with
    the event log's.
13. Services: `Owners` on third-party start-up drivers; a driver with no
    `ImagePath`; `\??\` paths; how many start-up drivers a normal install
    has; `UpperFilters` / `LowerFilters` on the class keys.
14. The offline Code Integrity log: which EventData value holds the path for
    each ID.
15. SOFTWARE `CurrentBuildNumber`, `UBR`, `DisplayVersion`, `EditionID`;
    SYSTEM `Control\Nls\Language\InstallLanguage`.
16. Disks on Windows 10 22H2 and Windows 11 23H2, 24H2, 25H2 and 26H2: write
    down ntoskrnl's file build and revision beside the registry build and UBR
    (the version gate compares like with like).
17. Restore points: `Win32_ShadowCopy` lists copies on the caddy disk;
    `VolumeName` matches; "None" only for a disk that truly has none; the
    copies are still there afterwards.
18. Read-only proof: the hashes above; last-access times; the workspace is
    gone; no `HKLM\TMWC_*` key remains. Kill the app part-way through a
    check, start it again and press "Look for Windows": the leftovers are
    tidied.
19. Pull the caddy out part-way through a check; swap disks between the check
    and "Start boot repair anyway" (the repair must refuse with "changed"); a
    BitLocker-locked disk; a non-English Windows; a failing drive.
20. Does the bench PC's antivirus react to the hive copies or to `reg load`?
47. `EventLogReader` opens a `System.evtx` copy that only administrators and
    SYSTEM may read. If refused, note the error and try again after granting
    read on that one file to `NT AUTHORITY\LOCAL SERVICE`. How long does a
    20 MB log take?
48. An arm64 Windows disk (from an arm64 bench): the fallback file is
    `bootaa64.efi`, and the check says "Present and pointing at this
    Windows".
49. Pull the caddy during the hive copy: the answer still comes back, then
    main's tidy runs (no `tm-wincheck-*` folder, no `HKLM\TMWC_*` key). Close
    the app during a check, start it again and press "Look for Windows" only:
    the once-per-session tidy has cleared both.
50. Ten real, healthy disks of mixed age: none has its boot manager called
    damaged. Note each one's signer (2011 or 2023).
51. `ErrorControl` on real disks: how many start-up drivers with a missing
    file a normal install has, and their values (expect 0 or 1), so "Worth
    checking" is the right weight.

### 33d. Tested here (Linux container)

- `feat-wincheck-s1.test.js`: 203 engine cases under pwsh with stubs (frames
  3 and 4, every row and code, the verdict table, read-only proof from the
  tool log and a source scan, gates, stop, deadline, hung reads, leftovers,
  reg query parsing, image paths, version gate), `rules.js` (every code,
  whitelists, clamps, dates, hostile output) and main's handler with a fake
  `ipcMain` (plan ids, refusals, busy, timeout, Stop and the kill, tidy,
  channel parity).
- `feat-wincheck-s1-ui.test.js`: the page in Chromium: frames 1 to 4 and the
  ticket note against the sample's words, buttons per verdict, light and
  dark, 900 and 600 px, hostile strings, unnamed controls.
- `adv-wincheck-s1.test.js`: German and French bcdedit, German reg output,
  50,000 Services keys, 10,000 event records, the real log reader on a 2 GB
  sparse CBS.log, the real workspace remover with links, the real mutex held
  by another process, hostile names and engine output, a disk swap.
- Four engine bugs were found and fixed by these: `reg query` with more than
  one key was read as one item; a Windows recovery entry in the boot menu
  turned a missing loader into "Could not tell"; a translated boot menu
  (German `Bezeichner`, French `identificateur`) was read as having no entry,
  which would have given a wrong "should help"; and names such as `..` passed
  the file-name check. The page's accessibility audit also found the result
  box had no name while empty; it now falls back to "Check result".
- Regression suites from earlier work were run against this branch. Every
  failure left over also fails the same way on 0.89.0 (version not bumped,
  `otherJobsRunning`, letter-mismatch and FOLLOWUPS-order checks). Nothing
  was run on Windows.

### 33e. Stage 2: the Start-up drivers card (Drivers tab, laptop)

Built from frame 6 of the sample and the plan's Stage 2, on the same branch.
**Not released; nothing here has run on Windows.** Owner's decisions applied:
Stages 1 and 2 only (still no `repairfiles` anything); the check runs only
when its button is pressed; the "can be switched off" advice is withheld and
the plan's replacement used; "blocked at the last start" became the dated
"Windows blocked it on 12 Dec."; the ticket note has counts only.

- **Script** (`src/main/drivers/startup.ps1`, new): reads only. Lists the
  start-up drivers from `HKLM\SYSTEM\CurrentControlSet\Services` (kernel or
  file system driver, start 0, 1 or 2; .NET registry, 64-bit view, values not
  expanded), resolves each `ImagePath` against `%SystemRoot%` (refuses `..`,
  UNC, device paths and odd characters; empty means
  `System32\drivers\<name>.sys`), checks every file's signature with
  `Get-AuthenticodeSignature` in **one** time-limited runspace (a 0-byte or
  absent file is "missing"), reads the live Code Integrity log for the last
  14 days (IDs 3001, 3004, 3010, 3023, 3026, 3032, 3033, 3036, 3077, 3111,
  3112; only a whole-path match counts), and for the drivers that need a look
  finds the device or program they belong to (`Enum`, class filter lists,
  `Get-PnpDevice -PresentOnly`, the file's product name). Safe Mode comes
  from `Control\SafeBoot\Option` or `Win32_ComputerSystem.BootupState`
  (either one saying Safe Mode wins); enforcement from `SystemStartOptions`
  (never reported as "on"). The mass-`NotSigned` guard returns
  `catalog-unavailable`. Time limits: services 10 s, signatures 75 s, event
  log 20 s, devices 30 s (handler 240 s). A step that runs out is named in
  `limited`, what it read is kept, the rest is "not checked", and the process
  ends itself after the JSON if a read thread was left behind. Stderr carries
  step ids only (`@@STEP@@list`, `sign i n`, `events`, `devices`).
- **Main** (`src/main/drivers/startup-check.js`, new; registered from
  `main.js` next to `drivers:scan`): one channel, `drivers:startupCheck`
  (316 in preload), no arguments. A second press while one runs gets "The
  start-up drivers check is already running." Every field is rebuilt from
  fixed lists, names are checked against a pattern and turned to plain ASCII,
  and the advice is worked out again in main. ps-runner's error text is never
  used (it can quote driver names): the page gets a fixed sentence, the log
  `code <x>`. The log line is counts only, e.g. `checked=41 failing=2
  blocked=1 missing=0 unread=0 safe=none enforce=not-detected limited=0
  log=read ms=18400`.
- **Page** (`drivers-ui.js`, `index.html`, `styles.css`): the card at the top
  of Scan & Fix, NEW until first used, intro text and "Check start-up
  drivers". Running: the button is disabled and the note shows the step. The
  result is frame 6: tags, count line, one row per driver (at most 40), the
  lead line, the footer, "Check again" and "Add to ticket note" (subject "TM
  Toolset — Start-up drivers", through `tmSyncroPost`, counts only). Errors
  show in a red line in the card and the old result is cleared. Everything is
  set with `textContent`.
- **Stage 1 link:** `HAS_STARTUP_CHECK` is now true, so "Try next" on the
  Boot repair screen includes "If it starts, run the Start-up drivers check
  from the stick" (the sample's four steps).

### 33f. Stage 2: choices made where the sample or plan left one

- The meta line says "(display)" for a graphics card and the advice says
  "the graphics driver", as the sample draws them (the plan's single word
  list said "graphics" for both). Other classes use one word.
- `used = 'none'` reads "Not the main driver for any device." (plan), not the
  sample's "Not used by any device."; the reason sentence ("It has no
  signature.") follows "Fails Windows' signature check." (plan).
- No advice when the device is not present, when the owner is not known, or
  when the start kind is not a normal one. A start the check could not
  classify gets its own banner: "This check could not tell whether Windows
  was started in Safe Mode, so findings are shown without advice."
- If the blocked-driver log could not be read in full (unreadable, missing,
  partly read) the card does not say "none were blocked": a clean PC then
  reads "All 41 passed Windows' signature check." with the banner "Could not
  read the blocked-driver log, so a driver Windows blocked may not be
  listed.", and the note says the log could not be read in full. A log that
  ran out of time is named in the "took too long" banner instead.
- "{n} not checked" tag; "{n} checked" counts only the files that were read;
  drivers that could not be checked count as "need a look". With more than
  40, the count line adds "The first 40 are listed."
- The lead line ("A driver that fails here is a lead…") shows with every
  result, including a clean one.
- A services list that cannot be read gives the time-out sentence.
- Product and device names lose accents and anything outside plain ASCII
  (both in the script and again in main).

### 33g. Stage 2: Windows test (a laptop running TM Toolset from the stick)

Nothing here changes the PC; still use a shop laptop first. Numbers 21 to 30
are the plan's; 57 and 58 are new (31 to 56 are taken by Stages 1 and 3).

21. `Control\SafeBoot\Option\OptionValue` and `Win32_ComputerSystem.
    BootupState` in a normal start, Safe Mode, and Safe Mode with Networking:
    the card shows the Safe Mode banner and no advice in both Safe Modes.
22. `SystemStartOptions` in a normal start, an F7 "Disable driver signature
    enforcement" start, and with test signing on: which banner shows.
23. In Safe Mode: does the app start from the stick at all; do WMI,
    `Get-PnpDevice`, the event log and the signature check answer, and how
    fast; does the mass-`NotSigned` guard fire when it should?
24. `Get-AuthenticodeSignature` on real drivers: the status values seen;
    in-box catalogue-signed drivers give `Valid`; the first-call delay. Then
    against what the kernel does: a driver known to be blocked, a test-signed
    driver, an expired cross-signed driver. **Also:** the cmdlet works inside
    the script's bare runspace (`[runspacefactory]::CreateRunspace()`), i.e.
    `Microsoft.PowerShell.Security` loads there; if it does not, every driver
    comes back "not checked".
25. An elevated administrator can read `Service`, `Class`, `UpperFilters` and
    `LowerFilters` under `HKLM\SYSTEM\CurrentControlSet\Enum`.
26. Live Code Integrity events: the path's form (`\Device\HarddiskVolumeN\…`),
    that the match rule finds the right driver, and what is logged when
    enforcement is off.
27. ps-runner starts the 64-bit `powershell.exe` (otherwise every driver looks
    missing). Check on a 64-bit Windows that the card says "41 checked" (or
    the PC's number), not a wall of "File missing".
28. Timings on a slow or failing disk: are 75 s and 240 s right?
29. On three real PCs: read every advice line and confirm it is sensible.
    Note which drivers would have earned "can be switched off", and time
    `Get-PnpDeviceProperty` for `DEVPKEY_Device_CompoundUpperFilters` over all
    devices (data for bringing that advice back later).
30. "Add to ticket note" posts one private note with counts only.
57. A non-English Windows (German or French): BootupState is translated
    (expect "unknown" start only when the SafeBoot key also cannot be read),
    the counts are right, and accented product names show without accents.
58. Press the button, then start a boot repair on the Boot repair screen: it
    must refuse with "Another job is running…" until the check ends. Open the
    Drivers tab: the check must not start by itself.

### 33h. Stage 2: tested here (Linux container)

- `wc-tests/s2-cases.ps1` (run by `feat-wincheck-s2.test.js`): 158 cases of
  `startup.ps1` under pwsh 7 with every wrapper stubbed: frame 6, a clean PC,
  start kinds, Safe Mode (no advice), each refusal, the mass-`NotSigned`
  guard, signature states, hung signature, event, device and product reads,
  event matching (whole path only, `.dll` and audit events ignored, another
  folder not blamed, 14 days, newest wins), the advice table (filter,
  early-launch, storage and file system drivers never get more than the
  program advice), Windows files, hostile image paths and names, a German /
  French start, 5,000 services (40 rows), and a source scan that it only
  reads.
- `wc-tests/s2-real.ps1`: the real wrappers where Linux allows (time limit,
  a slow product read stopped at its limit with what it read kept, missing
  files, reads that fail cleanly). `wc-tests/s2-e2e.ps1`: the whole script as
  its own process (a hung read thread left behind still ends promptly; names
  never on stderr; not-admin; an unexpected throw).
- `feat-wincheck-s2.test.js` also tests main's sentences against frame 6,
  the clean PC, banners, notes and cleaning; the handler with a fake
  `ipcMain` (one channel, busy, every failure, log lines with no names); the
  real ps-runner with a fake `powershell.exe` (while the check runs,
  `bootRepair:run` refuses with "other-job"; while a boot repair job runs the
  check still starts); and preload parity (316).
- `feat-wincheck-s2-ui.test.js`: the card in Chromium with a mocked
  `window.drivers`: there before any scan and not run by opening the tab,
  frame 6, a clean PC, banners, errors, hostile names as text, the note
  (counts only), keyboard, light and dark at 900 and 600 px. Screenshots
  were compared with frame 6.
- Two bugs found by these were fixed: a test helper's variable shadowing hid
  part of the start-kind cases, and the card would have said "none were
  blocked" when the blocked-driver log could not be read.

### 33i. Safety review fixes (Linux container only)

- **Leftover folders are only tidied when Administrators or SYSTEM own
  them.** Ordinary users can make folders in `%SystemRoot%\Temp`. The tidy
  runs as administrator and deleted the files in every folder whose name
  matched, so a user could make a matching folder and swap it for a link to
  another folder while it was being emptied. The check's own workspace is
  now made with Administrators as its owner (`Protect-CheckDir`), and a
  workspace that already has anything in it once protected is not used.
  `Remove-CheckWorkspace` reads the owner through `Get-CheckDirOwner` and
  leaves any other folder alone (the tidy counts it as `left`).
- **A hive mount the tidy could not clear refuses the check** with
  `check-left-over` ("Part of an earlier check is still loaded on this PC
  and could not be cleared, so the check was not started. Nothing was
  changed. Restart this PC, then try again."). Before, `reg load` then failed
  on the bench PC and the check reported the customer's registry as damaged,
  with "plan for a reinstall" in Try next.
- Windows bench steps to add to 33c: during a check, `icacls
  %SystemRoot%\Temp\tm-wincheck-*` shows owner Administrators and only
  Administrators and SYSTEM; as an ordinary user, make
  `%SystemRoot%\Temp\tm-wincheck-` plus 32 hex characters with a file in it,
  then run a check: the folder and file are still there and the tidy log
  line says `left 1`; load a hive as `HKLM\TMWC_SYS` by hand, open a handle
  to it in regedit so it cannot unload, then run a check: it is refused with
  the sentence above and nothing is copied.
- Tests: `sec-wincheck.test.js` (`wc-tests/wc-sec-cases.ps1`), 20 cases;
  `wc-adv-cases.ps1` now says Administrators own its scratch folders.

### 33j. Release 0.90.0

0.90.0 adds Check this Windows on top of 0.89.0: Stage 1 (a read-only check
of a customer's Windows on the bench, in Boot repair) and Stage 2 (the
Start-up drivers card on the Drivers tab, for the customer's own PC). Stage 3,
Repair Windows files, is not built: it waits for a sample of its progress and
result screens and a scrap-disk bench test.

Safety review: two fixes (the leftover tidy only removes workspaces owned by
administrators; a stuck hive mount refuses instead of carrying on).
Correctness review: one important fix (a read error on the boot partition is
never reported as a missing file, so it cannot give a false "should help")
and three rows that could show a false OK.

Differences from the approved sample are listed in 33b and 33f. The main ones:
no "Repair Windows files" button; no "can be switched off" advice; "Windows
blocked it on" a date instead of "at the last start"; a fifth "Try next" step
(check the firmware settings); and the title does not name the Windows
version until the check has read it.

Built and tested in a Linux container only. **Do not rely on the check's
verdict on a customer's PC until the 33c bench steps pass on a scrap disk, and
the 33g steps on a working PC.** The check only reads, so running it is safe;
the risk is a wrong verdict, which is why "Start boot repair anyway" stays.


## 34. Boot repair on ARM PCs: the right fallback boot file

The scan and the check after a repair looked only for `\EFI\Boot\bootx64.efi`. On an
ARM PC (Snapdragon), bcdboot writes `bootaa64.efi` instead, so a good repair was marked
"One or more boot files are missing" and the scan said the fallback file was absent.
Both now look for the file that matches the Windows being repaired (`Test-FallbackBootFile`
in `bootrepair.ps1`); when that Windows' CPU type can't be read, any of the three names
counts. Check this Windows already did this.

- **Tested here:** parse check; a logic test of the new helper against sample folders (9/0).
- **Not tested:** an ARM laptop. First bench step: run Boot repair on one and check the
  result card says the fallback boot file is there.

### 34a. Release 0.90.1

0.90.1 ships the fix above and nothing else. Bench step: Boot repair on an ARM laptop.


## 35. Storage drivers on the boot stick (0.91.0)

The Boot drive tab gets a **Storage drivers** section (approved sample, 18 Dec), for PCs where
Windows Setup or a rescue system can't see the NVMe drive.

- **Get the storage drivers** downloads Dell's WinPE 11 pack and HP's WinPE pack (about 129 MB).
  It keeps only the storage drivers (about 80 MB) in `TM-Tools\Drivers\Storage`. Each file
  must match the maker's published checksum and be signed by the maker, or it is thrown away.
  No maker program is ever run; packs are opened with the bundled 7za only.
- **Look up a laptop**: Dell and HP by model name, Lenovo by 4-character machine type, and a
  support-page link for Acer, ASUS and MSI. A Dell or HP driver the library lacks can be added.
  Lenovo results have no Add button, because Lenovo's packages can only be installed.
- **Your own drivers**: add a folder or zip of `.inf` drivers; Remove asks first.
- **Sticks**: the Make screen has two new rows. The first copies the drivers to
  `TM-Tools\Drivers\Storage` with a READ-ME. The second, "Load them automatically when Windows
  Setup starts" (**bench test first**), adds `ventoy\TM-storage-drivers.zip`,
  `ventoy\script\TM-storage-drivers.xml` and two `ventoy.json` blocks. Without the second tick,
  `ventoy.json` is byte-identical to 0.90.1. The stick card shows a Storage drivers row and
  "Update storage drivers". "Copy to a folder or stick…" adds the folder to any stick or folder
  and never deletes anything else.
- **Automatic loading covers Intel VMD and AMD RAID only.** Intel RST is left out on purpose:
  its INF claims a generic Intel NVMe ID and could take over any Intel NVMe drive in the new
  Windows. Only the binding INFs and their companions go into the zip.
- **Boot repair**: when it runs in a rescue system (Hiren's or Medicat) and finds no Windows, it
  offers **Load storage drivers and look again**. That asks first, loads one exact-match driver
  per device (companions first) from the stick's `TM-Tools\Drivers\Storage` or
  `X:\TM-Tools\Drivers\Storage`, then scans again. It refuses while another disk job runs.
- 11 new IPC channels (327 in total), one handler each.

Tested in the Linux container only: 1,840 Node and pwsh logic tests (suites kept outside the
repo), parse checks, channel parity and a launch check (31 tabs, 0 renderer errors, audit-ui
14/0). Real 7za 23.01 output on the real HP and Dell packs was captured and used. Two adversarial
reviews (safety and correctness) found 14 issues, all fixed. **Nothing has run on Windows.**

### 35a. Bench steps

1. On the Windows test laptop, press **Get the storage drivers**. From the log, note the signer
   organisation of Dell's DriverPackCatalog.cab, the Dell WinPE CAB, HP sp173204.exe, HP's
   platformList.cab and a ref CAB, Lenovo catalogv2.xml and one descriptor, and the `.cat` files.
   These confirm the signer allowlists. Note the 7za version and whether HP's pack opened.
   Expect both packs and the families Intel VMD, Intel RST, AMD RAID, and Intel VROC and others.
2. Press **Check for newer packs**: expect "Both packs are up to date." and no download.
3. Pull the network cable and press Get again: expect the offline message and nothing changed.
   With the cable still out, look up `Latitude 7440`: it must answer from the cache.
4. Look up `Latitude 7440`, `EliteBook 840 G8`, `EliteBook 840 G10`, `21HD`, `82FG`, `7440` and
   `Aspire 5 A515-58`, and note each result. Lenovo results must show no Add button. On a Dell or
   HP result with Add, press it. Run `pnputil /enum-drivers` before and after, and check `%TEMP%`
   and `C:\SWSetup`: nothing new may appear.
5. Make the Kingston again with both new ticks on. On the stick check
   `TM-Tools\Drivers\Storage` with READ-ME.txt, `ventoy\TM-storage-drivers.zip`,
   `ventoy\script\TM-storage-drivers.xml`, and the two new blocks in `ventoy\ventoy.json`.
   Ventoy's menu must show no driver files.
6. Boot a VMD laptop (11th-gen Intel or newer, VMD on) from the stick and choose the Windows 11
   installer. Ventoy should ask about the template each time; choose the TM-storage-drivers line.
   Press Shift+F10 and run `dir X:\TM-Tools\Drivers\Storage` and `fsutil volume diskfree X:`.
   Copy `X:\Windows\System32\ventoy.log` and Setup's `setupact.log` to a stick, and look for
   "PnPIBS" lines naming the driver folders. The NVMe drive must be listed without Load driver.
7. Install Windows on it to the first sign-in screen. It must restart without
   INACCESSIBLE_BOOT_DEVICE. In the new Windows, `pnputil /enum-drivers` shows which drivers
   Setup added (expect VMD or AMD RAID only).
8. Boot again and choose to boot without the template. The drive must be missing. Use Load
   driver, Browse, `TM-Tools\Drivers\Storage` (the READ-ME steps): it must find the VMD driver
   and show the drive.
9. Rename `ventoy\TM-storage-drivers.zip` (a missing file) and boot the installer with and
   without the template; note what Ventoy does. Repeat with a corrupt zip (a few bytes). Restore
   the real file.
10. Repeat 6 with the newest Windows 11 ISO and with a Windows 10 ISO, noting free space on X:.
11. **Copy to a folder or stick** onto an ordinary FAT32 stick with a file on it. The file must
    still be there and `TM-Tools\Drivers\Storage` added. Run it again: "already there". Use it
    with a Microsoft-made Windows stick through Load driver.
12. Run TM Toolset from the Kingston, tick "Load them automatically (this stick)", then add an
    own driver: the date on `ventoy\TM-storage-drivers.zip` must change.
13. Boot Hiren's BootCD PE on the VMD laptop and run TM Toolset from the stick. Go to Boot repair
    and press Look for Windows. Expect "No Windows found on this PC's drives" with the button.
    Press it and confirm: expect "Drive found", the INF name, and the Windows install listed.
    On a PC without VMD, expect "Still no drive" and nothing loaded. On an AMD RAID PC, if one is
    available, the drive must appear.
14. Repeat 13 from Medicat.

### 35b. Notes and later work

- Update the bundled 7za to 25.x and record its version. Own zips need 7za 25.00 or later
  (link checks); the bench must confirm 25's exit code on HP's pack and Dell's CAB.
- Lenovo signs its lists with rsa-sha1, and its certificate expires 17 Jun 2027.
- Running a maker's own extractor (for Lenovo and the per-model packages that 7za can't open)
  stays off until it has been benched.
- Confirm the signer allowlists from bench step 1.
- **TM Rescue menu stick (later):** automatic loading here is Ventoy-only. A plain menu stick
  will need a `$WinPEDriver$` folder or `setup.exe /installdrivers`, with the same driver
  versions TM Rescue loads with drvload. That means writing outside `TM-Tools`, which needs the
  owner's OK.
- Differences from the plan, all accepted:
  - one DriverPath per folder that holds a chosen INF;
  - non-binding INFs are left out of the automatic-loading zip;
  - the free-space check runs just before the first pack download;
  - a first stick copy that stopped part-way and is rerun with a different library version is
    refused (EFOREIGN) until that folder is deleted.
- Not tested anywhere yet: drvload and PnP behaviour in Hiren's and Medicat;
  `Get-AuthenticodeSignature` on the real files; whether `copyPinned` sees the same file identity
  on NTFS (and under a junction) as in the Linux tests.

### 35c. Release 0.91.0

0.91.0 ships the storage drivers (section 35) on top of 0.90.1. The "Load them automatically"
tick is marked "Bench test first": until bench steps 5 to 9 pass, use the drivers through Load
driver (the READ-ME steps) and Boot repair's button rather than relying on automatic loading.

## 36. Branded boot menu (Ventoy theme) and SystemRescue

Not released yet (branch `feat/rescue-brand`, no version bump). Built to the approved boot
branding sample (frames 1 and 2: navy menu at 1024 x 768, full logo, accent highlight bar).

**What was built**

- `bootdrive/ventoy-theme.js` writes a GRUB gfxmenu theme to `<stick>\ventoy\theme\tm\`:
  `theme.txt`, a gradient `background.png`, `logo.png`, the accent rule, the 9-slice highlight
  (`select_*`), see-through `item_*`, the countdown bar (`bar_*`, `hl_*`), the scroll thumb
  (`slider_*`), six GRUB fonts with their licence (`FONTS-LICENSE.txt`, which the Bitstream
  Vera licence asks to go with every copy) and seven icons. It also gives the `ventoy.json`
  keys `theme` (file, gfxmode 1024x768, display_mode GUI, fonts, version-text colour),
  `menu_class` (Windows folder, each known tool by file-name key, Tools folder fallback) and
  `menu_tip` (colour set; the Windows tip on the folder and on every Windows ISO; one tip per
  known tool).
- White-label: the logo, name and accent come from Settings > Branding (`cleanTheme`). The
  background is the theme's only when white text reads well on it (7:1), otherwise navy. An
  accent too dark to stand out from the menu's background (under 3:1, for example a navy
  brand colour) is lightened until it does, so the selected row is always visible. The
  selected-row text is dark on a light accent and light on a dark accent. Icons are recoloured
  to the accent. The TM name and TM logo only appear together (same rule as the report). With
  no usable logo, or a logo whose outline is too dark for the navy menu (for example the
  Oaklands logo), the shop name is shown as text in its place; with no shop name either, the
  heading reads "Boot menu" so the top of the menu is never empty.
- `bootdrive/logo-png.js` draws the logo to a 340 x 71 PNG in a hidden offscreen window:
  sandboxed, JavaScript off, its own in-memory session that refuses everything but `data:`
  and the one page written for it, 8-second timeout, always destroyed. The page is a small
  temporary file (removed afterwards), not a `data:` URL, because Chromium refuses URLs over
  2 MB and a shop's own logo can be up to 2 MB on its own (tested under Electron up to 2.94
  million characters). Only drawn logos and "too faint" verdicts are remembered for the
  session; a timeout or error is tried again on the next stick. If it fails, the name is
  shown as text.
- Every text that goes into `theme.txt` or `ventoy.json` is cut to plain ASCII without quotes,
  backslashes, braces, `%` or `@` (GRUB labels are printf templates; `@@` reads a GRUB
  variable), 60 characters for the name and 70 for tips.
- Both places that write `ventoy.json` (Make, and the menu rewrite used by tools, drivers and
  a stick running TM Toolset) write the theme files first, never through a link, and add the
  theme keys only if that worked. If the files can't be written, a code is logged and the stick
  keeps Ventoy's own menu. The marker gains `brandMenu` (also in the marker written straight
  after Ventoy installs, so a Make that stops early keeps the technician's choice); the Make
  screen has a new tick box, "Show my logo and colours on the boot menu", on by default.
  Unticked, `ventoy.json` is byte-identical to 0.91.0 (old theme files stay on the stick but
  are not used).
- Fonts: DejaVu made with `grub-mkfont -r 0x20-0x7E` (DejaVu Sans Regular 12, 14, 18, DejaVu
  Sans Bold 18, DejaVu Sans Mono Regular 16 for GRUB's command line and Ventoy's text screens,
  and `label-16.pf2`: DejaVu Sans 16 named "Unknown Regular 16"), 18 KB in total, licence in
  `theme-assets/FONTS-LICENSE.txt`. Ventoy draws its tip and version lines with labels that
  ask for "Unknown Regular 16", the name of its own Unifont; ours is loaded later, so GRUB
  picks it and the tip is drawn in DejaVu instead of Unifont.
- Icons: original flat 32 x 32 glyphs (monitor with download arrow, memory chip, lifebuoy,
  drives, terminal, drive with cross, wrench). No vendor logos and never the cog icon files.
- New boot tool card: **SystemRescue** (Copy and rescue disks), and a short `tip` on every
  catalogue entry for the boot menu.
- No new IPC channels (327 handlers, unchanged).

**Tested here (Linux container)**

- 29 new Node tests (theme contents and syntax, fonts, every referenced file produced, ASCII
  output, hostile shop names, colour fallbacks, PNG decoding and accent pixmaps, `ventoy.json`
  unchanged without the theme, the documented keys with it, SystemRescue, main.js wiring, the
  theme writer run against a folder with links in it, preload/handler parity, and from the
  review: big logos, failures not cached, dark accents, the font licence, the empty heading,
  the early marker, and `bootStickMenuWrite` run against markers with `brandMenu` false,
  missing and true). The existing
  storage-drivers suites still pass (1,840 tests; one static check updated for the new
  `theme` argument).
- The theme was booted in **upstream GRUB 2.12 under QEMU, BIOS and UEFI (OVMF)**, with the
  Ventoy-only lines swapped for plain labels. It matches the approved frame: logo, rule,
  highlight, icons, countdown bar and text, tip line, hotkey line, footer. A white-label run
  (green accent, white app background, hostile name) fell back to navy and recoloured correctly.
- **Booted in real Ventoy 1.1.19 under QEMU, BIOS and UEFI (OVMF, Secure Boot off).** Ventoy
  was installed (MBR) on a 1 GB disk image with its own Linux script, and `ventoy.json` and the
  theme were written by the real code path (bootMenu, bootThemeWrite, ventoyJson) from two
  small test ISOs (a SystemRescue-named one in Tools, a Windows-named one in Windows). The
  branded menu loads (no fallback to the text menu): logo, rule, accent highlight, icons via
  `menu_class`, the per-entry tip via `menu_tip` in the light orange, the hotkey line, the
  footer, Ventoy's version line bottom left. Also checked: the highlight moving and the tip
  changing with it, the memdisk / GRUB2 / WIMBOOT status labels (Ctrl+D, Ctrl+R, Ctrl+W), the
  "Boot in normal mode" menu, F5 Tools, the GRUB command line (C), a countdown (with a
  test-only `VTOY_MENU_TIMEOUT`, not written by the app) and a white-label shop (name as text,
  teal accent, icons recoloured).
- That boot found two problems, both fixed: the tip and version lines were drawn in Ventoy's
  Unifont (fixed with `label-16.pf2`, above), and GRUB's command line used a proportional font
  in wide cells (fixed with the mono font as `terminal-font`).

**Still to do on Windows and the bench**

1. Make a stick on Windows with the tick on. Check `ventoy\theme\tm\` (63 files with a logo)
   and the `theme`, `menu_class` and `menu_tip` blocks in `ventoy\ventoy.json`. Check the log
   says `theme ok ... logo`.
2. Boot it on a **BIOS** PC, a **UEFI** PC and a **UEFI PC with Secure Boot** on. On each: the
   branded menu shows (not Ventoy's blue text menu), the logo is sharp, icons show, the tip line
   changes with the highlighted entry, F1 to F6 still work, and the "Boot in normal mode" menu
   picks up the theme. On Secure Boot, note the key enrolment screens the first time.
3. With a custom shop name and accent in Settings > Branding, make again: the name, colours and
   icons follow. With a dark logo, the name shows as text. Also try your own logo picture of
   1.5 to 2 MB: it should still appear on the menu (the log says `theme ok ... logo`).
4. Untick the box and make again: Ventoy's default menu, and `ventoy.json` has no theme keys.
5. Add SystemRescue from its card (amd64 ISO), put it on the stick and boot it, including once
   with Secure Boot on (Ventoy asks to enrol its key the first time).
6. If a PC shows the text menu instead, press F7 in Ventoy and note the model: some old BIOS
   PCs can't do 1024 x 768. A fallback (`display_mode` CLI) may be needed.

**Open questions for the owner**

- The countdown only shows if a timeout is set. No timeout was added: a stick that boots a
  Windows installer on its own is risky. The 10-second countdown to TM Rescue in the sample
  waits for TM Rescue itself.
- The tip line is left-aligned at x 164, in line with the icons. Ventoy 1.1.19 always draws it
  left-aligned (`VTOY_TIP_ALIGN` is fixed to "left"; `menu_tip` has no align key), so it can't
  be centred as in the sample. Ventoy's version line uses the same font name, so it is 16 px
  (the sample shows 12 px).
- Entry order: Ventoy sorts by file name without case, so the tools (systemrescue, rescuezilla,
  mt86plus ...) come before the Windows installers (Win11_...). The sample shows Windows first.
  `VTOY_SORT_CASE_SENSITIVE: "1"` would put the capital-W Windows files first (but also
  Hiren's HBCD_PE before them); not changed, as it is a menu behaviour change.
- The footer shows the shop name only; the sample's phone number is not in the theme yet.

### 36c. Release 0.92.0

- 0.92.0 = branded boot menu (section 36), SystemRescue in the Boot tools list, and the light-theme
  fix for the selected sidebar item (white text on pale orange was about 1.5:1; now the theme's
  text colour).
- Tested here: 29 brand tests, the 1,840-check drivers suite, launch check and audit-ui, and the
  menu booted in real Ventoy 1.1.19 under QEMU (BIOS and UEFI). Not tested: Windows, real PCs,
  Secure Boot. Bench steps are in section 36.

---

**TM Rescue (sections 37 to 39, released in 0.93.0):**
37 is the home TM Toolset shows inside TM Rescue, 38 makes menu sticks on the bench PC, 39 builds
the TM Rescue ISO on the bench PC (Prepare stays off until the PhoenixPE profile is proven at the
bench). Builds are recorded once, in `bootdrive.json` under `"rescue"` (39 writes, 38 reads).

Integration and security pass (on `integ/rescue`, after the three branches were merged):
- Menu sticks' own `rescue-builds.json` was dropped; `builds.js` gives it `listForSticks()` and
  `resolve()` over the builder's record (an ISO with no record, a wrong variant or a changed size
  is shown with its reason and can't be chosen).
- The Boot drive tab has one "TM Rescue" heading with the builder card first and the Menu sticks
  card under it (the sample showed them as separate frames, each with the heading).
- Removing a build is refused while a stick is being made on the tab (Make or Menu sticks), because
  that stick may be copying the same ISO.
- The builder card checks tools the way TM Rescue home does: a copy that isn't 64-bit shows "Not
  64-bit" with a line saying TM Rescue needs the 64-bit version (new text, existing pill; not in the
  sample).
- "Add the log to Feedback" also takes user names out of paths written with forward slashes, and
  shows `C:\Users\...` instead of dropping the placeholder.
- The Menu sticks card lists the ISOs again when the builder's "Copy to sticks" is pressed.
- Bench: start a Make with TM Rescue ticked, then try Remove on a build in Recent builds: it must
  be refused with "A stick is being made on this tab", and the ISO must still be there.

## 37. TM Rescue home

The home screen TM Toolset shows when it runs inside TM Rescue (WinPE), built from the approved
sample (frames 3a, 3b and 3c). Not released yet; no version bump.

**What was built**

- `rescue:context` and ten more `rescue:*` channels (`src/main/rescue/rescue-ipc.js`, typed in
  `preload.js` as `window.rescue`). Everything except `rescue:context` is refused outside WinPE.
  `TM_FAKE_RESCUE=1` (or `menu` for a menu stick) shows the screens with made-up data on any PC,
  but only when the app is not packaged. Fake mode never runs PowerShell to change a disk, never
  starts a tool and never restarts the PC. `TM_FAKE_RESCUE_ROOT` picks the made-up stick folder,
  `TM_FAKE_RESCUE_NET=0` pretends there is no network.
- Inside WinPE: a TM Rescue tab opens first, only the sample's tabs are shown (Diagnose, Crash
  Analysis, Information, Storage, Battery, Thermals, Boot repair, Repairs, Customer Report,
  Activity Log, Settings), Boot repair moves above Repairs, and the blue "Running in TM Rescue"
  strip sits under the header (where it started from, no network, developer test).
- Ticket panel: uses the top-bar ticket lookup (`activeTicket.load`), so the top bar, timer and
  job folder agree. With no network, Look up is disabled and Enter makes the job folder anyway
  (offline note shown). This PC panel: serial and model read by `context.ps1` (WMI) and the
  technician from Settings > Report.
- Job tiles. Tool tiles use `src/main/rescue/slots.js`: the TM-Tools slot catalogue (12 slots),
  a presence check (no paths sent to the renderer) and `launch(slotId)` (no arguments, no shell,
  working folder = the tool's folder). A missing tool shows "<tool> isn't on this stick. Add it
  to TM-Tools to use this." and the tile is disabled. "Suggested first" comes from the ticket
  subject (`rescue-suggest.js`); "Done hh:mm" from job.json.
- Job folders (`src/main/rescue/jobs.js`): `TM-Jobs\T<ticket>-<serial>-<yyyy-mm-dd>` with
  `job.json` {ticket, serial, model, created, jobsDone, upload}. No customer name anywhere in the
  folder, job.json or logs. A missing or junk serial becomes `NOSERIAL`. Writes refuse links
  (`plainOrMissing`) and are atomic. Recent jobs (newest 10) with Open folder.
- Upload to ticket (`src/main/rescue/upload.js`): looks the ticket up again, compares the PC's
  serial with the serials of the customer's Syncro assets (new `syncro.customerAssetSerials`).
  A mismatch is refused and marked "Upload failed" with the reason. If the serial can't be
  checked, it asks first ("Upload without checking the serial?"). Then one private ticket comment
  built in main from job.json (folder, PC, start, jobs done with times; "contents not sent").
  States: Not uploaded / Waiting for network / Upload failed / Uploaded. Disabled with no network.
  A network failure doesn't mark the job failed.
- Drives strip (`src/main/rescue/disks.ps1` + `disks.js`): every disk with its state. "Open
  read-only" sets read-only before bringing the disk online, then adds letters to basic data
  partitions only. "Allow changes" needs the typed phrase `ALLOW DISK <n>` (checked in the
  renderer and again in main). The TM stick, X: and any boot or system disk are never actionable,
  checked in main and again in the script.
- Restart / Shut down through `wpeutil reboot|shutdown`, with the 3c confirm (lists folders not
  uploaded yet, "Keep working" / "<Action> anyway"); also asks if a tool or a job is still running.

**Review fixes (after the first build)**

- Tools: `slots.launch` now waits for Windows to start the process (the child's `spawn` event)
  before it says "Started", and a start that fails returns an error and is never counted as a
  close. Each exe's PE header is read and only a 64-bit (AMD64) exe counts as found, because
  WinPE x64 has no WoW64; a stick with only a 32-bit copy says "The copy of <tool> ... is not the
  64-bit version". When a tool closes, main records the job Done only for exit code 0 after at
  least 20 seconds. If it closed within 5 seconds the technician is told it closed straight away
  and nothing is recorded. In every other case (non-zero exit, short run, and always for the
  Emsisoft launcher, which hands over to the scanner and exits at once) the existing confirm
  dialog asks "Did the job finish?" with Mark done / Not done.
- Job folders: a job recorded after an upload puts the folder back to "not uploaded" (keeping
  `upload.doneAt`). The row then shows "New jobs since upload" with the Upload button, and the
  shut-down question counts it. The second note says it updates the first and marks the new
  jobs "(new)". A job recorded while the note is being posted keeps the folder not uploaded
  (`coveredAt`). Changes to one job.json are queued, so writes at the same moment can't
  overwrite each other.
- `rescue:context` returns `{ winpe: false }` straight away outside WinPE, so a normal start no
  longer runs `context.ps1`.
- Drives: every disk has a key (SHA-256 of UniqueId, serial number, size and model, made in
  `disks.ps1`). The renderer sends it back with the disk number. Main refuses if disk <n> has
  another key on a fresh list, and `disks.ps1 -Expect <key>` checks again before changing
  anything. The drives and tools lists refresh every 20 seconds (there is no Refresh button), and
  no message tells the technician to press Refresh any more. A shut-down waits for a background
  drives list to finish, so the list doesn't count as "a job is still running".
- Upload: only "No ticket #..." marks the folder "Upload failed: ticket wasn't found". A rejected
  token, a Syncro HTTP error or no network says what went wrong and changes nothing in job.json.
- Offline disks: `disks.ps1` reports `windowsLayout` (GPT with EFI + MSR + basic data, or MBR
  with an active NTFS partition). The card then says "Probably has Windows" until the disk is
  opened and `\Windows\System32\config\SYSTEM` is found ("Windows on it").

**Tested here (Linux container, no WinPE)**

- 49 new tests in the scratchpad (slots, jobs, suggestion, disk decisions, upload flow with a stub
  Syncro, IPC registration and fake mode, preload/handler parity for the whole app, static checks
  for CSP, inline styles/handlers, textContent-only, ASCII .ps1), plus `disks.ps1` against stub
  Storage cmdlets in pwsh 7 (read-only before online; stick, X: and boot disk refused; letters
  only on the basic data partition). Both .ps1 files parse.
- Drivers and brand suites still green; audit-ui 14/14.
- Launch check: normal app still 31 tabs with Overview first, 338 handlers (327 + 11), no renderer
  errors. With `TM_FAKE_RESCUE=1`: TM Rescue first, the 12 tabs above, no renderer errors.
  1280-wide screenshots (online, offline menu stick, light theme, shut-down dialog) compared with
  the sample.
- Review fixes: 24 more tests (`review-fixes.test.js`), 73 in the feature folder, all passing.
  They include real processes on Linux: a non-executable "exe" gives an error and records
  nothing, and one that exits 127 at once is reported as closed straight away and handed to the
  renderer once. A stand-in tool that exits 0 after the minimum run is recorded Done. The
  Emsisoft launcher asks. Also: PE machine check, job.json queue, "New jobs since upload",
  `context` without PowerShell outside WinPE (platform stubbed as win32), the disk key in main
  and in `disks.ps1` (stub cmdlets: another disk's key or no key changes nothing), lookup
  failures, and the GPT/MBR Windows layout hint. An Electron run of the "Did the job finish?"
  dialog: Mark done recorded the job and the tile showed "Done hh:mm".
- Not tested: anything on Windows or in WinPE, real Syncro, real tools, real disks.

**Windows / bench steps**

1. Boot PhoenixPE from the TM stick on a test PC. Check TM Toolset opens on TM Rescue, with the
   blue strip and only the listed tabs.
2. Check PowerShell 5.1, WMI and the Storage module (Get-Disk, Set-Disk, Get-Partition) are in the
   build. Without Storage, the drives strip says so.
3. Check This PC shows the real serial and model (Win32_BIOS / Win32_ComputerSystem).
4. Drives strip: internal disks show Offline. Open one read-only: it must come online read-only
   (check in diskpart: `attributes disk`), with letters on the data partitions only (no EFI or
   recovery letters). Then Allow changes with the typed phrase.
5. Check the TM stick (both partitions on a menu stick) and X: show no buttons, and that a
   hand-made call for the stick's disk number is refused.
6. Put Emsisoft Emergency Kit and Active KillDisk in `TM-Tools`. Start KillDisk from its tile,
   leave it open for more than 20 seconds, then close it: the tile should show "Done hh:mm" (if
   KillDisk exits with a non-zero code, the "Did the job finish?" question shows instead; note
   which). Start Emsisoft: the question should show within a few seconds, saying the scan runs
   in its own window. Take NTPWEdit out: its tile should say it's missing.
7. Look up a test ticket, make the job folder, press Open folder (Explorer in WinPE).
8. With network: Upload to ticket on a test ticket whose customer has the PC as an asset (match),
   one with a different asset (refused), and one with no assets (asks first). Check the comment
   on Syncro is private and has no customer name. Check the `customer_assets?customer_id=` filter
   really filters on live Syncro.
9. Pull the network cable: Look up disabled, rows show "Waiting for network", the job folder can
   still be made from the ticket number.
10. Restart and Shut down: check the confirm lists folders not uploaded, and that wpeutil restarts
    or shuts down the PC.
11. On a menu stick (TMRESCUE + TMDATA): check the strip and drive card name both labels.
12. Put only the 32-bit `ntpwedit.exe` in `TM-Tools\NTPWEdit`: the tile should say it isn't the
    64-bit version. Put a broken or zero-byte `ntpwedit64.exe` there: pressing the tile should
    show "Windows could not start NTPWEdit" and record nothing.
13. Check `Get-Partition` lists the partitions of an offline disk in PhoenixPE, so the card shows
    "Probably has Windows" for a Windows NVMe before it is opened, and not for a plain data disk.
14. Drive swap: list the drives with a USB drive plugged in, swap it for another USB drive and
    press Allow changes on the old card at once: it should say the drive has changed and leave
    it alone. Check `UniqueId` and `SerialNumber` from `Get-Disk` are filled for NVMe, SATA and
    USB disks in WinPE (the key falls back to size and model when they are empty).
15. Upload after a job: upload, then mark another job done. The row should show "New jobs since
    upload"; upload again and check the second note says it updates the first.

**Deviations from the sample**

- The top-bar ticket keeps the app's existing format and Start timer button.
- No "Suggested first" offline (no ticket subject without Syncro).
- The shut-down message says folders "can be uploaded later from TM Rescue" (no bench-PC upload
  exists yet).
- "Done" means the tab was opened (tab tiles). For tool tiles it means the tool closed normally
  after a real run, or the technician pressed Mark done in "Did the job finish?" (a dialog the
  sample doesn't have; it reuses the app's existing confirm dialog).
- The "Tools read-only" / "TM-Jobs writable" tags on the stick card are static; the start-up hook
  that should make them true isn't verified.
- Upload is a comment only, no attachments: `report-attach.js` is built for OneDrive and the
  report PDF. Attaching job files needs its own design.
- Only the 7 tiles from the sample; the other slots (R-Studio, HD Sentinel, OCCT ...) are in the
  catalogue but have no tiles. Tools are not started with the job folder as their save folder.
- Quick find (Ctrl+K) can still reach the hidden tabs.
- The drive card says "Windows on it" (not the Windows version) and "plugged in by USB". An
  offline disk can only be judged by its partition layout, so it says "Probably has Windows"
  rather than the sample's "Windows 11 on it".
- No Refresh button on the Rescue panel (adding one would be a look-and-feel change that needs
  approval); the drives and tools lists refresh every 20 seconds and the jobs list every 30
  (every 5 while a tool is open).
- The trial banner shows when the app is on trial (app state, not part of the sample).
- The Ticket panel doesn't show the assigned technician after the subject.

## 38. Menu sticks

A card under a new "TM Rescue" heading on the Boot drive tab, after "Your USB sticks", built from
the approved Rescue screens sample (frames 2a Choose, 2b Making, 2c Done). It makes a plain TM
stick with one start-up menu (Microsoft's boot manager): "TM Rescue - <shop> (2023)" first, after
10 seconds, and "Install Windows 11 (2023)". No Ventoy, no Rufus. Not released yet; no version bump.

**What was built**

- `src/main/rescue/builds.js` (shared with the Rescue builder, section 39, which writes the
  record): Menu sticks reads the builder's record in `<library>\bootdrive.json` under `"rescue"`
  through `listForSticks()` and `resolve()`. An ISO in `<library>\Rescue` with no record, a record
  whose variant doesn't match the file name, or a size that no longer matches is listed but can't
  be chosen. `resolve()` takes only a file name and refuses links. Nothing in it writes or deletes.
  (Integration: this branch first had its own `rescue-builds.json`; it was dropped so builds are
  recorded in one place.)
- `src/main/rescue/menustick.js` (pure helpers): labels (TMRESCUE-23/TMDATA-23, -11 for 2011),
  shop name cleaned for the boot menu, partition sizes (part 1 FAT32 10 GB, more when the two ISOs
  need it, at most 32 GB; part 2 exFAT the rest), the bcdedit argument lists for both stores
  (`checkPlan()` refuses any command that doesn't start `/store <P1>:\boot\BCD` or
  `<P1>:\efi\microsoft\boot\BCD`, any letter that is the Windows drive, and any operation other than
  /create, /set, /displayorder, /default, /timeout), TM-Tools copy rule (never `Keys`, never the old
  `.tm-rescue`, never `Drivers\Storage` when fresh storage drivers are ticked), which sticks may be
  used (16 GB, all of bootStick.classify's refusals, and any stick whose TM-Jobs holds job folders
  that haven't been uploaded: that includes the TMBOOT stick), progress parsing.
- `src/main/rescue/menustick-ipc.js`: `menustick:status`, `menustick:plan`, `menustick:make`,
  `menustick:cancel`, `menustick:eject` (+ `menustick:progress` events), typed in `preload.js` as
  `window.menuStick`. Shares the Boot drive tab's job slot. The page sends a stick key, the "seen"
  value, ISO file names and ticks; main finds everything again and refuses if anything changed,
  checks `ERASE <letter>`, asks in its own window, re-reads that one disk with `sticks.ps1 -Only`,
  then runs the script. Logs hold codes and counts only.
- `src/main/rescue/menustick.ps1` (PowerShell 5.1, ASCII): `prepare` checks number, device path,
  size, USB bus, not system/boot, not read-only/offline, no reserved letter on it, then Clear-Disk
  -RemoveData -RemoveOEM, MBR, P1 FAT32 active, P2 exFAT, letters. `fill` checks the disk and both
  labels again, mounts both ISOs read-only, checks both BCD plans before copying anything, copies
  the Windows ISO's boot files, then the TM Rescue ISO's boot manager over them (never its BCD),
  edits both stores with `bcdedit /store` (GUID read from the output), runs the Windows ISO's
  `bootsect /nt60 <P1>: /mbr /force` for legacy BIOS, copies TM Rescue's boot.wim to
  `tmrescue\tmrescue.wim`, copies the rest of the Windows ISO (never `autounattend.xml`, never the
  install image), then splits install.wim with `Dism /Split-Image /FileSize:3800` (or copies it
  when under 4 GB). ISOs are dismounted in `finally`. `eject` uses Explorer's Eject verb.
- Main then writes `tm-menustick.json` on P1, and on P2: TM-Toolset, the keys only if ticked (off
  by default), TM-Tools from the TMBOOT stick (or the stick TM Toolset runs from), the
  `TM-Tools\.tm-rescue` marker, an empty TM-Jobs and the storage drivers (plain layout). Every file
  on both parts is then checked (there, a plain file, the right size).
- `slots.js`: `activate` on R-Studio, HD Sentinel and KillDisk, and `PER_STICK`, for the Done
  screen's "Licensed per stick" list.
- UI: `src/renderer/menustick-ui.js`, markup in `index.html`, styles at the end of `styles.css`
  (`.rsc-*`). Text only via textContent; no inline style.

**Tested here (Linux container, no Windows)**

- 62 new tests in `scratchpad/rescue-tests/sticks/`: helpers (labels, shop name, partition maths,
  BCD plans, the store guard, GUID parsing, Keys exclusion, progress, eligibility incl. the TMBOOT
  refusal, pending job folders, activations), builds.js, IPC (whole-app preload/handler parity,
  typed bridge, every refusal with no script run, one whole make with fake scripts checking order,
  what lands on each part, no Keys, logs without names or paths), static checks (CSP, no duplicate
  ids, no inline style/handlers, every `rsc-` class styled, ASCII .ps1, native commands under
  Continue with exit codes, nothing erased before the identity check), and menustick.ps1 against
  stub Storage/disk-image cmdlets, a stub bcdedit and a stub DISM in pwsh 7 (call order, nothing
  changed when the disk differs or a cancel is waiting, a bad store refused before anything is
  copied, `{ramdiskoptions}` allowed to exist, bcdedit/DISM failures, ISOs dismounted on every path,
  no answer file, install.wim split not copied). The script parses.
- Drivers (9), brand (29) and TM Rescue home (49) suites still pass against this branch; audit-ui
  14/14.
- Launch check: 31 tabs, 343 handlers (338 + 5), no renderer errors (one background SSL line in
  main, not from this feature). Screenshots of 2a (2023 and 2011), 2b and 2c in dark and light,
  with stubbed main replies, compared with sample shots 05-07 and 14-15.
- Found and fixed while testing: the card first used `id="msCard"`, already taken by the
  Microsoft 365 settings card (now `mstkCard`, and a test checks for duplicate ids).
- Not tested: anything on Windows. No real disk was partitioned, no ISO mounted, bcdedit, bootsect
  and DISM never ran, no stick was booted.

**Windows / bench steps**

1. On a Windows PC with TM Toolset (elevated), plug in a spare 32 GB stick and the TMBOOT stick.
   Boot drive tab: check the card lists both, the TMBOOT stick refused with its reason when it holds
   job folders not uploaded, and offered once they are uploaded.
2. Put a TM Rescue 2023 build made by the Rescue builder (section 39) in `<library>\Rescue` and a
   Windows 11 x64 ISO in the library. Make a 2023 stick. Watch Disk Management while it runs: MBR,
   P1 FAT32 active `TMRESCUE-23` (10 GB), P2 exFAT `TMDATA-23`.
3. Check Format-Volume FAT32 works on 10 GB and on a near-32 GB part 1 (bigger ISOs), and that
   letters arrive (the script only adds one when Windows hasn't).
4. After it finishes: `bcdedit /store E:\boot\BCD /enum all` and the same for
   `E:\efi\microsoft\boot\BCD`. Two entries, TM Rescue default, timeout 10, legacy menu. Check
   `bcdedit /enum` on the PC itself is unchanged.
5. Boot a UEFI PC with Secure Boot on (2023-ready firmware): the blue menu shows both entries,
   TM Rescue starts PhoenixPE from `tmrescue\tmrescue.wim` and TM Toolset opens on the TM Rescue
   home. Then choose Install Windows 11 and check Setup starts and finds `install.swm` parts.
6. Same on a legacy BIOS PC (bootsect result) and, with a 2011 stick, on a PC that shows "Secure
   Boot violation" with the 2023 one.
7. Check the boot manager from the TM Rescue ISO starts the Windows ISO's Setup entry (they may be
   different builds; if Setup won't start, use the Windows ISO's boot manager for that entry).
8. Check `{ramdiskoptions}` already present in the Windows ISO's stores (the script allows that).
9. P2: TM-Toolset runs, `TM-Tools\Keys` is absent, `.tm-rescue` is present, TM-Jobs is empty,
   storage drivers in `TM-Tools\Drivers\Storage`.
10. Press Cancel during copying (stops at the end of the file; the stick is "half made") and during
    DISM (DISM can't be interrupted; it stops after DISM finishes).
11. Press Eject the stick on English and non-English Windows (the Shell "Eject" verb name may be
    localised; if it doesn't eject, use Safely Remove Hardware).
12. A Windows ISO with only install.esd over 4 GB is refused with its message.

**Deviations from the sample**

- A Look again button in the card header (the sample has none; the list needs refreshing).
- The TMBOOT refusal adds "Upload them from TM Rescue first." and joins the activations with "and".
  It applies to any stick with job folders not uploaded, not only TMBOOT; a folder opened but
  never used (nothing recorded, nothing in it) doesn't count.
- The parts bar is drawn at a fixed split like the sample, not to scale.
- install.wim is copied whole when it is under 4 GB (no split needed).
- The boot manager comes from the TM Rescue ISO of the chosen variant; the BCD stores come from the
  Windows ISO (they hold its Setup entry) and are edited in place on the stick.
- bootsect /nt60 is run so legacy BIOS PCs start the stick; if it is missing or fails the stick
  still works on UEFI and the result says so.
- The activation checklist only shows tools that were copied and found.
- An extra `menustick:plan` channel works out the part sizes while choosing.
- DISM runs through Start-Process with its exit code checked, so progress can follow the .swm
  sizes; Cancel can't stop DISM itself.
- "16 GB" is taken as 15,000,000,000 bytes (what 16 GB sticks report).
- Windows 11 x64 ISOs only.

**Review fixes (after the first review)**

- BCD sizes: bcdedit grows `boot\BCD` and `efi\microsoft\boot\BCD` (registry hives grow in 4 KB
  blocks), so the final size check would have failed on a real stick. `fill` now records both
  stores' sizes again after editing them (`Update-Recorded`). Stub test: the fake bcdedit appends
  4 KB to each store and the make still passes the check.
- A part with no drive letter: a TM stick (TMBOOT label, Ventoy, a TMRESCUE/TMDATA label, or a
  lettered part holding TM-Tools or TM-Jobs) with a part that has no letter, or a stick where no
  part has a letter, is now refused ("part of this stick has no drive letter ... give that part a
  letter in Disk Management, then press Look again"). Ventoy's own VTOYEFI part (32 MiB) without a
  letter is allowed when its data part has one. Other sticks with a hidden part (for example a
  Rufus installer's small UEFI:NTFS part) are still offered: refusing every stick with a hidden
  part would block common installer sticks. bootStick.classify already refused a Ventoy stick
  whose data part has no letter.
- An offered TMBOOT stick (every job uploaded) keeps the "Your TMBOOT stick" tag, and a stick with
  per-stick tools on it is tagged "Has tool activations". The row, the confirm step and main's own
  Erase question now say "This is your TMBOOT stick. Erasing it also removes Ventoy and this
  stick's tool activations (R-Studio and HD Sentinel)."
- Licence wording: TM-Tools copies each tool folder whole (only `Keys`, the marker and, when
  ticked, `Drivers\Storage` are left out), so a licence a portable tool keeps in its own folder
  comes across. The text no longer says no licences are copied: "TM-Tools\Keys is not copied. A
  tool that keeps its licence in its own folder may bring it with it, so check each one on the new
  stick." The Done screen's list is now headed "Licensed per stick". **Owner decision:** if you
  want those files left out, list each tool's licence file names (HD Sentinel, KillDisk, R-Studio)
  and they can be skipped like `Keys`.
- Job folders: the 500-folder cap is gone; every job folder is checked. More than 5,000 job folders
  counts as "can't be read safely" (refused).
- ISOs: the fill script now says on stderr which ISOs it mounted itself (`ms|mounted|win`,
  `ms|mounted|rescue`). If it times out or is killed, main dismounts only those, never an ISO the
  technician already had open.
- Text: "The installer's biggest file is split into parts under 4 GB when it's too big for FAT32."
- Tests: 10 more (72 in the folder). Screenshot `shot-2a-choose-tmboot.png` (offered TMBOOT stick
  with its warning) in `scratchpad/rescue-tests/sticks/shots-review/`.

**More Windows / bench steps (review fixes)**

13. After making a stick, compare `boot\BCD` and `efi\microsoft\boot\BCD` sizes on the stick with
    the ISO's: if they grew, the Check step must still pass. If it fails on a BCD file, report it.
14. Make a menu stick, then remove TMDATA's letter in Disk Management and press Look again: the
    stick must be refused with the "no drive letter" reason. Give the letter back: offered again
    (if TM-Jobs is empty or uploaded).
15. With every job uploaded on the TMBOOT stick, check its row says "Your TMBOOT stick" and the
    Ventoy and activation warning, and that main's Erase window repeats it.
16. Open the Windows ISO in Explorer, start a make and kill `powershell.exe` during the copy (Task
    Manager): the ISO you opened stays mounted; the TM Rescue ISO is dismounted.
17. Check where HD Sentinel, KillDisk and R-Studio portable keep their registration, for the owner
    decision above.

**Integration review fixes: the TM Rescue ISO's checksum**

- Before anything is erased, main now reads the chosen TM Rescue ISO once (streamed, 4 MB at a
  time) and compares its SHA-256 with the one the builder recorded in `bootdrive.json` under
  `"rescue"` (`builds.checkIso()`). This happens after the cheap checks and before main's own
  Erase question, the last `sticks.ps1 -Only` disk check and `menustick.ps1 prepare`. While it
  runs the progress line reads "Checking the TM Rescue ISO is the one that was built: x GB of y
  GB" (the step list shows every step as not started; see the second review below), and Cancel
  stops it ("Cancelled. Nothing was
  changed."). A mismatch is refused with "TM-Rescue-….iso has changed since it was built (its
  checksum doesn't match the one recorded then), so it was not used. Build TM Rescue again on the
  TM Rescue card, then choose the new build. Nothing on the stick was changed." The log records
  `rescue-check failed <code>` only.
- A record with no checksum (the builder always writes one, so only a hand-edited
  `bootdrive.json`) is now listed but can't be chosen: "Its record has no checksum, so TM Toolset
  can't check it is the ISO that was built. Build it again." When make is refused because the
  chosen ISO can't be used, the error now gives the same reason the list shows.
- The Make screen (Ventoy, and Copy to sticks on the TM Rescue card, which opens it) does the same
  check before the stick is touched (Ventoy erases first), see section 39. Its copy step already
  compared the copied file with the record before moving it into place; that stays.
- Tests: 7 more in `scratchpad/rescue-tests/integ/sticks/` (81): `checkIso` (several 4 MB chunks,
  wrong checksum, wrong size, no checksum, unreadable file, cancel between chunks), make refused
  with no question asked and no script run, the no-checksum record, Cancel during the check, and
  the source order (check before the question, the disk check and prepare). The fake ISOs in the
  IPC tests now carry their real SHA-256.

18. Make a menu stick from a good build: the progress line shows the checking text with GB
    counts for a few seconds before main's Erase window appears.
19. Change one byte of a copy of a TM Rescue ISO in `<library>\Rescue` (keep the size, for example
    with a hex editor on a copy you then rename back): Make must refuse with the "has changed since
    it was built" message, before the Erase window, and the stick must be untouched.
20. Press Cancel while it is checking: "Cancelled. Nothing was changed."

**Integration review 2: the ISO checked again when it is copied, and the step list**

- *Checked again at copy time.* Main's check runs before the Erase window, which can stay open for
  minutes, and the fill script then mounted the ISO again by its path, so the bytes checked were
  not shown to be the bytes copied. `menustick.ps1 -Mode fill` is now given the recorded checksum
  (`rescueSha256` in the job) and, straight after mounting the TM Rescue ISO and before copying
  anything from it, hashes the ISO file (`Assert-RescueHash`, SHA-256, 4 MB at a time, Cancel
  checked each time). Windows keeps a mounted ISO open, so it can't be changed or replaced until
  it is dismounted: what was hashed is what the boot files and `boot.wim` come from. A missing or
  malformed checksum, or one that doesn't match, stops it with nothing copied: "The TM Rescue ISO
  changed after it was checked (its checksum no longer matches the one recorded when it was
  built), so it was not copied. The stick was erased but nothing was copied to it. Build TM
  Rescue again on the TM Rescue card, then make the stick again." Both ISOs are dismounted as
  before. Progress goes to stderr as `ms|isocheck|<done>|<total>`; main shows "Checking the TM
  Rescue ISO again before copying it: x GB of y GB" with Erase done and the other steps not
  started. Main's first check stays, so a damaged ISO still never costs an erase; the cost is a
  second read of the TM Rescue ISO (about 1 to 2 GB) during the make.
- *Step list while checking.* Pressing Make marked "Erase and partition" as in progress (screen
  readers heard "In progress: Erase and partition") all through the first check and the Erase
  window, before anything had been touched. The page now starts with every step "Not started",
  and main's checking messages carry the same all-waiting step list. "Erase and partition" turns
  to in progress only when the prepare script starts.
- Tests: 6 more in `scratchpad/rescue-tests/integ/sticks/` (87): the fill stub hashes after the
  mount and before the first copy and reads the whole file; an ISO replaced after main's check is
  refused with nothing on part 1, no bcdedit and both ISOs dismounted; a missing or malformed
  checksum is refused (upper-case hex still matches); Cancel during the hash copies nothing; the
  fill job carries `rescueSha256` (prepare's doesn't) and main turns `ms|isocheck` lines into the
  "again" text; every checking message has all steps waiting; the page's start-up step list has
  no step in progress. None of the PowerShell has run on Windows.

21. Make a menu stick from a good build: after "Erasing the stick", the progress line shows
    "Checking the TM Rescue ISO again before copying it" with GB counts, then "Copying the boot
    menu". Note how long the second check takes on your library.
22. Start a make and, while the fill script is copying (the ISO is mounted), try to rename or
    overwrite the TM Rescue ISO in `<library>\Rescue` from Explorer: Windows must refuse ("open
    in System"). If it is allowed, report it: the second check would then not cover the copy.
23. Press Make and watch the step list before the Erase window appears: no step may show as in
    progress until you press Erase.

## 39. Rescue builder

The "TM Rescue" card on the Boot drive tab (frames 1a to 1d of the approved sample). It builds
our own start-up stick system from a Windows ISO in the library and PhoenixPE, adds the ISOs to
the library, and puts one on Ventoy sticks. Not released yet; no version bump.

**Prepare is switched off until the first hand build.** The PhoenixPE settings (which
`script.project` keys to change, where the ISO and `BuildLog.log` land, the start-up hook, the
SAN policy) were not guessed. They live in `src/main/rescue/phoenixpe-profile.json`, shipped
with `"proven": false` and empty settings. While it is unproven, the card shows every check but
the Prepare button is replaced by "Waiting for the first hand build. Do bench sessions 2 to 4 and
send the results; then a Prepare the build folder button appears here." Main refuses
`rescueBuild:prepare` as well.

**What was built**

- Card (`src/renderer/bootdrive-rescue-ui.js`, markup in `index.html` after Your USB sticks,
  styles in the "TM Rescue builder" block of `styles.css`). Hidden inside TM Rescue (WinPE).
- 1a checks (`builder.readiness`): Windows ISO from the library (Windows 11 x64 only,
  26300.9457 recommended first, others behind "Use a different ISO…"); PhoenixPE pinned to
  2026.10.25 (`PhoenixPE-2026.10.25-x64.7z`, SHA-256 `80586a7f…4d30ce`, 272,808,510 bytes);
  unpacker (Windows `tar.exe` first, then 7-Zip 23 or newer); internet (a HEAD to github.com);
  about 25 GB free (`C:\TM-Rescue-Build`, or the library's drive when C: is short and the library
  is on this PC, never a stick); Hyper-V (read only, `builder-host.ps1 -Action hyperv`);
  certificate (Both, 2023, 2011); tool slots from `slots.js` (presence on the TM stick only,
  "Get it from the maker" opens the maker's page); the keys line. Check again re-reads them.
- 1b pipeline (`builder.runPipeline`, `builder.IMPL`): download over https only (every redirect
  checked) and verify size + SHA-256, fail closed; unpack (archive listed first, any entry that
  would land outside the folder is refused); copy the Windows files from the ISO
  (`source.ps1`: mounted read-only, robocopy under Continue judged by `$LASTEXITCODE`, always
  dismounted); settings (only with a proven profile); extras (`TM-Menu.cmd`, `TM-Startup.cmd`,
  the library's storage drivers; copied into PhoenixPE only where a proven profile says);
  `PEBakeryLauncher.exe --baseDir <folder>` started detached; watch for the ISO (new, 100 MB or
  more, the same size three looks running) and, when the profile names it, the log. Without a
  known log the line reads "Building… N min so far". Cancel stops only a PEBakery whose program
  is inside our PhoenixPE folder (checked again in the script before `taskkill`), dismounts, and
  keeps the build folder.
- 1c: each ISO is hashed and copied to `<library>\Rescue\TM-Rescue-<yyyy-mm>-<2023|2011>.iso`
  (a second build that month gets `2026-12b`), never over an existing file, and recorded in
  `bootdrive.json` under `"rescue"` (`src/main/rescue/builds.js`). Recent builds with Mark as
  passed (saved). Nothing is removed by itself: with more than three builds, Remove… appears on
  the ones that may go (never the newest bench-passed) and needs `REMOVE <yyyy-mm>` typed.
- Copy to sticks opens the Make screen with a "TM Rescue" row ticked. Main picks the 2023 ISO of
  the newest bench-passed build (else the newest) and copies it to `TM-Boot\Rescue` on the stick
  as `00-<library name>`. `ventoy.json` then gets `VTOY_DEFAULT_IMAGE`, `VTOY_MENU_TIMEOUT` 10,
  `VTOY_DEFAULT_MENU_MODE` 0, `VTOY_SECONDARY_TIMEOUT` 5 and the alias
  "TM Rescue <yyyy-mm> - <brand> (2023)" listed first; the theme adds a Rescue class and tip. Without a
  Rescue ISO on the stick, `ventoy.json` is byte-for-byte what it was.
- 1d: the step list shows where it stopped; the message names the step; Open the build log (only
  when the profile says where it is); Add the log to Feedback & Fixes (last 40 lines, user names
  in paths masked, nothing sent anywhere); Try again.
- 11 `rescueBuild:*` channels (`src/main/rescue/builder-ipc.js`, typed in `preload.js` as
  `window.rescueBuild`). The page sends an ISO file name, a certificate and build names only; no
  path is sent to it. Logs hold step names, outcomes and counts.

**Tested here (Linux container, no Windows)**

- 74 new tests in the scratchpad: the pin and fail-closed download/verify (wrong hash, oversize,
  refused answer, cached copy, link in the build folder); unpacker order and 7-Zip version
  parsing; space and build-folder choice; ISO choice; profile gating (shipped profile, bad
  profiles, unsafe paths); INI editing; pipeline order, failure, cancel (stub spawn, only our
  PEBakery stopped, dismount, folder kept); unpack zip-slip refusal and tar-to-7-Zip fallback;
  source always dismounts; extras files (ASCII, CRLF, no PhoenixPE writes while unproven); the
  build watch with a stub PEBakery and a sparse 200 MB ISO; ISO naming, recording, Mark as
  passed, removal rules, which ISO goes on sticks; `ventoy.json` and theme keys with and without
  a Rescue ISO (byte-identical to the base branch without); IPC (parity for the whole app,
  WinPE refusal, Prepare refused while unproven, typed phrase, newest bench-passed kept, nothing
  logged with a path); static checks (CSP, no inline styles or handlers, textContent only, URLs
  through `openUrl`, guardrails).
- Both .ps1 files parse; under pwsh 7 on Linux they fail safely (no CIM: Hyper-V "unknown",
  find/stop refuse).
- Drivers, brand and Rescue home suites still pass (one old source-text check in my copy of the
  drivers suite was widened to allow the new `rescue:` option); audit-ui 14/14.
- Launch check: 31 tabs, 349 handlers (338 + 11), no renderer errors, the usual SSL -202 line.
- Screenshots of 1a (as shipped and with a proven profile), 1b, 1c, 1d, light theme, narrow
  window, compared with sample shots 01 to 04.
- Not tested: anything on Windows; the real download, tar or 7-Zip on the real archive,
  mounting, PEBakery, the build, the stick copy, booting.

**Bench steps**

1. Sessions 2 to 4: build PhoenixPE 2026.10.25 by hand from Windows 11 26H2 (26300.9457), once
   with the 2023 certificate and once with 2011. Send: which `script.project` keys and interface
   fields change (source folder, certificate, anything else set), the folder and name of the ISO
   it writes, where `BuildLog.log` lands with a few lines of progress and of a failure, where a
   start-up command can be hooked in, and the SAN policy it uses. These go in
   `phoenixpe-profile.json`, which is then marked proven.
2. Boot drive tab on Windows: the card shows real answers. Hyper-V matches Windows Features; tar
   and 7-Zip are found; space shows C:; Check again works offline and online.
3. Plug in the TMBOOT stick: tool slots show Found and Missing correctly; Get it from the maker
   opens the browser.
4. With a proven profile: Prepare. The download must match the pin. Note whether Windows' tar
   unpacks the .7z (it is tried first); if not, 7-Zip must take over by itself.
5. The ISO is mounted read-only and gone from Explorer after the copy; `Source\sources\boot.wim`
   is there.
6. PEBakery opens on its own. Show PEBakery brings it forward. Press Build; the live line counts
   scripts. Cancel with a second, unrelated PEBakery open: only ours closes; the build folder
   stays.
7. Both certificates: after the 2011 ISO, the card asks you to close PEBakery, then opens it again
   for 2023.
8. Both ISOs appear in `<library>\Rescue` and in `bootdrive.json` under `rescue`. Mark as passed
   survives a restart of TM Toolset.
9. Copy to sticks: the Make screen has TM Rescue ticked. On the stick: `TM-Boot\Rescue\00-…`.
   Boot a real PC: TM Rescue is first, starts by itself after 10 seconds plus 5. Try the 2023
   ISO on a PC with the 2023 certificate and the 2011 ISO on an older one.
10. Make a stick with no Rescue build in the library: `ventoy.json` is the same as before.
11. Force a failure (for example an ISO without `install.wim`): frame 1d names the step; Open the
    build log; Add the log to Feedback & Fixes and check the note has no user name in it.
12. With four or more builds: Remove… asks for `REMOVE <yyyy-mm>`; the newest bench-passed build
    has no Remove….
13. Inside TM Rescue: the card is not shown.

**Deviations from the sample and the task, with reasons**

- Prepare is replaced by the waiting note until the profile is proven (no guessed settings), and
  the settings step only appears in the list with a proven profile.
- Test in Hyper-V is left out (not in this task). The Hyper-V row only reports; "Passed VM" can
  appear in the table but nothing sets it yet.
- Recent builds also show on 1a, so Mark as passed is reachable after a restart. 1a has a Check
  again button.
- The unpacker row says "7-Zip" when 7-Zip 23+ is found, else "Unpacking" with Untested (tar
  only) or Missing.
- A second build in a month gets a letter (`TM-Rescue-2026-12b-2023.iso`) rather than replacing
  the first.
- Both: 2011 is built first, then 2023, with a "Close PEBakery" step between (PEBakery reads its
  settings when it starts).
- Ventoy sticks get one ISO (the 2023 one, from the newest bench-passed build, else the newest).
  It is named `00-…` so it sorts first, because `image_list` would hide every other ISO.
  `VTOY_DEFAULT_MENU_MODE` 0 (list view, Ventoy's own default) is also written, so the menu
  always opens as a list. The alias uses the brand from Branding.
- Copy to sticks opens the Make screen and also sends a `tm-rescue-copy` event; the Menu sticks
  card (section 38) lists the ISOs again when it gets it.
- The time on the live line is the time since Prepare, not since the step started.
- The ISO is dismounted after the copy even if it was mounted before the build started.
- Integrated: builds are recorded only in `bootdrive.json` under `"rescue"`. `builds.js` adds
  `listForSticks()` and `resolve()` for Menu sticks (section 38) on top of the same record, and
  `slots.js` keeps both sections' additions.

**Review fixes (second round)**

- *A cut-short ISO could pass as finished.* The build step no longer takes the ISO on size
  alone. It must have stopped growing and pass an exclusive open (nothing, such as oscdimg,
  still holding it) while PEBakery is still running. After that, either the profile's new
  optional `logDone` pattern must be in a log written during this build, or PEBakery must have
  been closed (two looks in a row). Until then the card says "The ISO looks finished. Close
  PEBakery, and TM Toolset checks the ISO and carries on." If PEBakery closes while the ISO is
  still growing or still held: "PEBakery was closed before the ISO was finished, so it was not
  used." Moving the ISO to `Out` is a rename only, tried six times. The copy fallback is gone,
  and a rename that keeps failing ends the step with a plain message.
- *Storage drivers would never load.* `TM-Startup.cmd` now reads
  `for /r "%STICK%\TM-Tools\Drivers"`. The root folder of FOR /R is read before delayed
  expansion, so `!STICK!` there searched a folder literally named `!STICK!`.
- *Nothing wrote `TM-Tools\.tm-rescue`.* Make now writes it when TM Rescue goes on a stick,
  and refuses links first (plainOrMissing on `TM-Tools` and the marker before anything is
  written). Both scripts also accept a drive that has `TM-Toolset\TM Toolset.exe` when no drive
  has the marker, so older sticks still start TM Toolset. The Menu sticks card
  (section 38, `menustick-ipc.js`) writes the same marker with the same name (`slots.MARKER`).
- *Stick mode put every build in the Ventoy menu.* When TM Toolset runs from a USB stick, its
  library is that stick's `TM-Boot`, which Ventoy searches. The card now shows "Not ready yet"
  with the reason, Prepare is refused, and the library step refuses too. Builds are made with TM
  Toolset running from the PC.
- *Half-added builds.* If a copy into the library fails, is cancelled, or the record can't be
  written, the ISOs this job already copied are taken out again, so nothing hidden is left using
  up the month's name. `TM-Rescue-*.iso.tmcopy` files left in `<library>\Rescue` by a cut-short
  copy are tidied before the next copy.
- *Two identical TM Rescue entries on a stick.* The alias now carries the month ("TM Rescue
  2026-12 - Technical Merritt (2023)"). When Make puts a newer TM Rescue on a stick, it takes off
  the older `00-TM-Rescue-*.iso` files it recorded putting there (plain files only; anything
  else is left). The done text says "The older TM Rescue on the stick was taken off."
- *The library could have changed during the build.* Before the library step, the library is
  looked up again. It must be the same folder, reachable, a plain folder and not in stick mode.
  Otherwise: "The installer library can't be reached any more … They are still in the build
  folder." Only the `Rescue` folder is made (never recursively), so a missing library is never
  re-created on whatever drive now has its letter.
- *The ISO step stayed "in progress" after a failure.* When a step fails or is cancelled, any
  other step still marked in progress goes back to waiting.
- *Double Prepare.* Prepare claims a flag before its first await, so a second call is refused
  while the first is still checking. The flag is cleared on every outcome.
- *Open the build log from an elevated process.* The profile's `log` must end in `.log`,
  `.txt`, `.htm` or `.html`. `openLog` checks this again.
- Extra, found while testing: when the free space on C: couldn't be read, the space row showed
  "0 GB free · Too little" (`Number(null)` is 0). It now shows "Not known", as the row was meant
  to.
- Tests: 21 new (`review2.test.js`), 95 in total for this feature, all passing. One existing
  build-watch test was changed: PEBakery now stays open until the ISO looks finished and is then
  closed. Drivers 9/9, brand 29/29, audit-ui 14/14. Launch check: 31 tabs, 349 handlers, no
  renderer errors, the usual SSL -202 line. Card screenshots retaken with no renderer errors.
  None of the .cmd text could be run here (no cmd.exe), and the exclusive open (`UV_FS_O_EXLOCK`)
  only works on Windows.

**Bench steps for the review fixes**

14. During a build, once the ISO has started growing, close PEBakery (or end it in Task
    Manager). The card must say "PEBakery was closed before the ISO was finished", and nothing
    may appear in `<library>\Rescue`.
15. Let a build finish without closing PEBakery. The card must ask you to close PEBakery and
    only carry on after you do. While oscdimg is still writing, the exclusive open must fail:
    the card keeps "Making the ISO…" and never moves to "Finished" early.
16. Boot TM Rescue on a PC with Intel VMD or AMD RAID turned on, from a stick with
    `TM-Tools\Drivers\Storage`. Run `drvload` by hand from `TM-Startup.cmd`'s line, or check
    that the internal disk shows in TM Toolset's Drives tab. Also check that `TM-Startup.cmd`
    finds the stick on a Ventoy stick made by Make (marker written) and on an older stick with
    only `TM-Toolset\TM Toolset.exe`.
17. Copy to sticks twice, a month apart (or with a `b` build). The Ventoy menu shows one TM
    Rescue entry, with the month, and the older `00-…` file is gone from `TM-Boot\Rescue`.
18. Run TM Toolset from its stick: the TM Rescue card shows "Not ready yet" with the stick
    reason, and Prepare stays off.
19. Unplug the library's USB drive during a build, before it finishes. The library step must
    fail with "can't be reached any more", and nothing may be written to the drive that takes
    the letter.

**Integration review fixes**

- *TM Rescue's checksum on the Make screen.* When TM Rescue is ticked, main hashes the picked
  ISO against the builder's record before it asks to erase, runs Ventoy or writes anything
  (since the second review, after the quick checks on the stick; see below) ("Checking the TM Rescue ISO is the one that was built · x GB of y GB" on the
  progress line; Cancel stops it). A mismatch or a record with no checksum is refused with what
  to do ("Build TM Rescue again on the TM Rescue card…"), and nothing on the stick is changed.
  The copy step still checks the copied file against the same record. Same check as Menu
  sticks (section 38).
- *7-Zip listing for the zip-slip check.* The PhoenixPE archive was listed with `7z l -ba -slt`
  and every `Path = ` line was taken as an entry. 7-Zip's full `-slt` listing starts with a
  header block (`--`, then `Path = <the archive itself>`, `Type = 7z` …), then a line of dashes,
  then one block per entry; an absolute archive path in the header would have made the check
  refuse a good archive. It now lists with `7z l -slt` (no `-ba`, which drops the header and the
  dashes, so the two can't be told apart for certain) and `sltNames()` takes only the blocks
  after the dashes. Anything else is refused and nothing is unpacked: no `--` header, no line of
  dashes or a second one, a header that isn't a 7z archive, a line in an entry that isn't
  `Key = value`, or an entry without exactly one `Path` line. The real output of 7-Zip 23.01
  (installed here) was used for the test fixtures: a good archive, the `-ba` form, and an
  archive with a `../../Windows/evil.dll` entry (renamed in with `7z rn`), plus a Windows-form
  listing (CRLF, `C:\` path in the header) built from the same format. The tar listing is
  unchanged.
- *Which drive TM Rescue takes as the TM stick.* `TM-Startup.cmd` used the first drive (C:
  first) with `TM-Tools\.tm-rescue`, else with `TM-Toolset\TM Toolset.exe`, then ran `drvload`
  on its drivers and started TM Toolset from it, so a file planted on a customer's drive could
  get code run. `findStickLines()` (used by `TM-Startup.cmd` and by the menu, at start and on R)
  now picks, stopping at the first drive found:
  1. the drive Windows PE started from, when it records one: `wpeutil UpdateBootInfo`, then
     `reg query HKLM\SYSTEM\CurrentControlSet\Control /v PEBootRamdiskSourceDrive` (Microsoft
     Learn, "Wpeutil command-line options": "the best way to determine where Windows PE booted
     from is to first check for PEBootRamdiskSourceDrive … If it's not present, scan the drives …
     and look for some kind of tag file"); only its first letter is used, with the marker, else
     with TM Toolset on it;
  2. a drive with the marker and one of the labels TM sticks get, read from `vol X:` with
     `findstr /i /l /e`: `TMDATA-23` and `TMDATA-11` (a menu stick's data part; a menu stick
     starts from part 1, `TMRESCUE-xx`, so rule 1 doesn't find TM-Tools there), `TMBOOT` (the
     shop's own stick) and `Ventoy` (what Ventoy2Disk names the sticks Make makes; Make does not
     set a label);
  3. a labelled drive with TM Toolset on it (an older stick without the marker);
  4. only when no labelled drive was found, the marker alone, then TM Toolset alone.
  Drives are looked at D: to Z: first and C: last; X: never. Which rule picked the drive (and the
  boot drive value) is appended to `X:\TM-Startup.log`, TM Rescue's RAM drive, never the stick.
  The label is matched at the end of the `vol` line (`Volume in drive E is TMBOOT` in English).
  That is not true of every language (corrected in the second review): Japanese Windows PE, for
  one, prints the label in the middle of the line, followed by a closing word, so rules 2 and 3
  never match there and the stick is found by rule 1 or else rule 4 (the marker alone), which a
  planted file can also meet; the log line shows "marker only, no labelled drive" when that
  happens. TM Rescue is built here from en-GB Windows, so the risk is low; bench step 22 checks
  the `vol` output. A customer drive whose label ends in " TMBOOT" and holds a planted marker
  would still pass rule 2 (the limit of what cmd.exe can check). Rule 4 is the old behaviour,
  kept so an unlabelled stick still works.
- Tests: 25 more in `scratchpad/rescue-tests/integ/builder/` (123): `slt.test.js` (8: real
  listings, Windows form, evil entries, every malformed form, unpack with 7-Zip lists without
  `-ba`, extracts a good archive, refuses a `../` entry and never extracts a malformed listing),
  `stickfind.test.js` (15: the labels against `menustick.labels`, rule 1's registry lines, rules
  2 and 3 need both, the order, D:–Z: then C:, the X:\ log, both scripts and R use the same
  lines before anything runs from the stick, and a model of the generated lines run against
  drive layouts: menu stick vs planted C: and D:, boot drive first, labelled beats unlabelled,
  marker alone only without a labelled drive, stick on C: when it is the only drive, nothing
  found) and `rescue-hash.test.js` (2). Two existing checks were updated for the new lines
  (`review2.test.js` F3) and for the 7-Zip listing form (`pipeline.test.js`). cmd.exe can't run
  here: none of the .cmd text has been run.

**Bench steps for the integration review fixes**

20. Boot a menu stick (UEFI and legacy BIOS) and a Ventoy stick made by Make. In TM Rescue open a
    command prompt and run `type X:\TM-Startup.log`. Note the rule and the boot drive value on
    each. Run `wpeutil UpdateBootInfo` and `reg query HKLM\SYSTEM\CurrentControlSet\Control /v
    PEBootRamdiskSourceDrive` and `/v PEBootType` by hand and note what they show (a menu stick
    should give part 1's letter; on Ventoy the value may be missing or the ISO's drive).
21. On a PC with a second internal drive, put a `TM-Tools\.tm-rescue` and a
    `TM-Toolset\TM Toolset.exe` (any small program renamed) on C: and on that drive, then boot the
    TM stick: TM Toolset must start from the stick, and the log must name the stick with "label
    and marker" or "boot drive …".
22. Run `vol` on the stick's letters in TM Rescue (English and, if you have one, a non-English
    build): the label must be the last thing on the first line. If it isn't (Japanese puts it
    mid-line), rule 2 never matches and the log shows "marker only"; report the `vol` output and
    the language.
23. Rename a stick's label to something else (for example `KINGSTON`) and boot it: the log must
    show "marker only, no labelled drive" and TM Toolset still starts.
24. In the menu (wait for it, or close TM Toolset), press R: the log gets a second line.
25. Prepare on Windows with 7-Zip only (no tar, or tar failing): the unpack step must use 7-Zip
    and not stop with "not in the expected form". If it does, send the first 30 lines of
    `7z l -slt PhoenixPE-2026.10.25-x64.7z`.
26. Copy to sticks with a TM Rescue ISO changed by one byte: the Make screen must refuse before
    the Erase window (or before anything is written on an update) with "has changed since it was
    built".

**Integration review 2 (section 39 side)**

- *Make screen: quick checks before the ISO is read.* The TM Rescue hash ran before the checks on
  the stick, so a mistyped ERASE phrase, a stick that was unplugged or replugged (its "seen" value
  changed), one no longer offered, or too much chosen for the stick each cost a full read of the
  ISO before the error appeared, and again after fixing it. Main now looks up the stick and checks
  it is plugged in, offered and unchanged, the typed phrase and the room on the stick first, then
  hashes the ISO, then asks to erase (or asks about keys on an update), runs Ventoy and copies.
  The copy step still checks the copied file against the same record. The room check moved from
  after the Erase window to before it, so that mistake is also reported without asking first.
- *Make screen: builds without a checksum.* `pickForSticks()` (used by the Boot drive list and
  by Make) now skips a build whose record has no valid SHA-256, so the Make screen never offers a
  build that Make would refuse; it picks the next usable one by the same rule (2023 first,
  bench-passed first), or shows no TM Rescue build. With none usable, Make says "There is no TM
  Rescue build in the library that can go on a stick yet. Build one on the TM Rescue card first,
  or untick TM Rescue." A build whose checksum doesn't match can only be found by reading the
  whole ISO, so it is still offered and Make refuses it with the reason and what to do; it does
  not quietly use an older build instead.
- *7-Zip and tar listings cut short.* The listing for the zip-slip check was kept up to about
  8 MB and anything after was dropped without a sign. A cut that fell on a line boundary left a
  listing that still parsed, so later entries were never checked (shown with a cut just before a
  `../` entry). `runProg()` now says `truncated: true` when it drops output, the listing step is
  allowed up to 64 MB (other programs keep 8 MB), and a truncated listing, from 7-Zip or tar, is
  refused and nothing is unpacked ("…'s list of the archive was too long to check"). The archive is
  still pinned by SHA-256 when it is downloaded.
- Tests: 7 more in `scratchpad/rescue-tests/integ/builder/` (130): `runProg` drops output past
  the cap and says so (maxOut is not passed to spawn); a 64 MB 7-Zip listing cut on a blank line
  before a `../` entry parses on its own but is refused before extracting; the same for tar; the
  listing uses the bigger cap and checks `truncated` first (source); `pickForSticks` skips records
  without a checksum. `rescue-hash.test.js` now checks the quick checks come before the hash and
  that the Boot drive list uses the same pick; `builds.test.js` gives its fake builds a checksum.
  The `vol` wording in this section was corrected (no code change); `stickfind.test.js` checks the
  notes no longer claim it works in every language and still match the code's end-of-line match.

27. On the Make screen with TM Rescue ticked, type the ERASE phrase wrongly and press Make: the
    error must appear straight away, without the "Checking the TM Rescue ISO" line first.
28. Remove the `sha256` from the newest TM Rescue record in a copy of `bootdrive.json` (on a test
    library): the Make screen must offer the next build instead, or no TM Rescue build when there
    is none.

### 39z. Release 0.93.0

0.93.0 ships sections 37 to 39 (TM Rescue home, Menu sticks, Rescue builder) from `integ/rescue`
(4c4898e). Tested in the Linux container only: home 73, sticks 87 and builder 130 tests pass, plus
the drivers, brand and audit-ui suites; the app launches with 31 tabs (32 in TM Rescue mode) and no
renderer errors. Nothing has run on Windows, in WinPE or on a real stick. The Rescue home only
appears inside TM Rescue, and the builder's Prepare stays off until the PhoenixPE profile is proven
at the bench, so the part a technician can use straight away on Windows is Menu sticks, which
needs a TM Rescue build in the library first. Bench steps are in sections 37, 38 and 39.

## 40. Syncro agent install: the customer's policy folder (0.93.1)

**What was wrong.** The "account-wide" installer link from Syncro's Agent
Installer Utility is not neutral. Its token decodes to
`<customer>-<time>-<n>-<folder>`: a default customer and policy folder (in our
account, a real customer set when the utility was first used). Run with no
arguments it enrols that customer. TM Toolset passed only `--customerid`, so
the installer kept the default customer's folder: installs either failed
(exit code 7) or landed on the default customer. Syncro's own generic script
also passes only `--customerid`, so it has the same problem. The safety check
only recognised per-customer tokens with a `v1-` prefix, so it treated this
link as neutral.

**Fix.**
- Every run now passes `--customerid <id> --folderid <folder> --console`, the
  form Syncro documents for a per-organisation silent install. The folder is
  the customer's top-level policy folder from `GET /policy_folders?customer_id=`
  (`syncro.agentFolder`). No folder (not found, more than one top-level folder,
  or the token lacks permission) means no install and no download, with a plain
  message. The installed-name check and the Syncro after-check are unchanged.
- `linkDefaultCustomer()` reads the link's default customer. A wrong-customer
  result on that customer says the installer ignored the customer it was given,
  and the mismatch message now gives Syncro's move steps (Assets & RMM, Bulk
  Actions, Change Customer…).
- On a failed run, the last lines of Syncro's own log files written during the
  run (ProgramData\Syncro, ProgramData\Syncro\logs, and Syncro-named files in
  temp) are shown in the dialog only. Never logged or saved.
- Download installer: the exe is now `Do not open - used by the .cmd\syncro-installer.exe`
  (a loose `SyncroSetup-account.exe` from older versions is deleted), the .cmd
  is named after the ticket (`Install Syncro agent - ticket <n>.cmd`), passes
  `--folderid` and prints the installer's exit code.
- "Old Syncro agent" wording now says "an earlier Syncro agent install", since
  the files are usually from an earlier attempt on the same PC.

**Still needs the owner / a real PC.**
1. Confirm which id `--folderid` takes: in Syncro open any customer, +New, RMM
   Agent Installer, choose Command Line, and read the
   `--customerid … --folderid …` line at the bottom. That folder id should
   match the customer's top-level policy folder. If it does not, tell the
   developer what it matches.
2. The API token may need a permission to list policy folders. If Install
   agent says Syncro would not list them, tick it in Admin, API Tokens.
3. The exact JSON shape of `GET /policy_folders` was not confirmed (the API docs
   site is a JS app). The parser accepts `policy_folders`, `data`, `folders` or
   a bare array, and needs `id` and `parent_id`. Check one real reply.
4. Install on a spare PC for a test customer and check the asset lands on that
   customer and folder. If the installer still exits with an error, the dialog
   now shows Syncro's log lines: send them to the developer.
5. The laptop that went to the default customer earlier is now under the
   right customer in Syncro. No action needed unless it shows again.

### 40z. Release 0.93.1
Fix release: Syncro agent install passes the customer's policy folder
(`--folderid`), refuses when it cannot be found, shows Syncro's log lines on
failure, and Download installer keeps the installer in a "Do not open" folder
with a ticket-named .cmd. See §40 for the bench checks still needed.

## 41. Scam recovery (engine, checks, screen and library wired in; fixes switched off; 0.94.0)

Branch `feat/scam`, merged for 0.94.0 on `integ/0940`. **Wired into the app.**
- The "Scam recovery" tab (under Diagnose), its IPC channels, the preload
  entries, the library, the safe phrase cards and the report PDF are in. See
  41h for what is wired and 41i for the bench list before fixes are turned on.
- **Every fix is switched off** by `src/main/scam/release-flags.js`
  (`FIXES_ENABLED: false`). Turning that to `true` turns on every fix row,
  but only after 41i. Two things need engine work as well, not just the flag:
  Disconnect from the internet has no engine call yet, and the Make safe
  "Stop now" button needs a job first (41d.9, 41e).
- Second-review items N5-N9 were checked by hand after the fix stage: N2, N3
  and N5 were already covered; N6-N9 fixed in 58e617c.

**Nothing here has run on Windows.** Every PowerShell script was parsed, and
run under PowerShell 7 on Linux against stubs. That proves the parsing and the
logic only, not how Windows behaves.

### 41z. Release 0.94.0
New feature: the Scam recovery tab (Diagnose), the scam library and safe
phrase cards, and the three-page Scam check report. Checks are read-only.
Every fix is switched off (`FIXES_ENABLED: false`): fix rows show the steps to
do it by hand; "leave it, with a reason" works. Nothing has run on a real
Windows PC yet: the 41c and 41i bench lists are still owed.

### 41a. What exists
Everything is under `src/main/scam/` (code) and `test/scam/` (tests).

**First stage: is a remote tool on the PC?**
- `schema.js`: the contract.
- `collect-quick.ps1`, `collect-remote.ps1`, `collect-new.ps1`: read-only
  collectors.
- `identify.js`, `rmm-db.json` and `owner.js`: which tool it is, and whose.
- `timeline.js`: when the tool was used.
- `judge.js`: turns the checks into findings.

**Second stage: settings and accounts**
- `collect-settings.ps1`: Defender, exclusions, antivirus, Windows Update,
  services, Remote Desktop, firewall, SmartScreen, UAC, lock-in policies,
  blocked tools, Winlogon, recovery, boot, Safe Mode, encryption, devices and
  the recycle bin.
- `collect-accounts.ps1`: local accounts, groups, audit settings, sign-ins,
  remote sign-ins, cleared logs, auto-logon (present or not, never the value),
  proxy, hosts file, DNS, port proxies and browser extensions.
- `judge-settings.js`: the judgement for those checks.
- `windows-support.json`: Windows builds and their end-of-support dates.

**Fixes**
- `actions-schema.js` and `actions.js` plan and check every fix.
- `act.ps1` makes the change, one fix per run.
- There are 19 fixes, listed at `act.ps1:81-101`.
  - Each one checks the PC again before it acts.
  - Put back is offered for every fix of kind "put-back" or "quarantine".
- `job.js` keeps the job on the stick:
  - the job folder, with its stored scans (including the judge's inputs);
  - the journal (intent, then result, then decision);
  - the hosts-file copy and the quarantine records;
  - the job states: open, clean, closed.
- `syncro-gate.js`: no Syncro posting while a scam job is open, and then one
  note with counts only.
- `report-model.js`: the customer report data. Its `mergeWithJournal` is also
  used by the engine.
- The fixture `case-supremo-helpline` follows the approved sample.

**Joined in this stage**
- `scan.js` runs all five collectors one after another, within one budget
  (`SCAN_BUDGET_MS` = 15 minutes, `scan.js:54`).
  - A collector that cannot get at least 30 seconds is not started. Its checks
    read "timed out" and are never shown as clear.
  - It returns the judge's inputs, so a scan can be judged again later from
    what was stored.
  - The time zone is filled in from `collect-new`.
- `engine.js` is **the single doorway** the IPC layer will call. Section 41f
  lists its calls.
  - Every judgement is made from the stored scan, with the journal merged in.
  - Only fixes with exactly one target are offered on a first-stage finding.
  - Everything is passed through `forScreen`, which removes the Syncro
    subdomain, the protect list, the job folder path and the judge's inputs.
- `judge.js`: each evidence line now carries the scan rows behind it, so the
  engine can offer fixes.
- `LICENSE-lolrmm-apache-2.0.txt`: the full Apache 2.0 text (the canonical
  file from apache.org, ASCII).
  - `NOTICE-lolrmm.txt` points to it.
  - The notice says `rmm-db.json` is a modified work, and lists what was
    changed.

### 41b. What was tested, and how
- `node --check` on every JS file in `src/main/scam` and `test/scam`: pass.
- PowerShell parse of all 51 `.ps1` files there: 0 problems.
- No non-ASCII character in any `.ps1` file.
- `node --test test/scam/`, with and without PowerShell 7 (`TM_TEST_PWSH`):
  see the counts at the end of this subsection.
- `node --test test/scam-library/` with `TM_PWSH`: 304 tests, 303 pass,
  0 fail, 1 skipped. The skipped test needs `TM_BACKED_HANDOVER`.
- `test/scam/engine.test.js` walks the approved sample end to end:
  - a real job store in a temporary folder;
  - a fake PowerShell runner, built from the Supremo fixture;
  - quick check, full scan, three fixes, a leave with a reason, a quarantine,
    a put back, check again, the report, mark clean, the Syncro note sent once
    (counts only, no names), and a second send refused;
  - a put back after the note was sent is refused.
- The review findings from all three adversarial suites were reproduced and
  then fixed or rejected. Any test whose expectation was wrong was corrected
  with a comment saying why; none was deleted.
- The fixes (`act.ps1`) have only been run against a fake PC (stubs). **No fix
  has changed a real Windows PC yet.**

- Counts on 20 December, after the last change:
  - With PowerShell 7.4.6 (`DOTNET_SYSTEM_GLOBALIZATION_INVARIANT=1
    TM_TEST_PWSH=<pwsh>`): **1067 tests, 1067 pass, 0 fail, 0 skipped.**
  - Without it: **900 tests, 659 pass, 0 fail, 241 skipped.** The skipped
    tests are the PowerShell cases. With PowerShell, more cases are listed
    from the PowerShell fixtures, which is why the totals differ.

### 41c. Bench list (needs a real Windows PC), most important first
**Every item that changes a PC is tried first on a spare Windows PC, never on a
customer's.** To run a collector by hand:
1. Set `TM_SCAM_INPUT` to the JSON that `schema.collectorEnv()` builds.
2. Run `powershell -NoProfile -ExecutionPolicy Bypass -File <script>`.

Collectors only read. `act.ps1` changes the PC.

1. **Every fix, done and then put back, on a spare PC (changes the PC).**
   The handlers start at `act.ps1:1261`.
   - For each fix: run it from a real scan, then check that:
     - the change is made;
     - the result is written to the journal;
     - Put back restores exactly what was there.
   - Each fix and where it is:

     | Fix | Line |
     |---|---|
     | stop-process | `act.ps1:1261` |
     | stop-service | `act.ps1:1311` |
     | disable-service | `act.ps1:1333` |
     | disconnect-network | `act.ps1:1373` |
     | remove-program (waits up to 10 minutes for the uninstaller) | `act.ps1:1455` |
     | quarantine-file | `act.ps1:1638` |
     | remove-startup-shortcut | `act.ps1:1660` |
     | remove-defender-exclusion | `act.ps1:1682` |
     | the four settings fixes | `act.ps1:1721`, `act.ps1:1788` |
     | remove-startup-entry | `act.ps1:1791` |
     | disable-scheduled-task | `act.ps1:1828` |
     | remove-hosts-line | `act.ps1:1927` |
     | remove-port-proxy | `act.ps1:2016` |
     | disable-firewall-rule | `act.ps1:2046` |
     | disable-account | `act.ps1:2075` |
     | delete-expired-quarantine | `act.ps1:2141` |

   - Also check:
     - The re-check refuses when the thing changed after the scan.
     - TM Toolset's own folders and processes, and the shop's Syncro agent,
       are refused (`protect`).
2. **Writing the hosts file (changes the PC).** `Write-TmFileBytes`
   (`act.ps1:1026`) writes a temporary file, then calls `[IO.File]::Replace`.
   On Windows 10 and 11, with Defender watching the hosts file, check:
   - the write works;
   - the permissions and attributes are kept;
   - no `.tm-*.tmp` file is left behind.
3. **The quarantine folder lock (changes the PC).** `New-TmLockedFolder` and
   `Test-TmLockedFolder` (`act.ps1:996-1011`).
   - Check that only SYSTEM and Administrators can open it.
   - Check that a quarantined exe cannot be run from there.
   - Check that a put back restores the file with its original permissions.
     The quarantine record stores `sddl: null` from the engine
     (`engine.js:531`); `act.ps1` reads the permissions itself.
4. **Run all five collectors on Windows PowerShell 5.1, elevated, on a Windows
   10 PC and a Windows 11 PC.**
   - Check that each prints one JSON object that passes
     `schema.validateCollectorOutput`.
   - Check that every check has a status.
   - Time each collector, and **measure the whole scan against the 15-minute
     budget** (`scan.js:286-312`).
   - Collectors: `collect-quick.ps1`, `collect-remote.ps1`, `collect-new.ps1`,
     `collect-settings.ps1`, `collect-accounts.ps1`.
5. **A file Windows refuses to show must not read as "not there".**
   `Get-FileItem` / `Test-FileUnread` in the shared block
   (`collect-remote.ps1:431-445`, `collect-quick.ps1:418-432`,
   `collect-new.ps1:454-468`). Make a folder that Administrators are denied,
   put an exe in it, point a service at it, then check that:
   - the row says the file could not be read;
   - the check is "failed".
6. **Microsoft Defender and the antivirus list.**
   - `productState` is decoded at `judge-settings.js:636` (our own reading):
     check it with Defender on, with Defender off, and with a second
     antivirus installed.
   - Passive mode (`judge-settings.js:651-666`): install a trial antivirus,
     uninstall it, and check that "Nothing is protecting this PC" appears only
     when nothing is on.
   - Tamper protection: `collect-settings.ps1:1259`.
7. **Services and device events are read oldest first.**
   `Get-EventsOldest` (`collect-settings.ps1:1031`) is used for services
   (`collect-settings.ps1:1481`) and for devices
   (`collect-settings.ps1:1824`). On a PC that has been in use for years,
   check:
   - the window starts at the chosen date;
   - the cap note appears when the cap is hit.
8. **Time zone and the clocks going forward or back.** Only the EU/UK zones
   in `EU_RULE_ZONES` (`judge-settings.js:286`) get daylight-saving rules.
   - On a UK PC, check that a date from the summer and one from the winter
     both show the right local time.
   - Check that `timeZoneId` from `collect-new` matches the Windows zone
     name.
9. **The date a registry key last changed.** `RegQueryInfoKeyW`
   (`collect-settings.ps1:294-312`) reads when a key was last written. The
   Terminal Server key (`collect-settings.ps1:799-802`) may be rewritten by
   Windows itself (updates, restarts), which would make "switched on, on
   <date>" wrong. Compare the key's date after a Windows update.
10. **Accounts and groups.**
    - `Get-LocalGroupMember` fails when a member's account has gone.
      `collect-accounts.ps1:1227-1272` reads those members another way: test
      by deleting an account that was in Administrators.
    - ProfileList (`collect-accounts.ps1:1149`).
    - **32-bit PowerShell:** `collect-accounts.ps1` has no Wow64 guard. Run
      it from 32-bit PowerShell and check that it refuses or reads the
      64-bit view (`collect-accounts.ps1:181`).
11. **Browser extension dates and manifests.** `collect-accounts.ps1:1684-1888`.
    - Install an extension in Chrome and in Edge, then check that the folder
      dates read as the install date.
    - Check that a OneDrive-only manifest is not downloaded (the
      "cloudManifests" count).
12. **Warnings must not land on stdout in front of the JSON.** The preferences
    are at `collect-remote.ps1:75-80` (the same lines in each copy of the
    shared block). Under `-File` on 5.1, force a warning and confirm that
    stdout still starts at the first `{`.
13. **Time limits within a collector.** These calls cannot be interrupted:
    - `Get-AuthenticodeSignature` (`collect-remote.ps1:502`);
    - `Get-WinEvent` (`collect-remote.ps1:907`, `collect-new.ps1:858`);
    - the task-folder walk (`collect-remote.ps1:1097`).

    Time them on a slow PC with a spinning disk. A script that is killed at
    its limit loses the checks it had finished, because `scan.js:70` maps
    that to "timed out" for all of its checks.
14. **Tool log paths, layouts and encodings.**
    - Every path in `$ToolLogs` (`collect-remote.ps1:1345`) comes from desk
      research. Install Supremo, AnyDesk, TeamViewer and RustDesk on a spare
      PC, make one session with each, and check that the logs are found and
      read.
    - `Read-LogLines` is at `collect-remote.ps1:1424-1427`.
    - Whether log times are local or UTC is not confirmed
      (`timeline.js:170`).
15. **The Syncro agent row** (`collect-remote.ps1:1567-1610`).
    - On a PC with our agent, it should read as ours.
    - On a PC with a stranger's agent, it should read as someone else's.
    - Confirm the subdomain never appears in the output or a log.
16. **Scheduled tasks that run as the customer** (`collect-remote.ps1:1117`).
    Check with OneDrive's own update task.
17. **The compatibility record on Windows 11 22H2 and 24H2**
    (`collect-new.ps1:1646-1679`, `collect-new.ps1:1757`).
18. **What newprog.files searches, and what it costs.** The folders are at
    `collect-new.ps1:1438-1491`. What is not searched
    (`collect-new.ps1:1412`) must be said on screen.
19. **Constrained Language.** Does Smart App Control cause it
    (`collect-remote.ps1:145`)?
20. **Firewall rule dates.** The event ids are 2004, 2097 and 2071
    (`collect-new.ps1:1781`).
21. **The 3000-event cap on service installs** (`collect-remote.ps1:904`).
22. **The download mark (Zone.Identifier)** (`collect-remote.ps1:809`,
    `collect-new.ps1:842`). Test on NTFS, FAT and exFAT.
23. **Account names in error text.** `Hide-Account` is at
    `collect-remote.ps1:586`. Test on a non-English Windows.
24. **An account folder that was renamed or redirected**
    (`collect-remote.ps1:684-689`).
25. **The clock test.** `$ToolBuiltUtc` (`collect-new.ps1:930`) must be moved
    forward at each release.
26. **Quick Assist and Security event 5058.** Nothing reads it yet.
27. **`scan.js` with the real runner.** `failKind` (`scan.js:70`) and
    ps-runner's messages (`src/main/ps-runner.js:78-181`). Test:
    - a real scan;
    - a scan with a 1 ms limit;
    - a scan with a script renamed.
28. **Who a running program runs as.** `GetOwnerSid` is at
    `collect-quick.ps1:814`.
29. **The Windows build list.** The build numbers and end dates in
    `windows-support.json` were written from memory and are marked
    `buildSure`. Check them against Microsoft's release pages.

### 41d. Decisions for the owner (the default that was built)
1. **Signer names.** The engine branch was squashed (d436fba) before it was
   pushed, so the plain names of the private signers never reached GitHub.
   `rmm-db.json` holds them only as `sha256:` hashes. Nothing to decide.
2. **Scan budget:** 15 minutes for the whole scan, with at least 30 seconds
   for each collector (`scan.js:54-55`). Say if a slow PC needs longer.
3. **Daylight-saving rules for the UK and EU zones only.** Built: dates on a
   PC in any other zone use the offset at scan time. Fine for a UK shop.
4. **The organisation** is taken only from the "this is a work PC" answer
   (`workPc`), never guessed from the PC.
5. **Process Explorer:** it may replace Task Manager without being a finding
   only when it sits in a folder that only administrators can write to
   (`judge-settings.js:917`).
6. **Deleted accounts:** worded as in the sample ("Items were deleted
   from ...").
7. **New programs** are offered Remove and Quarantine, as in the sample. The
   first-stage judge marks them `offerRemoval: false` (`judge.js:1099`), but
   the engine still offers the fixes. Remove is refused unless the program's
   identity is certain.
8. **A fix with more than one target is held back, not guessed.** The screen's
   request is `{jobId, findingId, actionId, reason?}`, with no row. So when one
   finding has, for example, two copies of the same file, Quarantine is listed
   in `offersWithheld` and the technician does it by hand (`engine.js:151-191`).
   In the Supremo fixture this holds back Stop program (×2) and Quarantine
   (×2). Remove is not offered there because Supremo is a portable copy with no
   uninstall entry.

   Option: add a `rowKey` to the request so that each target can be chosen.
9. **A job is needed before Make safe.** A quick check without a job only
   reads, and saves nothing. Stop and Disconnect need a job, and a job needs
   the "since" date, which is chosen in step 2. Suggested default (for the
   screens; the engine allows both): create the job first, with the date the
   customer gives for the call, then run the quick check on it.
10. A program whose arrival date cannot be read firmly makes the headline
    "could not check" (`judge.js:1020`). Stricter, and it will show more
    often.
11. One unreadable file fails its whole check. Stricter on purpose.
12. Remote-sounding utilities from routine publishers (HP, Dell, Lenovo) are
    not shown as findings (`judge.js:99`, `judge.js:136`).
13. "Splashtop came with our Syncro" rests on dates alone
    (`owner.js:186-212`). Splashtop SOS shares one entry with the Streamer.
14. A stray copy is one in the account folders, Windows\Temp, the recycle bin
    or the top of a drive. A copy in ProgramData does not count.
15. **The quarantine note** in `act.ps1` was made plainer but left as "done":
    the file was moved, so "done" is true.

### 41e. Not done yet (known gaps)
- **The technician's "whose is this" choice is not stored.** Judging again
  from the stored scan forgets it. The job store needs a field for it before
  the screens offer that choice.
- **"Disconnect from the internet" is never offered** on a finding. It exists
  in `act.ps1` and `actions.js`, but no finding produces it and no engine call
  runs it on its own. Make safe shows the by-hand steps only.
- **Make safe "Stop now" needs a job (41d.9).** With the wiring fixes, a quick
  check with a job no longer saves into the job (it would drop the full scan's
  findings), so there is still nothing for Stop to act on before step 3. Make
  safe shows the by-hand steps; that is the release-1 behaviour.
- **One damaged job on the stick keeps Syncro posting shut** for that PC (and,
  in WinPE, for every PC) until it is removed in "Data on this stick". Fails
  closed on purpose; the screen does not yet say which job is the problem.
- **The Syncro timer and other tabs** only see the plain "scam job is open"
  refusal; they do not link to the Scam recovery tab.
- **Review findings not seen:** the second wiring review's list was cut off in
  the hand-over after its item N4. Anything after N4 was not seen, so not
  fixed or answered.
- **"After a restart" is not stored.** `reportData({afterRestart})` takes it
  from the caller each time.
- `collect-accounts.ps1` has no 32-bit (Wow64) guard (bench item 10).

### 41f. What the wiring stage must do
1. In main, create the store once:
   `job.createStore({ dataRoot: <data folder on the stick>, forbidden: () => [subdomain], secrets: () => [syncro token] })`.
2. Create the engine:
   `engine.createEngine({ store, runner: runPowerShellScript, protect: () => ({ appRoots, pids, paths, windowsDir, sids }), shopSubdomain: () => <saved subdomain or null> })`.
   - `protect` and `shopSubdomain` are main-only.
   - `jobFolderPath` is main-only too. Never send it to the renderer.
3. Give each engine call one IPC channel with one handler. Every call returns
   `{ ok: true, data }` or `{ ok: false, code, error, why? }`, already cleaned
   by `forScreen`. Calls, in the order a job uses them:
   - `createJob({ computerName, profileSid, profileName, sinceUtc, ticketNumber? })`
   - `quickCheck({ jobId, profilePath, toolName? })`
   - `fullScan({ jobId, profilePath, toolName?, workPc?, onProgress? })`
   - `listActions({ jobId, findingId })`
   - `prepareAction({ jobId, findingId, actionId, reason? })`, which gives the
     words to show
   - `runAction(req, { confirmed: true })`. A leave or undo-leave goes through
     the same call; a leave needs a reason.
   - `putBack({ jobId, entrySeq, reason? }, { confirmed: true })`
   - `checkAgain(...)`, with the same arguments as `fullScan`
   - `reportData({ jobId, answers, typeId, technician, afterRestart, options })`
   - `markClean({ jobId, couldNotCheckAccepted, confirmed })`
   - `syncroNotePreview(jobId)`
   - `sendSyncroNote({ jobId, post })`
   - `results(jobId)`, `listJobs()` and `closeJob(jobId)`, at any time
4. `profilePath` comes from ProfileList for the chosen SID. Never use
   `%USERPROFILE%`.
5. **Every other tab's Syncro handler** must first ask
   `syncroGateForPc({ computerName: os.hostname() })` and refuse to post while
   a scam job is open on this PC.
6. `onProgress` is called with `{ collector, n, total, checkId }` as each
   check starts (`scan.js:169-176`). Send it to the screen as progress only.

### 41g. Before this can ship
Bench items 1 to 4 (41c) at least, then a release with fixes still switched
off. Fixes are turned on only after 41i, in a later release.

### 41h. What is wired (0.94.0 candidate)
- `src/main/scam-ipc.js` registers 36 channels (23 `scam:*`, 10 `scamLib:*`,
  3 `scamCases:*`) and the `scam:progress` event; `preload.js` exposes
  `window.scam` and `window.scamLib`. Each channel has exactly one handler.
- **Fixes off:** `scam:runAction` (any fix) and `scam:putBack` are refused
  with `code: 'fixes-off'` in main before any dialog, engine call or
  PowerShell. Leave (with a reason) and taking it back still work. Every fix
  button is shown disabled with that reason, and one "Do it by hand" box per
  row gives the steps (`by-hand.js`) and what to look for (`actions.js`
  `lookFor`: the program, path, service or setting from the stored scan).
- **A job belongs to the PC it was started on.** On another PC, and always in
  WinPE, a job can only be listed (as another PC's job) and closed: results,
  checks, actions, mark clean, the report, the note and saving answers are
  refused with `code: 'other-pc'`.
- **The PC's facts** (model, serial, Windows) are saved in the job's
  `setup.json` when it starts, and the report uses those, never the facts of
  the PC it is printed on.
- **The set-up answers** (type, who, paid, lost, seen, how they connected)
  are saved with the job (`scam:saveAnswers`, `setup.json`) and come back when
  the job is carried on. They stay on the stick: never logged, synced or put in
  the note.
- **The report page to print** is written in the job's `report` folder on the
  stick, not the PC's temp folder; a page left by a crash is swept at start.
- **Syncro gate:** every other tab's Syncro write asks `gateForPc`. In WinPE
  any open or unreadable job on the stick keeps it shut (the computer name
  there is never the customer PC's).
- **Once the note is sent,** a check again that finds something new starts a
  new job for that PC with that scan, carries over what was left (with the
  same reason, marked "Carried over from the last job"), closes the old job,
  and keeps Syncro shut until the new job is marked clean.
- **Our own tools** (Syncro, Splashtop) count as "Nothing found" with a "No
  action" tag, not as "Left as it is".
- **One fix is not "fixed"** while a later check still finds the thing: the
  row needs a decision again with its other fixes. A decision made before a
  later change is void.
- Mark clean and Close job wait while a check or change runs; marking an
  already-clean job says so.

### 41i. Bench list before FIXES_ENABLED is turned on
Do this on a spare PC or a VM with a snapshot, never a customer's PC, with a
dev build where `release-flags.js` says `true`. For every fix:
1. Set up the condition (below), take a snapshot.
2. Run the full check; the row shows with the fix offered.
3. Run the fix and read the confirm words: they must match what happens.
4. Check in Windows itself (the screen named below) that it changed, and
   nothing else did.
5. Check again: the row reads Fixed, or needs a decision again if the thing
   is still there.
6. Put back (where offered): Windows shows it as before; check again shows
   the row again.
7. Open the job folder: `journal.jsonl` has the intent and the result, and
   nothing from the customer's PC was copied to the stick.

The condition and the Windows screen for each fix:
- **stop-process**: a remote tool running (AnyDesk portable). Task Manager >
  Details. Our own TM Toolset and Syncro processes must be refused.
- **stop-service**: a remote tool's service running. services.msc.
- **disable-service**: same service; start type Disabled, then put back to
  its old start type (including Automatic (Delayed)).
- **disconnect-network**: not offered on a finding yet (41e); test only when
  a button calls it.
- **remove-program**: a remote tool installed with an uninstall entry.
  Settings > Apps. Must be refused when the identity is not certain. No put
  back (say so on screen).
- **quarantine-file**: a stray .exe in Downloads. The file moves to
  `%ProgramData%\TM Toolset\Quarantine\<jobId>\` as `.tmq`, folder locked
  to SYSTEM and Administrators (check the ACL; the SDDL was from memory). A
  file on the stick or a USB drive must be refused. Put back restores it.
- **delete-expired-quarantine**: change the PC clock past the keep-until date;
  only our own quarantine files go.
- **remove-defender-exclusion**: add a path exclusion. Windows Security >
  Exclusions. Tamper Protection on: the fix must say it could not.
- **resume-windows-update**: pause updates. Settings > Windows Update.
- **remove-lockin-policy**: set DisableTaskMgr (and a registry-tools policy)
  for the account. Task Manager opens again after sign-out and in.
- **switch-off-remote-desktop**: Remote Desktop on. Settings > System >
  Remote Desktop.
- **remove-proxy**: a manual proxy and a setup script for the account.
  Settings > Network > Proxy.
- **remove-startup-entry**: a Run key value. Task Manager > Startup apps.
- **remove-startup-shortcut**: a shortcut in shell:startup. It must stay on
  the PC (never the stick).
- **disable-scheduled-task**: a task that starts the tool. Task Scheduler.
- **remove-hosts-line**: a bad hosts line. Only that line goes; the copy is
  kept on the PC.
- **remove-port-proxy**: `netsh interface portproxy add v4tov4 ...`. Check
  with `netsh interface portproxy show all`.
- **disable-firewall-rule**: an inbound allow rule for the tool. wf.msc.
- **disable-account**: a new local admin account. lusrmgr.msc. The
  customer's own account and the last admin must be refused.

Then once more on a non-English Windows (the locked folder is set by SID),
and once with the stick pulled out half way through a fix: the job must say
the fix was interrupted, and Check again must show the true state.

## 44. Issue Scanner dates and the TM Rescue refusal (0.94.1)

A small fix cut from main. The full Issue Scanner update (section 43, branch
`claude/scanner-update`) waits for a real Windows PC, because its collector is
largely rewritten. Section 42 is on `claude/repair-files`.

- Windows 11 26H2 and 26H1 added; a build not in the table gets no date.
- Windows 10: home Extended Security Updates run to 12 October 2027 (22H2 only,
  enrolled PCs only). The scanner and the customer report said they had ended.
- A scan or File-system check started inside TM Rescue is refused, with the
  reason. The collector itself is unchanged.
- Dates read on Microsoft's pages, 22 December 2026. Tested on Linux only.
- Bench: start TM Rescue, find the Issue Scanner with quick find, press Run
  scan: it must refuse. On an ordinary Windows PC the scan must still run.
- When merging section 43: take that branch's versions of `rules.js`,
  `win11.js`, `scan.js`, `scanner.js` and `report-build.js`, and check
  `test/scanner/dates-0941.test.js` against its wording.

## 46. Drive Health: say why a figure is low (0.94.2)

An NVMe drive read 25% here and 35% in Hard Disk Sentinel. Both were reacting to
the drive's own critical warning 0x04 ("reliability has been degraded"). Each app
gives that warning a fixed figure, so neither percentage is a measurement.
From 0.94.3 warning 0x04 uses 35% here too, at the owner's request. Hard Disk
Sentinel's own website shows 35% beside the same warning; it does not publish its
sums, so this rests on that example and the owner's drive. Still Failing. The spare,
read-only and backup-power warnings stay at 25% or less.

- The card showed 25% with only "the surface read test found no read errors"
  under it, and "~5.6 yr left". Every sum that takes points off now has a line
  (`smartReasons` in `drive-verdict.js`), and a faulty drive has no life estimate.
  The Syncro note gets the same lines.
- A temperature warning on its own is Caution, not Failing.
- Spare space under 85% but above the drive's limit is Caution (was ignored).
- "Reported status" is now "Status in Windows".
- The three buttons on each drive card are solid orange (owner approved the
  sample, 22 December 2026).
- Not tested on a real drive. Bench: re-read the drive this came from.
- Merging: `claude/scanner-update` also changes `healthPct`; keep both.

## 47. Drive Health: SATA SSD wear from the drive itself (0.94.3)

Windows' wear counter is often missing or a plain 0 on a SATA SSD, so a worn one
could score 100%. `ssdWear` in `drive-verdict.js` now also reads the drive's own
life-left attribute, by model and firmware (`LIFE_LEFT`), and takes the worse.

- **How the list was checked:** the app's own `ssdWear` was run over the public
  linuxhw/SMART readings (68,290 SSDs) and compared with "Percentage Used Endurance
  Indicator", which the same drives report separately. Of 12,245 drives that
  could be compared, on models read exactly, 12,182 were within 5 points. Do not add a row without this.
  Samsung 750, 830 and 840 report no such figure; their value falls in a straight
  line with erase count, like the ones that could be compared.
- **The comparison misses firmware that reports no such figure** (about 10,000 of the
  43,000 drives read). A Kingston A400 firmware was read backwards that way until review
  caught it. Every such group was then checked for a pile-up of worn drives; do that too.
- **Marked "at least"** (right or too hopeful, hardly ever too harsh): Crucial BX500 except
  firmware M6CR02, and Kingston A400 except firmware SBF.
- **Not read, shown as "Not known":** ADATA SU6xx/SU8xx, SPCC, unbranded, Intel 535,
  540s and 545s, WD SA510, most SanDisk SSD Plus, older Crucial (MX100, MX200, M5xx).
- **Traps:** on a Kingston A400 with SBF firmware only the RAW number is life left (the
  value can be life used), and a raw 0 means "not filled in" (19 of 19 were nearly new).
  On firmware 03070009 it is the other way round. Kingston Savage and KC400: raw only. WD and SanDisk 230 is packed: % used is `(raw >> 24) & 0xFF`.
- Any other plain 0 is probably a worn-out drive: Caution, never Healthy.
- A bare 0% from Windows is no longer shown as a fact in Drive Health, Information or
  the Issue Scanner's detail.
- **Better still, needs a real PC:** read the drive's own endurance figure (ATA Device
  Statistics log 04h, page 07h, offset 08h). It is a new read command in `drives.ps1`,
  so it must be tried on real drives first. Ignore 255.
- Not tested on a real drive. Bench: compare a worn Samsung, Crucial, Kingston A400
  and WD with HD Sentinel.
- Merging: `claude/scanner-update` still says "Drive Health rates this drive as ..."
  from Windows' counter alone; use this version's wording there.

## 48. Recent Problems: Safe Mode noise, and stop code 0xA5 (fix/recent-problems)

On an HP stuck in Safe Mode the page showed 482 "other" errors. The ones on screen were
Windows refusing to start services in Safe Mode. Only 500 events were read, so those
could crowd out an older blue screen or disk error.

- `events.ps1` now has Windows leave error 1084 out of the main read (a `Suppress` in
  the query) and counts it apart, as the group "Normal in Safe Mode", always last.
  It goes by the error in the event, not the source: DCOM 10005 with 1084, service
  7000/7001 with `%%1084`, and a 7001 with `%%1068` only when it leads back to one of
  those in the same start of Windows. All other DCOM and service errors stay as they were.
- The three kinds (DCOM 1084, service `%%1084`, 7001 `%%1068`) are each read on their own,
  up to 1,000. `noiseCut` is true when there were more of the first two: only the Safe Mode
  count is then "at least". More than 1,000 of the third sets `cutOff`, as some may be real.
- If more than 500 other errors are left, power loss, blue screens, WHEA, storage and
  services are each read on their own. `cutOff` is true if any other limit was passed, or a
  read failed or broke off part way; the page and the note then say so.
- **Also fixed:** Windows' real name for the blue-screen source is
  `Microsoft-Windows-WER-SystemErrorReporting`; the old check looked only for "BugCheck",
  so blue screens were probably counted under "other".
- New for Ask Claude: `sources[]` (one row per source and event ID, newest message up to
  2000 characters). `src/main/diagnose/events.js` cuts it to 180 for the page; in the
  `diag:events` handler `full` is the whole result.
- **New file for the zip:** `src/main/diagnose/events.js`.

Tests: `TM_TEST_PWSH=<pwsh> node --test test/diagnose/*.test.js`. `Get-WinEvent` is a
stub that works out the real queries with .NET's XPath, which is not the same as Windows'.

**Needs a real Windows PC (5.1):**
- Run `events.ps1` on a normal PC. `cutOff` should be false unless there really are more
  than 500 errors. If it is true with only a few events, Windows refused a query.
- Compare the counts with Event Viewer (System, Critical and Error, last 7 days).
- Restart in Safe Mode, then in Safe Mode with Networking: `safeMode` should read
  `minimal`, then `network`, and "Normal in Safe Mode" should appear. Look at what is left
  under Service failures: driver failures that are only down to Safe Mode but do not
  carry error 1084 (7026, or 7001 with another error) are still shown there on purpose.
- A PC with a real blue screen: it must be under "Blue screens", not "Other errors".
- Time a scan on a slow PC with a big System log (limit 2 minutes). It is five reads at least.
- A log with events from removed drivers (no wording): `cutOff` should stay false. The script
  tells those errors from real read errors by `FormatDescription` in the error's stack trace.
- **To decide:** DCOM 10005 with error **1068** (seen for netman next to 1084 in forum posts)
  stays under "Other errors". Check the HP's log before calling it noise: 1068 can be real.
- A PC that is not in English: the sorting does not use the wording, so it should match.
- Send to Syncro on a test ticket: the note holds up to three event messages per group,
  which can include file paths and program names.
- The TPM step for 0xA5 rests on HP owners' reports and one bench job, not on HP's advice.

## 49. Ask Claude (0.95.0)

Asks the Claude API about this PC from Recent Problems and Crash Analysis. `src/main/ask/`:
`facts.ps1` (this PC), `scrub.js`, `bundles.js` (named fields only), `prompt.js` (fixed
instructions, reply shape, tab list), `client.js` (built-in fetch, `api.anthropic.com` only, no
tools), `usage.js` (monthly limit), `saved.js`, `travel.js` (the key never goes to another
stick), `ask-ipc.js`. Screen: `src/renderer/ask-ui.js`. Advice only: nothing it returns can run.

Rules to keep: main builds the text from its own copy of the results; what is previewed is what
is sent; a field that is not listed is never sent; no web search (planted text could steer a
query); refused while a scam job is open; commands are shown as text and never run.

The key is base64 in `tools.json`, like the others. A lost stick means deleting its key in the
Claude Console. The limit in the app counts one stick; the Console limit is the real stop.

The instructions were tried on Claude with four made-up jobs (HP ACPI error, failing disk,
planted note, graphics driver). That was not through the API and not in the app. Try them
again after any change to `SYSTEM` in `prompt.js`.

Tests: `NODE_PATH=$(npm root -g) ASK_ENGINE=$PWD TM_TEST_PWSH=<pwsh> node --test test/ask/*.test.js`.

**Needs a real Windows PC and a real key:**
- 49a. Settings > Claude: save a key, Test, Remove, set a limit.
- 49b. Recent Problems, then Ask Claude: is the preview free of names and serial numbers? Does an
  answer come back, how long does it take, and what does it cost?
- 49c. The same in Safe Mode with Networking. Does the preview say anything could not be read?
- 49d. No internet: save to the stick, open on the bench PC, send.
- 49e. TPM and BitLocker states against tpm.msc and `manage-bde -status`.
- 49f. Save to a test ticket: private, right ticket, wording matches the preview.
- 49g. Make a boot stick: its `tools.json` must have no `claude` block.
- 49h. A work PC on a domain: is the business's name taken out?

**Known gaps:** phone numbers, postal addresses, Wi-Fi names, other PCs' names and a first name
on its own are not taken out, so the preview is the last check. The loaded ticket's customer
name is not known to main. A PC whose clock is far ahead deletes saved questions early.

About $0.39 is set aside for each question. It stays counted if the question is cancelled or
the app is closed while waiting, because Claude may still charge for it. So the app stops a
little before the limit. A damaged `claude-usage.json` has to be deleted by hand; a button for
that would need a sample.

### 49i. 0.95.1: the scam-job card says what to do

First real use (29 Dec, Windows, 0.95.0): Ask Claude was off because a scam job was still open
on that PC. The card said so but not how to put it right. It now says to finish the job or mark
the PC clean, and has an Open Scam recovery button (so does the "could not check" card).
Recent Problems scanned on real Windows in that session and showed 22 events.

## 50. Header monitor (0.96.0)

A chip in the top bar shows how busy this PC is (processor, memory, disk, network); a side panel
says what is using it; "Ask Claude about this" sends the readings as a third Ask page,
Performance. `src/main/monitor/`: `sampler.js` (processor and memory, read by the app itself
every 2 seconds), `mon-sampler.ps1` and `reader.js` (one long-running PowerShell reader for
disk, network, memory detail and, only while the panel is open, the list of programs),
`rules.js` (when something is called a problem), `known.js` and `programs.js` (what a program
is), `engine.js`, `index.js` (the four channels and `askSnapshot()`). Screen:
`src/renderer/monitor-ui.js`. Ask side: `performance*` in `src/main/ask/bundles.js`.

Rules to keep:
- Off means off: no timer, no reader process, nothing read, and the top bar exactly as 0.95.1.
  It is on unless `tools.json` holds `monitor.enabled: false`.
- Never read, keep, show or send window titles, command lines, account names, adapter names,
  IP or MAC addresses, drive labels or the PC's name. A file path is read only to look up what
  a program is and to sort it into Windows / Programs / ProgramData / a user folder / somewhere
  else, then thrown away. Process ids stay in main.
- Nothing is logged, saved, synced or added to a report. Only the on/off choice is stored.
- Program names are external data: `textContent` only.
- Customer view hides the chip and the panel and stops the program list. TM Rescue gets the
  processor and memory only (no reader).
- One reader at most. If it dies it is restarted after 5, 20 and 60 seconds, then left off
  until the monitor is switched off and on. No pop-up: the chip falls back to processor and
  memory. The reader ends by itself when the app goes (parent id and the closed pipe).
- The control pipe takes one connection, and only one that first writes the one-off word main
  put in that reader's environment (`TM_MON_TOKEN`; never on the command line, which other
  programs can read). Anything else that finds the pipe is sent nothing and closed.
- A reader gets 2 minutes for its first reading, then 30 seconds between readings. Time the PC
  spent asleep is not silence. WMI is asked through one function with a 5 second limit; a
  reader that sent readings and then stuck is replaced by one that leaves WMI alone (`-NoWmi`).
- No verdict in the first 30 seconds, nor for 5 minutes after a restart, someone signing in,
  wake or unlock. (Signing in is there because Fast Startup does not reset Windows' up-time
  when the PC is switched off and on.) A program is only called High when the PC itself is in
  trouble. A PC with 2 cores or 4 GB or less blames no program.
- A known name is only believed from the right folder: Windows' own parts from the Windows
  folder, `MsMpEng.exe` from ProgramData or Program Files. A group of processes is described by
  its busiest member, so a busy look-alike cannot borrow the real one's folder. A job whose
  folder could not be read is named but never excused as "Busy for now".
- Ask Claude: main builds the Performance text from its own snapshot, listed fields only; the
  preview is exactly what is sent; refused while a scam job is open. Program names and
  descriptions go through the name-remover, read a second time with run-together words set
  apart ("AlexRowanSync.exe" becomes "[user] Sync.exe"). Program and service names are then
  searched for this PC's account, PC and domain names inside a word ("alexrowansync.exe"
  becomes "[user]sync.exe"): an account name of 4 letters or more, each word of 5 or more in a
  longer one. Shorter names are only found as whole words, so the preview stays the last check.

Tests: `NODE_PATH=$(npm root -g) TM_TEST_PWSH=<pwsh> node --test test/monitor/*.test.js`, and
`test/ask/*.test.js` as in section 49.

**Tested here (Linux, PowerShell 7, nothing on Windows):** the suites; `mon-sampler.ps1` parsed
and its logic run against stand-ins only. The real app was run under Electron with a pretend
reader in place of `powershell.exe`, feeding made-up `@@SAMPLE@@` lines: chip and panel,
program list on only while the panel is open, a memory problem naming the program, Task
Manager started, the Ask Claude preview and the request sent (the same text, nothing private),
off and on again, Customer view, the window hidden (reader paused), the reader killed four
times (back-off 5 / 20 / 60 seconds, then processor and memory only), the app killed outright.
With the monitor off the top bar was measured against 0.95.1 at 1240 and 820 px, dark and
light, with and without a ticket: every element in the same place. Cost of the part the app
does itself, on this Linux box (4 threads), panel shut, 60-second averages: main process
0.13% of one core with the monitor on, 0.02% off; the page and graphics processes 0.12% and
0.01%. No reader ran in that measurement, so it says nothing about powershell.exe.

**Needs a real Windows PC (none of this has run on Windows):**
- 50a. Processor figure on the chip and in the panel against Task Manager, idle and under
  load. Per-program processor shares against Task Manager's Details tab.
- 50b. Memory: "in use" against Task Manager's Memory figure; committed against "Committed";
  the page file figure; a program's "in memory now" and "asked for" against the Details
  columns Working set and Commit size. Does Memory Compression show under that name?
- 50c. Disk busy against Task Manager's Active time, on an SSD, a hard disk and a PC with two
  drives. Is the busiest drive the one named, and is SSD / hard disk right?
- 50d. Network down and up against Task Manager while a large file downloads. Try Wi-Fi,
  cable and a VPN: is anything counted twice?
- 50e. The reader's own cost: powershell.exe's memory and processor share in Task Manager,
  panel shut and panel open, on an ordinary PC. The app's line "TM Toolset is using ..."
  should agree. The figure has never been taken.
- 50f. TM Toolset's own memory figure. On Linux the stand-in figure read 480 to 600 MB and
  tripped the "TM Toolset itself is using over 600 MB" amber warning now and then. On Windows
  the app's rough count (panel shut) is the smaller of Electron's "private" and "working set"
  figures for each of its processes, and with the panel open the warning goes by the list's
  own row. If a healthy app on Windows sits near 600 MB, raise the limit in `rules.js`
  (`own.memBytes`).
- 50g. Windows in another language (German or French): the reader asks .NET for counters by
  their English names, which is meant to work in every language. Do disk, committed memory
  and the program list still appear?
- 50h. A PC with more than 64 threads, if one comes in: are the processor figures sane?
- 50i. TM Rescue: chip shows processor and memory only, no reader process, no error.
- 50j. Switch the monitor off (panel switch and Settings): does powershell.exe really end
  within a few seconds, and stay gone? Quit the app with it on: nothing left behind. End
  powershell.exe by hand in Task Manager: it should come back after about 5 seconds.
- 50k. Customer view: chip and panel gone, back again afterwards.
- 50l. "Ask Claude about this" on a real PC with a real key: is the Performance section free
  of names, paths and the PC's name, and is the answer sensible? The new instructions for
  this page have not been tried on Claude at all.
- 50m. A slow PC with 4 GB and a hard disk: does the monitor itself make it worse? Does the
  panel open in reasonable time? It should blame no single program there.
- 50n. The packed build: the reader script is found and starts (it runs from the unpacked
  folder), and the named pipe works under Windows PowerShell 5.1 (list arrives when the panel
  opens, stops when it shuts). The reader now writes a word to the pipe before main will use
  it: if that write fails on Windows, the first reader ends after about 3 seconds and the
  next runs without the pipe (the list then appears a few seconds later than it should, and
  powershell.exe is seen to restart each time the panel opens or shuts). Say if you see that.
- 50o. Open Task Manager button. Sleep, wake and unlock: "still settling" for 5 minutes. A
  job running in TM Toolset (a Defender scan): the top line says the load is expected.
- 50p. Chip sizes in the real window with a ticket loaded at 1240 px and full screen: nothing
  overlaps, the bar is no taller.
- 50q. Fast Startup: shut the PC down (not restart), switch it on, sign in and open TM Toolset
  straight away. The top line should read "Someone signed in to this PC N minutes ago" for 5
  minutes from the sign-in, while the hover card still gives Windows' own (longer) time since
  the last restart. Lock and unlock later: it must say "unlocked", not "signed in". The
  sign-in time is taken from the oldest program in the signed-in session, leaving out
  winlogon, csrss, dwm, fontdrvhost and LogonUI: check N against the real sign-in time.
- 50r. Sleep the PC for ten minutes with the monitor on, then wake it: powershell.exe must be
  the same process as before (same PID in Task Manager), not a new one. Do it four times.
- 50s. A slow start: on a hard-disk PC just after sign-in, does the chip get its disk and
  network figures within 2 minutes without powershell.exe being restarted?
- 50t. WMI: the 5 second limit (`-OperationTimeoutSec 5`) has never met a WMI that really
  hangs. On a PC with a broken WMI (winmgmt stopped, or a corrupt repository) the chip should
  still show disk and network, with cores and "memory fitted" left out.
- 50u. Look-alikes: copy any small program to the Desktop as `MsMpEng.exe` and as
  `svchost.exe`, run it with the panel open: the row must show the bare file name, never
  "Microsoft Defender Antivirus" or "Service Host", and never "Busy for now". The real
  MsMpEng.exe during a scan must still read "Busy for now" (its folder is read through WMI,
  because Windows protects that process). With several chrome.exe running, the folder shown
  is the busiest one's.
- 50v. TM Toolset's own row with the panel open should include the reader's PowerShell (no
  separate "Windows PowerShell" row for it), and the "TM Toolset is using ..." line with the
  panel shut should be close to the row's figure once it opens. Program names in the list
  should keep their capitals as Task Manager's Details tab shows them.
- 50w. Maximise the window, minimise it, bring it back from the taskbar: the chip's figures
  must start moving again within a few seconds (main resumes on `restore`, `show` and
  `maximize`; which of these Windows sends for a maximised window was not testable on Linux).
- 50x. Install an update with the monitor on (Settings, Install): after the app reopens,
  Task Manager must show one `powershell.exe` for the reader, not two. The updater now stops
  the reader itself before `app.exit()`, which skips the usual quit step.

**Hardening added after the final check:** `main.js` loads the monitor inside a `try` with a
do-nothing stand-in, so a missing monitor file can never stop the app starting (the chip is
simply absent). The release zip must still hold all eight `src/main/monitor/` files and
`src/renderer/monitor-ui.js`.

**Known gaps and choices made in the build:** `DismHost.exe` runs from temporary folders, so a
look-alike of that one name cannot be told from the real thing by its folder. The full-width
chip can still change width when memory in use passes 10 GB or the network passes 100 Mbps
(one re-fit, not a flicker). The panel has a shut "What the labels mean" line that was not in
the approved sample (the sample drew it as a caption): added so the meanings can be read
without a mouse; say if it should go. Performance is ticked only when Ask Claude is
opened from the monitor. The dot is hollow grey while measuring or settling. The "TM job"
line always says "running a job" (main only has a count). Ask Claude's status line cannot tell
"monitor off" from "still measuring". The chip waits one reading (2 seconds) at start-up so
it never shows a blank processor figure.

## 51. Low-spec PC mode (0.97.0)

For PCs that are small for the Windows they run. TM Toolset says so before a job is picked,
adds three steps to Tune-up, New PC setup and Maintenance visit (offers them on a borderline
PC), reads the PC at idle before and after, lets the technician choose a short list of things
to switch off, and shows both readings on the report. `src/main/lowspec/`: `bands.js` and
`facts.js` (is it low-spec), `reading.js` and `thresholds.js` (the idle reading and what makes
it fair), `catalogue.js` (what is offered and the words), `lowspec.ps1` (everything that
touches Windows), `ps.js`, `store.js` (the run, per PC, in `lowspec.json` on the stick),
`result.js`, `index.js` (ten `lowspec:*` channels and one event). Screen:
`src/renderer/lowspec-ui.js`. Jobs, Issue Scanner card and report lines: the pivot files
(`jobs-ui.js`, `scan-cards-ui.js`, `report-ui.js`).

Rules to keep:
- Nothing is changed until Apply is pressed. Opening the tab, the picker line, the scan card
  and both readings change nothing.
- The page sends only the ids of the ticked rows. Main works out what each id means from its
  own list; a registry path, a file name or a command never comes from the page.
- "This user" means the person at the screen, found from their Explorer, and written under
  `HKU\<their account number>`. Never `HKCU`: TM Toolset runs as administrator, which may be
  a different account. If that person cannot be found, per-user rows are not offered.
- The undo record is saved on the PC (`ProgramData\TM Toolset\lowspec\ls-<date>-<time>-<4
  hex>.json`) before the first write, restore point included, and saved again after every
  row. It holds setting names, the values before and after, the account number and the two
  readings' figures. It never holds an account name, the PC's name, a customer, a ticket or a
  command line. A row Windows refuses is put back and taken out of the record; if it cannot
  all be put back the row stays in the record, so put back still covers it.
- Apply writes only from the record as read back. After the first save the record is read
  back from the PC through `Read-LsRecord`, the same check `list` and `putback` use (who
  could have written the folder and the file, then `Test-LsRecord`), and `Start-LsRecord`
  hands Apply that read-back copy to work from. No record that put back would accept means
  nothing is changed (`stopped: 'record'`). Keep it that way: never add a write to
  `Invoke-LsApply` above `Start-LsRecord`, and never write from the plan.
- A setting already held in a way the record could not put back is refused, not changed
  (`Test-LsBefore`: a fixed setting must be absent or of its own kind; a start-up switch
  absent or Windows' 12 bytes; an app switch a number 0 to 4). `Test-LsRecord` asks the same
  function, so the two can never disagree again. A new kind of row needs its rule there.
- System Restore is switched off on put back only where Windows had said, before Apply, that
  it was off. Where Windows did not say (`srWasOn: null` in the record), it is switched on
  for the restore point and left on, because switching it off deletes every restore point;
  the tick box, the log line, the result card and the put-back result all say so.
- A script error during Apply is never reported as "nothing was changed" on trust: main
  reads the list again, as for no answer, and says what it found.
- The record's folder and its parent (`ProgramData\TM Toolset`) are owned by Administrators
  and writable only by Administrators and SYSTEM. A folder or record that is a link, or that
  anyone else owns or can write, is not used: nothing is applied and nothing is put back from
  it. The record is written to a new file, flushed to disk and swapped in whole.
- "Restart now" asks first (Windows closes open programs without asking), and the app says so
  if Windows refuses the restart.
- Put back only touches a setting that is still exactly as we left it. Anything changed since
  is left alone and listed. A policy key we made is removed only if it is empty.
- After a restart the reading that was waiting for it starts by itself when TM Toolset is
  opened (once per run of the app, only in the first 30 minutes after Windows started, only
  within a day, and for the after reading only for the same person). The PC is kept awake
  while a reading waits and reads.
- A reading is only kept if it was fair: restarted (not shut down), the settle time since
  sign-in, quiet first, mains power, one person, no browser window, no updates installing, no
  antivirus scan, no TM Toolset job, keyboard and mouse untouched. An unfair reading shows no
  figure and nothing is guessed. "About the same" hides a gap too small to trust.
- Never offered: the page file, Windows Update, Defender and the other protections, lists of
  services, memory compression and SysMain, Windows Search. Security, hardware and update
  helpers in the start-up list are left on. Nothing is uninstalled here.
- On a PC managed by a workplace, changes for all users are not offered.
- The customer's copy never shows background processes, time to start, the undo record or
  what could not be changed. Nothing about the PC is logged or synced; the log has counts.
- Customer view hides the picker line, the chip, the steps, the scan card and the tab. TM
  Rescue has none of it: every call but `status` is refused with a sentence.
- The "about the same" sizes in `thresholds.js` (memory 0.2 GB, processor 3 points, disk 10
  points, processes 10, start time 15 seconds) are a first guess. See 51k.

What was tested here (Linux container, PowerShell 7, no real Windows):
- `test/lowspec`: bands 18, reading 30, catalogue 20, result 13, apply 33, ipc 34, script 13,
  pivot 19, pivot-ui 18, ui 60, undo 26, all passing. Apply, check and put back run the real
  `lowspec.ps1` functions against a made-up registry (`test/lowspec/fake-windows.ps1`). The
  58 tests added or changed for the review's findings were run against the code as it was
  before the fixes, where they fail, and after, where they pass.
- Round two (the final check's faults). `test/lowspec/undo.test.js` is new: each kind of row
  found holding a value of the wrong kind (nine cases, each with a second ordinary row that
  must still go back); a record that would not read back (the PC's date wrong, the file not
  an administrator's, the check saying no, a different record coming back, the save
  failing); and a walk of every row the script can offer (5 settings, 5 start-up lists, 4
  apps) from 25 states of each value: not there, numbers, texts, byte strings of several
  lengths, and kinds TM Toolset never writes. 835 cases: 184 changed and put back exactly,
  634 refused with nothing changed, 17 already off. For each the test asserts "refused with
  nothing written and no record left" or "recorded, listed, put back, and every value as it
  was". "Exactly" means every value; an empty per-user key Windows keeps anyway (such as
  `StartupApproved\Run`) may remain, and a policy key TM Toolset made is removed. Of the 34
  new tests (26 undo, 4 ipc, 1 catalogue, 3 ui), 29 were run against the code as it was,
  where they fail, and pass now; the other 5 are guards that pass on both (System Restore
  known to be off, twice, and the three screen measurements of the tick-box note, which the
  page already had room for).
- Also closed on the way, each with a test: an app switch that is not there at all was
  changed with a record that would not read back; a PC with a wrong date had its settings
  changed under a record no stick would ever offer again; and when no row could be changed
  but Windows' one-a-day restore point setting could not be put back, the record was thrown
  away with that setting still altered (it is now kept, and put back finishes it).
- The whole story was run once more in the real app against the pretend Windows (a copy of
  the kit, with this branch's files): picker, before reading, Apply 6 (5 made, 1 refused),
  restart, after reading, result, report, put back 4 and 1 left. No errors, no private
  details in the record, and the pretend Windows log shows the record saved before the
  first write.
- The real app in real Electron with a pretend Windows (a stand-in `powershell.exe` that runs
  the real script's functions under PowerShell 7, a pretend reader, `shutdown.exe` and
  `reg.exe`), on a made-up HP Pavilion 15 with 4 GB and a hard disk. Timings were shortened:
  settle 20 seconds for 10 minutes, quiet 4 seconds for 60, reading 9 seconds for 3 minutes,
  limit 40 to 120 seconds for 30 minutes. Passed: the picker line; Tune-up with the three
  steps and no Startup items step; step 6 asking for a restart; `shutdown.exe /r /t 5`; the
  job found after closing and reopening against the same stick; settle, quiet, read; 6 of 9
  ticked and 3 "check first"; Apply with Copilot refused (5 changed, 1 not, put back and not
  recorded); the undo record on disk before the first write, with no private detail in it;
  an after reading during updates showing no figure and stopping at the limit; a fair one
  giving the result; the report lines on both copies; put back with one row changed since
  (4 back, 1 left alone, our policy keys gone); a Fine PC; a Borderline PC (one click adds
  the steps); Customer view; TM Rescue. After the review's fixes the same story was run
  again: "Restart now" asks first and `shutdown.exe` is not run until the answer; the before
  reading and the after reading each start by themselves after the pretend restart.
- Not possible here: anything that asks Windows itself. `Get-LsFacts`, `Get-LsFair`, the real
  registry, `Checkpoint-Computer`, the folder's owner and permissions (`Get-LsSecurity`,
  `Set-LsFolderLock`, `Set-LsFileOwner`, `Test-LsIsLink`), the event logs, keeping the PC
  awake, what `shutdown.exe` answers and a real restart were all stood in for.

Owed on a real Windows PC (none of this has run on Windows):
- 51a. Each registry setting, on Windows 10 and 11, Home and Pro: does it take, does the
  check after the restart agree, and does put back restore it. Widgets
  (`Policies\Microsoft\Dsh\AllowNewsAndInterests`), News and interests on Windows 10
  (`Policies\Microsoft\Windows\Windows Feeds\EnableFeeds`), Edge
  (`StartupBoostEnabled`, `BackgroundModeEnabled`), Chrome (`BackgroundModeEnabled`), and
  the three look-and-feel values.
- 51b. Does a Home edition obey the Widgets, Edge and Chrome settings at all? The row says
  it may not. If Home ignores one, stop offering it there.
- 51c. Edge and Chrome say "Managed by your organisation" after the change and stop saying
  it after put back.
- 51d. Start-up programs: the `StartupApproved` bytes (`03 00 ...`) switch an entry off in
  Task Manager for `Run`, `Run32` and the Startup folder, for this user and for all users.
- 51e. The Windows-app start-up switches (Copilot, Teams, Teams (free), Phone Link): the
  `State` value under the person's `_Classes` hive. Does Windows accept the write from an
  administrator, does the app stay off after a restart, and does state 4 (set by an
  organisation) show as "not offered".
- 51f. Finding the signed-in person when TM Toolset is run as a different administrator (a
  standard user at the screen, an admin password typed at the prompt). The writes must land
  in the standard user's hive, and the hive must be loaded.
- 51g. Each fairness check, one at a time: on battery; a second person signed in; a browser
  window open; Windows installing updates (`TiWorker`, `TrustedInstaller`); a Defender scan;
  the search indexer busy; a TM Toolset scan running; touching the mouse during the three
  minutes; a shut-down and power-on with Fast Startup instead of a restart; a restart
  pending for updates.
- 51h. Does Windows record a start time (Diagnostics-Performance event 100) on every start?
  If it often does not, "Time to start" stays on the technician's copy only, or goes.
- 51i. Does the restart-type event (Kernel-Boot 27) tell a restart from a Fast Startup
  power-on on every PC? If it is missing the reading is not blocked; check that is right.
  The event is now only believed when it was written at or after this start (less five
  minutes): check a real restart is not turned away by that, and that an old event left
  from an earlier Fast Startup no longer blocks a reading after a real restart.
- 51j. The real timings: 10 minutes to settle, 60 seconds quiet, 3 minutes reading, stop at
  30 minutes after sign-in. Is 10 minutes enough on a hard-disk PC? Does the wording read
  right with the real numbers?
- 51k. Take two idle readings on one PC with nothing changed, on several PCs (hard disk and
  SSD). How far apart are they? Set the "about the same" sizes from that.
- 51l. The undo record folder's owner and permissions, now enforced: `TM Toolset` and
  `lowspec` under ProgramData owned by Administrators, administrators and SYSTEM full, users
  read only, nothing inherited; each record owned by Administrators. A standard user must not
  be able to change a record, swap the folder for a link, or make the folder first. Try each:
  make `C:\ProgramData\TM Toolset\lowspec` as a standard user before the first Apply (Apply
  must take the folder over or refuse, and say so); put a junction there (refused); edit a
  record as a standard user (must fail); give Users write on the folder by hand (the record
  is then not offered for put back). One thing is not closed: the folder is checked and then
  locked in two steps, so a program running as a standard user at that very moment could
  slip a file in between. The record itself is checked again when read.
- 51m. The restore point: made when System Restore is on; switched on, made and left on when
  it was off (and switched off again by put back); nothing changed when it cannot be made.
  Windows' one-a-day limit is lifted for the one call and put back. Where Windows does not
  say whether System Restore is on (`RPSessionInterval` missing or not a number: find a PC
  like that, or delete the value on a scrap install), the tick box note says it will be
  switched on and left on, the log says "Windows did not say", the result card says it was
  left on, and put back leaves it on and says so. Check `Enable-ComputerRestore` on a PC
  where it is already on does no harm and keeps the existing restore points.
- 51n. Put back after a Windows feature update, and from a different stick.
- 51o. A managed PC (domain, Entra or MDM): all-users rows are not offered; per-user rows
  still work.
- 51p. A PC with two people signed in: the reading waits, and the changes go to the person
  at the screen only.
- 51q. Antivirus (Defender, and one other) reaction to `lowspec.ps1` writing `Policies` keys
  and another user's hive.
- 51r. "Restart now" asks first, really restarts after 5 seconds, and reopening the stick
  finds the job. With a restart already under way (or shutdown blocked by policy)
  `shutdown.exe` answers with an error: the app must say "Windows did not start the
  restart" and not "Restarting".
- 51s. The detection on real hardware: memory fitted and slots, hard disk or SSD and its
  speed, cores and threads, on a few laptops. Laptops do not always report slots correctly.
- 51t. OneDrive is only offered when Desktop, Documents and Pictures are not kept in it.
  Check on a PC with folder backup on and one with it off. The folder paths are usually
  expand-string values (`%USERPROFILE%\...`): they are now read unexpanded, so check the
  row is still offered on an ordinary PC and held back with folder backup on.
- 51u. The reading starting by itself: restart from "Restart now", sign in, open TM Toolset
  from the stick within 30 minutes and press nothing, for the before reading and for the
  after reading. Then the cases where it must not start: opened 40 minutes after the start;
  a different person signed in (after reading); the next day; a before reading stopped by
  hand before the restart.
- 51v. The PC stays awake through the 15 minutes on a laptop set to sleep after 5 or 10
  minutes (mains power), and is allowed to sleep again once the reading ends or is stopped.
- 51w. A restore point on a slow hard disk: Apply now waits up to 20 minutes. If Windows
  never answers, the message must match what happened (nothing started; or a record was
  started and put back is offered).
- 51x. The script's output under Windows PowerShell 5.1 with a non-English code page: names
  with accents or other scripts in the start-up list must arrive whole (the output is now
  set to UTF-8).
- 51y. Programs started through `Update.exe --processStart` (Teams classic, Slack, Discord):
  "Using now" shows the real program's memory, the check after the restart says whether it
  is still running, and a launcher with no program name says "Not measured".
- 51z. Other antivirus products (McAfee, Norton, Avast, AVG, Kaspersky, ESET, Bitdefender,
  Malwarebytes, Sophos, Trend Micro, Avira): is the scanner's process name the one in
  `reading.js`, and is its helper in the start-up list left on and never offered?
- 51aa. Put back with a row that belongs to someone who is not signed in: the record stays,
  the screen says so and offers put back again, and it finishes once they sign in.
- 51ab. Swapping the record in (`File.Replace`) on NTFS, with antivirus watching the folder:
  no half-written record after pulling the power during Apply.
- 51ac. FIRST THING TO TRY ON WINDOWS. Apply now refuses to change anything unless the record
  it has just saved reads back through the same check put back uses, owner and permissions
  included. On a real PC that read-back has never run: if the folder lock, the file's owner
  or the JSON under Windows PowerShell 5.1 comes out even slightly differently from what the
  check expects, every Apply will stop with "The undo record could not be saved safely on
  this PC, so nothing was changed". That fails safe, but the feature would do nothing. Run
  one ordinary Apply as the built-in Administrator, as an administrator account behind UAC,
  and as a standard user who types an admin password, and see each one go through.
- 51ad. A setting held the wrong way round, made by hand: `reg add
  "HKLM\SOFTWARE\Policies\Microsoft\Edge" /v BackgroundModeEnabled /d 1` (no `/t`, so it
  is text), and `MinAnimate` set as a DWORD. Tick that row and one other, Apply: the odd row
  must say "already set on this PC in an unusual way ... left alone", the value must be
  untouched, the other row must be changed, and "Put everything back" must work afterwards.
- 51ae. A PC with a flat clock battery (date before late 2020, or set the date back by hand):
  Apply must refuse with "This PC's date is wrong ..." and change nothing; after the date is
  set it must work. Also check a record made today is still accepted after the clock is
  corrected forwards by a few hours.
- 51af. Stop the script part way (end `powershell.exe` in Task Manager during a slow restore
  point, and once more just after the first row): the screen must say changes may be
  part-made and offer put back, never "nothing was changed".

### 51 round two, second set of fixes (three fresh reviews of 819f942)

What changed (all of it tested here against the pretend Windows only; `test/lowspec/safety.test.js`
is new, and each test in it was seen to fail on the code before the fix):

- A second Apply no longer records TM Toolset's own value as "how it was before". If an
  earlier record that is still open holds the true "before" for a value, the new record
  carries it forward, so putting back in either order ends on the customer's own setting.
  The same goes for the one-a-day restore-point value after an Apply that was stopped dead.
- Put back works value by value. A setting made of two or three values (Edge, the window
  effects) goes back as far as it can; the screen names the part that did not go back and
  the record stays open for it.
- Every save of the undo record after the first is now checked. If one fails (drive full,
  folder removed), the changes made so far are put straight back, nothing is counted as
  done, and the message says so. A change Windows will not take back is named.
- The one-a-day restore-point value is only ever written or removed when it is absent or a
  number. A value of any other kind is left exactly as it is.
- Keys TM Toolset had to make are counted in the record (`k`, 0 to 8 levels) and removed
  again at put back when they are empty. Keys that were already there are never removed.
- A record already put back is refused, in the script and in main, and is not run twice.
- Put back with no answer, or an error, no longer says "nothing was changed" on trust: main
  reads the PC's records again and says what they show.
- A System Restore switch-off or frequency write that fails at put back keeps the record
  open, is shown, and is read back.
- System Restore is only believed "off" when Windows says off AND the PC holds no restore
  point. Put back switches it off again only when the single restore point is TM Toolset's
  own; otherwise it is left on and the screen says so. The question box before put back
  now says a restore point is removed in that case.
- The undo folder is never adopted. `C:\ProgramData\TM Toolset` (and `lowspec` in it) must
  be made by this run or already belong to an administrator and not be a link; otherwise
  Apply refuses, says which folder, and changes nothing.
- A record is opened once, checked while it is held open, and read through that same
  handle, so it cannot be swapped between the check and the read.
- A save is written to `<id>.json.new`, then swapped in with the old one kept as
  `<id>.json.old` until the swap is done. A cut-short save is recovered from whichever of
  the two is whole.
- A reading now also asks Windows to keep the display on, which is what holds off Modern
  Standby.
- "Restarted since the changes" no longer rests on the clock alone: the time Windows had
  been running at Apply is kept on the stick (`applied.up`), and a run of the app that made
  the changes itself never believes a restart it did not see.
- Screens: the orange button keeps its dark label inside the Low-spec PC lists; the job bar
  follows the Low-spec PC screen during "Restart" and the after reading; the result offers
  an after reading only when there is a before reading; after a put back the upgrade advice
  quotes no old figure, step 16 reads "5 changes made, then put back", and the technician's
  copy and the private Syncro note keep one line of counts; with nothing ticked the line
  above the list, the restore-point box and the note under the bar all say so, and a
  disabled Apply has its reason beside it; the small chips on these screens are 4.5 to 1
  or better on every preset; a job step's "Open" puts focus on this tab's heading; "Read
  again" moves the stage strip back; a stopped reading says "No: Quiet for 60 seconds"; the
  minutes on the page come from main.

Bench checks these fixes need on real Windows (none could be run here):

- 51ag. FIRST, with 51ac. The undo folder is now made with its permissions in one call
  (`Directory.CreateDirectory(path, DirectorySecurity)`) and its owner is checked straight
  after. On a clean PC run Apply as the built-in Administrator, as an administrator behind
  UAC, and as a standard user who types an admin password: each must go through. If the
  owner at birth is not what the check expects, every Apply stops with "The folder ... was
  not made by an administrator". That fails safe, but the feature would do nothing.
- 51ah. Make `C:\ProgramData\TM Toolset` first as a standard user (ProgramData lets any user
  make a folder), then run Apply: it must refuse, name the folder, and change nothing. Do
  the same with a junction (`mklink /J`) in its place, and with `lowspec` inside a good
  folder made by a standard user. After the folder is deleted, Apply must work.
- 51ai. The record is read while held open with sharing set to read only. Check that
  `Get-Acl` and `Get-Item` on that open file work under Windows PowerShell 5.1 (if they do
  not, every put back says the record cannot be read), and that from a second window a
  standard user can neither rename, replace nor delete the file while a put back runs.
- 51aj. `File.Replace` with a backup name on NTFS, with antivirus watching: after an Apply
  the folder holds the record and no `.new` or `.old`. Then pull the power during an Apply
  on a scrap PC: on the next start "Put everything back" must find a whole record (the
  `.new` or the `.old` promoted), never "damaged". Plant a file called
  `<id>.json.new` that is a hard link to some other file: a save must not write through it.
- 51ak. `Get-ComputerRestorePoint` on a PC with System Restore off and no restore points
  must come back empty, not as an error. If it errors, every such PC reads as "not sure",
  and System Restore is switched on and left on at put back (safe, but not what is meant).
  Also check the description text of the restore point TM Toolset makes is the one the
  script looks for, on a non-English Windows too.
- 51al. Put back on a PC where System Restore was off before: with only TM Toolset's restore
  point it is switched off again and `RPSessionInterval` reads 0 at once (if the value
  lags, the screen will say the switch-off failed and keep the record open); with any
  other restore point made since, it is left on and the screen says so.
- 51am. Keys made and removed: on a PC with no `HKLM\SOFTWARE\Policies\Google` and no
  `...\Explorer\StartupApproved\Run32`, Apply the Chrome and a 32-bit start-up row, then put
  back: the keys TM Toolset made are gone and every key that was there before is still
  there. With some other value added to a made key in between, the key must stay.
- 51an. Two Applies, then put back the older record first, then the newer; and the other
  way round. Each time every setting must end as the customer had it, read in `regedit`.
- 51ao. Set `SystemRestorePointCreationFrequency` by hand as text (`reg add ... /t REG_SZ /d
  1440`), Apply with the restore point ticked: the value must be untouched, before and
  after put back. The restore point may then be refused by Windows' one-a-day rule: the
  log must say it was not made.
- 51ap. Fill the Windows drive (or deny write on the undo folder part way) so a later save
  fails: the changes made so far must be put straight back, the screen must say "put
  straight back, so nothing is changed now", and no step is ticked.
- 51aq. Modern Standby laptop (`powercfg /a` shows S0 Low Power Idle), screen set to turn off
  after 1 minute, on mains: the PC must stay awake through settle and reading
  (`powercfg /requests` shows TM Toolset under DISPLAY and SYSTEM), and sleep normally
  once the reading ends or is stopped.
- 51ar. The clock: Apply, then set the clock forward two hours without restarting and press
  Refresh, then close and reopen TM Toolset: it must still say "Restart needed". Then set
  the clock back a day, restart, and open TM Toolset within a few minutes: the after
  reading must be offered. (Known gap: clock set back AND the app opened later after the
  restart than Windows had been running at Apply reads as "not restarted"; restart again.)
- 51as. Windows PowerShell 5.1 and one-item lists: each value in the record now carries a
  `k` number, and put back answers with a `parts` list for each setting. Check a one-value
  setting (Widgets) still saves and reads back (51ac), and that a one-part answer still
  reaches the screen as a list (5.1 can flatten one-item lists when it writes JSON).
- 51at. A setting that goes back in part: after Apply, change one of the two Edge values by
  hand, then put back: the screen must name the part left alone, the other part must be
  back, and "Put everything back" must be offered again.

For the owner to decide:
- The job bar and the Low-spec PC screen can still both show an orange button at the
  "choose changes" stage when earlier steps of the job are open (bar "Done, next step",
  screen "Apply 6 changes"). During "Restart" and the after reading this is now put right.
  An earlier decision keeps the bar on the job's next step at that stage, so the remaining
  fix is a look change: draw the bar's button plain while the Low-spec PC tab is showing.
  Needs a sample first; not built.
- Put back switches System Restore off again when it was off before and the only restore
  point is TM Toolset's own, which removes that restore point. The question box now says
  so. If it should never be switched off again (left on, and said), that is a small change.
- Oaklands' green button with its black label measures 4.11 to 1 everywhere in the app,
  and the ordinary option chips beside the job title measure about 4.0 on the light
  presets. Both are app-wide, older than this feature, and were left alone.
- A job step's "Open" leaves focus on nothing in the other tabs too (older, app-wide). It
  is put right for the Low-spec PC tab only.
- With nothing ticked, or nothing to offer, the Apply button now reads "Go on without
  changes" (it asks first, changes nothing, and leads to the restart and the after reading,
  so the job still gets its figures). The review said the fault was real but the way out
  was the owner's to choose. It is one button label and one question box; say if it should
  go, or read differently.
- A step whose reading is running shows "Reading under way" in the job's step list. The
  review also asked for a sign on the Overview outside a job: not built, as that would be a
  new piece of screen and needs a sample first.
- "Using now" is what each row holds when the list is read, and the note says so. The sample
  said "held in the before reading". The two are the same when the list follows the reading.
- A row whose setting is held in an unusual way is still offered and ticked in the list, and
  is only refused (with nothing changed) when Apply is pressed. Not offering it at all, with
  a line under "not offered", would be kinder; it changes what the list shows, so it was
  left for a say-so.
- Where Windows will not say whether System Restore is on, the tick box stays ticked and
  carries a note. Leaving it unticked there instead is a one-word change if preferred.
- The scan card sits under Windows 11 readiness. Report lines appear only within 12 hours of
  the work. "Low-spec changes" also replaces "Startup items" in New PC setup.

### 51 round three (three faults from the final check of 41860f9, and the shared folder)

What changed (tested here against the pretend Windows only; nothing has run on a real PC).
Each new test was seen to fail on 41860f9 first.

- The after reading waits for the "same person?" check. Asked before the check was back, it
  used to start for whoever was signed in. `lowspec:startReading` now waits for the check as
  the self-starting reading does (and asks for it, if nobody has yet). A check still on its
  way when the run moves on (put back, a new Apply, another job) is dropped when it answers,
  and a reading that was waiting for it does not start.
- A restore point that cannot be made: what was done to make it is read back from Windows
  before anything is said. If System Restore was off before and will not go off again, or the
  one-a-day setting has not gone back, the undo record is kept (with no settings in it), the
  message says exactly what is still in place, and "Put everything back" finishes the job.
  "Nothing was changed" is said only when that is so. Put back and this path now share one
  routine for switching System Restore off (`Undo-LsSystemRestore`).
- Other places a record could be dropped or closed with something of ours still in place:
  - put back where Windows will not say whether System Restore is on: the record stays open;
  - put back where a value cannot be read at all: no longer called "changed since"; the
    record stays open and the next put back finishes it;
  - a key TM Toolset made that Windows will not remove: put back keeps the record open, and
    an Apply whose setting was refused keeps that row in the record ("part");
  - a lost record where putting straight back itself failed: reported as not put back;
  - a result card for an Apply where every setting was refused but a restore point was made
    or System Restore switched on no longer begins "Nothing was changed".
- A second Apply that loses its record now puts back only what IT changed. A value an
  earlier Apply set, whose own record is still open on the PC, is left exactly as it was,
  under that record, which still puts it back to the customer's own setting. The message
  says the earlier changes are still in place. Only if the earlier record has gone too (the
  whole folder was removed) is that value put back with the rest, and the message then says
  how many (a count only).

Left as it was, on purpose (owner's call, already listed above): where it was not sure that
System Restore was off before, it is switched on, left on for good, said so, and no record
is kept for it; and put back that finds somebody else's restore point leaves System Restore
on and closes the record.

The shared folder, `C:\ProgramData\TM Toolset` (read through, not run on Windows):
- The scam quarantine makes `TM Toolset` and `Quarantine` as ordinary folders (ProgramData's
  own permissions, so standard users may add to them) and locks only each job folder and
  each quarantined file. Low-spec then finds `TM Toolset` owned by an administrator but
  loose, and tightens it: administrators and Windows full control, users read only, nothing
  inherited. `Quarantine` picks the tighter rules up by inheritance; the job folders and the
  quarantined files keep their own stricter rules. Nothing is moved or deleted.
- The quarantine runs elevated, so afterwards it can still make job folders, write, put a
  file back and delete: administrators keep full control. Its own check looks only at the
  job folder.
- Every Apply would refuse (nothing changed, message naming the folder) on such a PC in two
  cases: the folder the quarantine made is owned by a person's own account, not by the
  Administrators group (see 51au: likely on a PC with UAC switched off, or under the
  built-in Administrator account), or a standard user made `lowspec` inside the loose folder
  before low-spec first ran. Both fail safe. The message tells the technician to delete the
  folder "if nothing in it is wanted": on such a PC it holds the quarantine, so that advice
  is wrong there. Scam fixes are switched off in this version, so the quarantine cannot make
  the folder yet; this matters from the release that switches them on.
- Not changed here: trusting a folder owned by the technician's own administrator account is
  only safe where that account has no unelevated half (UAC off), and that needs a real
  Windows to prove. If 51au shows the refusal, the smallest fix is for the quarantine to
  make `TM Toolset` the way low-spec does (owner Administrators, locked from the start).

Still to do on the bench, a real Windows 11 PC (and Windows 10 where it says):
- 51au. The shared folder, quarantine first. On a PC with no `C:\ProgramData\TM Toolset`:
  make that folder and `Quarantine` inside it from an elevated PowerShell with
  `New-Item -ItemType Directory` (as the quarantine does), put a file in it, then note the
  owner (`(Get-Acl 'C:\ProgramData\TM Toolset').Owner`). Run Low-spec Apply: it must work,
  the owner must be `BUILTIN\Administrators`, and a standard user must no longer be able to
  make a file in `TM Toolset` or `Quarantine`, while the file put there is still readable
  and deletable from the elevated window. Repeat signed in as the built-in Administrator,
  and on a PC with UAC switched off: if the owner there is the person's own account, Apply
  will refuse with the "was not made by an administrator" message. Say if it does.
- 51av. A restore point that fails where System Restore was off: switch System Restore off,
  delete all restore points, set the Volume Shadow Copy service to Disabled, then Apply with
  the restore point ticked. The message must not say "nothing was changed" unless System
  Restore reads off again afterwards (System protection); if it is still on, "Put everything
  back" must be offered and must switch it off once the service is back to Manual.
- 51aw. A second Apply that loses its record: Apply two settings, then Apply two more with
  the Windows drive filled part way (as 51ap). The first Apply's settings must still be
  switched off, its record must still be offered, and putting it back must end on the
  settings as they were before either Apply.
- 51ax. The after reading and the wrong person: Apply as one person, restart, sign in as
  another, open TM Toolset and press "Take the after reading" as fast as it can be pressed.
  It must refuse with "A different person is signed in", and no reading may start by itself.
- 51ay. A key that will not go: Apply "Google Chrome: staying on when closed" on a PC with no
  `HKLM\SOFTWARE\Policies\Google` key, then in Regedit deny Delete on that key to
  Administrators and SYSTEM, and put back. The setting must read as back, the record must
  stay offered, and after the Deny is removed the next put back must remove the key.

### 51 round three, second set of fixes (a fresh check of c03f1af)

A fresh checker attacked the round-three fixes and found three more low faults and four
wordings. All were reproduced here first (pretend Windows only: nothing ran on a real PC),
then fixed, each with a test that fails on c03f1af.

What changed:
- A key TM Toolset made that Windows will not remove no longer makes put back call the
  setting "failed" / "left as it is". The setting IS back, and put back now says so: the
  row counts as put back, "Restart to finish" is shown, and one extra sentence says an empty
  registry key could not be removed and that the undo record stays for another try. Tried
  again with the key still stuck, the row says the setting is already back and the key is
  still there. In the script the row carries `keyLeft`; its parts go on telling the truth
  about the values. An Apply row Windows refused whose made key would not go is now
  "refused / key" (the setting is as it was), not "part-changed". A lost-record Apply that
  leaves such a key counts it (`keys`), keeps the record if it can, and does not say
  "nothing is changed now".
- The after reading and the same-person check: when the run moves on (put back, a new
  Apply, another job) a check still on its way is now forgotten at once, not only dropped
  when it answers. So "Take the after reading", and the reading that starts by itself,
  always wait for a check about the changes on the PC now (a fresh one is asked if need be).
  Before, a put back that stopped with an error while the first check was still out let the
  after reading start for a different person.
- A restore point that fails where it was NOT known whether System Restore was on: what is
  said is now what Windows says afterwards, not what the switch-on reported. A switch-on
  that reported an error yet took is said as "switched on and still on" (it used to say
  "nothing was changed"). One that reported nothing yet did not take is not called switched
  on. Where the switch-on reported an error and Windows will not say either way, the message
  says exactly that. It is still never switched off on a guess, and no record is kept for it
  (the owner's existing decision). If a record is kept anyway (for the one-a-day setting),
  it now says truthfully that System Restore was switched on.
- Wordings:
  - "so it was not switched off" is now said only when the switch-off was not tried. Where
    it was asked for and Windows then will not answer, both Apply and put back say "TM
    Toolset asked Windows to switch it off again, and Windows will not say whether it is off
    now" (script word `tried`; the record stays open, as before).
  - A lost-record Apply that could not save its record again, while the first copy is still
    on the PC and open, now names that record instead of saying none could be kept.
  - The one-a-day setting left lifted after an Apply that otherwise worked is now said on
    the result card (the record was already kept for it), and in the lost-record message.
  - An undo record with no finished change in it (System Restore switched on for a restore
    point that then failed) is no longer described as "changed 0 settings": the strip and
    the question say "TM Toolset made a change on this PC that has not been put back (for
    example, System Restore switched on)", and the button says "Put it back".
  - Put back where it was not sure System Restore was off before: "left on" is no longer
    said if Windows says it is off by then (the customer switched it off since).
- The shared folder was read through again (lowspec.ps1 New-LsFolder / Set-LsFolderLock,
  scam act.ps1 New-TmLockedFolder / Invoke-Quarantine). Nothing to add to what is written
  under round three above, and nothing was changed: it needs 51au on a real Windows.

Checked with the checker's own probes (pretend Windows): 375 System Restore cases, no case
where something of ours is in place with no record, none where the message says "nothing
was changed" while it is, none where the one-a-day setting is left unmentioned (was 30 and
54 cases). The 17 cases still flagged are the record being KEPT when the switch-off took
but Windows would not say so: the safe side. 196 lost-record cases: unchanged from the
checker's own run.

Still to do on the bench, a real Windows 11 PC:
- 51az. The key that will not go, on screen (with 51ay): after the put back the card must
  say "1 setting put back", "Restart to finish", and that an empty registry key could not be
  removed; "Put everything back" must still be offered. It must NOT say "Windows did not
  accept the change back" or "To do it by hand".
- 51ba. Whether `Enable-ComputerRestore` can report an error and still switch System Restore
  on (try it with the Volume Shadow Copy service Disabled, and with System Restore switched
  off by Group Policy). After a failed restore point, compare the message with what System
  protection shows: they must agree.
- 51bb. An undo record with no settings in it (51av, where System Restore will not go off
  again): the strip on the Low-spec PC tab must not say "changed 0 settings".

### 51 round four (a table of what may be said, standing sweeps, four faults)

Three rounds running a fresh check found one more message that said more than was read
from the PC. This round the rule was written down and put under test, so the next such
message fails a test instead of waiting for a checker.

- The table: `test/lowspec/said-table.js`. Every sentence main can say after Apply, after a
  restore point that was not made, after a lost undo record and after put back, about
  System Restore, the one-a-day setting, registry keys made, the undo record and the rows,
  each with the facts that must have been READ from the PC for it to be true. A sentence
  that makes such a claim and is not in the table is itself a test failure, so new wording
  cannot be added without saying what it needs.
- The sweeps: `test/lowspec/sweep.ps1` drives the real `lowspec.ps1` (Invoke-LsApply,
  Invoke-LsPutBack and all they call) against a made-up registry and a made-up System
  Restore that can be on, off, silent, lying or failing at each step; `sweep-lib.js` passes
  the script's real answers through the real `src/main/lowspec/index.js` and judges every
  sentence of the reply, the result card, the log lines, the status line and the put-back
  reply against the table and against what the made-up PC really holds. 7,392 System
  Restore cases (`sweep-sr-1..6`), 2,484 lost-record cases (`sweep-lost-1..3`) and 336
  two-Apply cases (`sweep-two-1`): ten files of 34 to 42 seconds each, two at a time.
  `said.test.js` holds one small direct test per fault below.
- Fault 1, "System Restore is on" said when it was off or not known. The script's
  `restore.switchedOn` used to mean "the switch was asked for"; it now means "Windows was
  read as on afterwards". Where it was not read, the message says TM Toolset asked Windows
  to switch it on and Windows will not say whether it is on now. The advice at the end of a
  failed restore point ("try again now that System Restore is on" / "switch System Restore
  on in Windows and try again") is said only where that state was read.
- Fault 2, "switched on for it and is still on" on the switch's word alone. Where Windows
  does not answer the read-back, the word is `unsure` (or `kept-unsure` at put back),
  whatever the switch reported.
- Fault 3, "Same person signed in" shown when it was never checked. It is now said only
  when the check after the restart answered yes (`figures.who: 'same'`). With no answer the
  after reading does not start by itself; started with the button, its fairness line, the
  saved reading, the method note, the Syncro note and the job step all say the person was
  not checked.
- Fault 4, the ProgramData folder removed between two Applies. Main can tell from what it
  already keeps: the stick notes the first Apply as not put back, and the PC's list of
  records no longer has it. The status line says so before the second Apply, the second
  Apply's reply says so (whatever else happened), "Put everything back" is not offered for
  it, and a put back asked for it answers plainly. The advice is by-hand steps or the
  restore point the stick noted. Nothing is guessed about which settings are still off.
  Limit: once a second Apply has worked, the stick's note is of that Apply, so the missing
  first record is said on that Apply's result card and not again afterwards.
- Also found by the sweeps and put right: "nothing was changed" said after no answer from
  Windows (not read: it now says no new undo record is on the PC and that TM Toolset changes
  no setting before one is saved); "so nothing is changed now" after a lost record while an
  earlier record was still open; the Windows-would-not-list-restore-points case said "there
  is now one that TM Toolset did not make" (now `kept-nolist`: "there may be one"); the
  one-a-day setting said nothing when Windows would not let it be read back; a restore
  point not made because the undo record could not be saved was blamed on System Restore.
- No look-and-feel change: no CSS or HTML was touched, no channel added (418 and 418).

Nothing here ran on Windows. The made-up System Restore answers the way the sweep tells it
to; whether real Windows ever behaves in each of those ways is what the bench is for.

Still to do on the bench, a real Windows 11 PC:
- 51bc. Right after `Enable-ComputerRestore` on a PC where System Restore was off, does the
  read-back (`Get-LsSystemRestoreOn`) answer at once, or is there a delay in which it still
  reads as off or gives nothing? If there is a delay, the message will say "Windows will not
  say whether it is on now" where a moment later it could have: note how long it takes.
- 51bd. Make changes, restart, then start TM Toolset while Windows is slow to answer the
  check (or with the undo record renamed away for the test, then put back): the after
  reading must not start by itself, the button must still work, and the result must carry
  "Whether it is the same person as when the changes were made was not checked".
- 51be. Make changes, delete `C:\ProgramData\TM Toolset\lowspec`, then open the Low-spec PC
  tab: the line under the readings must say the undo record can no longer be found, with
  the by-hand advice and the restore point's time, and "Put everything back" must not be
  offered. Apply again with other settings: the result card must repeat it.
- 51bf. With the Windows drive full (or the folder made read-only) so the undo record cannot
  be saved, tick "Create a System Restore point first" and Apply: the message must begin
  "The undo record could not be kept on this PC, so no System Restore point was made" and
  System protection must show what the message says about it.

### 51 round four, second set of fixes (a fresh check of 4f7046a)

The fresh check found one blocking fault: "The undo record ... can no longer be found on
this PC" was said while the record was still on the PC (its file held open by another
program, or damaged, or its folder no longer administrators-only). Main took "not in the
list of records that read" to mean "gone": the button was removed, a put back was refused
without asking the script, and a second Apply repeated the sentence.

- The script now says what it READ of the undo folder, not only which records read.
  `lowspec.ps1` `Get-LsRecordStore` (used by `list`): `store.folder` is `none` (Windows said
  the folder, or the folder it is in, does not exist), `ok` (administrators-only and
  listed), `unsafe` (there, not confirmed administrators-only) or `unread` (Windows would
  not say, or would not list it); `store.unread` names each record file that is there and
  did not read, with why (`busy`, `json`, `owner`, `link`, `spare`, `more` ...; in an
  `unsafe` folder the files are looked at by name only, never opened, and each record
  with a file there is named with why `folder`, so "still on this PC" is read too);
  `store.more` is true when there are more files than are named (over 200). `Test-LsThere`
  answers "is it there?" as yes, no (only on Windows' own item-not-found error) or not known.
- `Read-LsRecord` (put back, and the check after a restart): a folder that does not exist
  now answers `missing` (it used to answer `folder`, which was worded as "could have been
  written by someone other than an administrator"); in a folder that is there and not
  administrators-only, the record's file is looked for by name: `folder` only when it is
  there, `missing` when Windows says it is not; a record whose only copy is a spare
  (`.new` / `.old`) that does not read answers `spare`; a file or folder Windows will not
  say anything about answers `busy`.
- Main (`index.js` `onPc`) gives each record one state from those answers: open, back,
  gone, busy, unsafe, damaged or unknown. "Gone" needs Windows to have said so (no folder;
  or the folder listed whole without the record; or the script looked for the file by name
  and it is not there). What follows from each:
  - gone: as before ("can no longer be found", by-hand advice, no button).
  - busy: the button stays, put back asks the script (which checks again and says to wait),
    the status line says TM Toolset could not read it just now.
  - damaged / unsafe: said as that ("is still on this PC, but ..."); the button stays and a
    put back asks the script, which refuses with the matching sentence; an unsafe folder
    that is put right makes the record usable again.
  - unknown (folder would not list, or the record is past the 50 newest): the button stays,
    and the status line says it could not be checked.
  What the script says of a record at put back or at the check after a restart is kept
  (`told`), so the status line agrees with the reply from then on.
- The same mistake in three other places: an Apply or a put back that never answered used
  to conclude from a list that was not whole ("there is no new undo record", "the undo
  record is no longer on this PC"); both now say the records could not be read when that
  is so. "... put back as well, because the undo record for it is no longer on this PC" now
  says "because TM Toolset could no longer read the undo record for it on this PC" (the
  script only knows it did not read).
- Tests. `sweep.ps1 -Kind rec` and `sweep-rec-1.test.js` (about 8 seconds): one Apply's
  record put in 21 states on the made-up Windows (whole; held open; overwritten; cut
  short; edited; file, folder or ProgramData folder removed; folder, parent or file owned
  by a standard user; folder owned by a standard user with the record deleted from it;
  folder writable by users; folder that will not list; Windows will
  not say; only a good, bad or held spare copy; 60 and 210 newer records; already put
  back). The real script reads each, makes a second Apply in that state, and reads again
  when the state has passed; the real message code is walked through nine moments (after
  Refresh; put back pressed; put back unanswered; after a restart before any list; put
  back pressed then; a second Apply; a second Apply unanswered or failed; after the state
  passed), twice (with and without a restore point): 348 moments, each sentence held to
  the table, with rules that the button is offered whenever the record is whole, that a
  put back asks the script whenever the file is there, and that each state is named as
  itself. `said.test.js` has four direct tests (held open, damaged, not
  administrators-only, really gone) and `catalogue.test.js` one for `store`. With the new
  tests laid over 4f7046a and over f20f4d4, all of them fail there.
- Not done (was marked non-blocking): after a second Apply has worked, the warning about
  the first Apply's record is on that Apply's result card only and is not kept past a
  restart. And "System Restore is on" resting on a restore point made after the switch
  when the read-back gives nothing still needs a real PC (51bc).
- Known limit: a record whose only copy is a spare that does not read (`spare`) is worded
  like a held file ("could not read it just now ... Press Refresh in a moment") and keeps
  saying so; put back keeps refusing with "wait a moment". It never says "cannot be found".
- Test harness only: the limit on one stand-in script run in `test/lowspec/helpers.js` went
  from 60 to 110 seconds. The longest case in `undo.test.js` (every setting from every
  state) took 52 to 58 seconds here and timed out once the build machine slowed late in
  the session; with the limit lifted it took 58 seconds on this code and 66 on 4f7046a,
  so it is the machine, not this change. No assertion changed.
- No look-and-feel change: no CSS or HTML touched, no channel added (418 and 418).

Nothing here ran on Windows. On the bench, a real Windows 11 PC:
- 51bg. Make changes, then hold the undo record open with no sharing (PowerShell:
  `$f = [IO.File]::Open('C:\ProgramData\TM Toolset\lowspec\<id>.json','Open','ReadWrite','None')`)
  and press Refresh: the line must say "TM Toolset could not read it just now (another
  program may have it open)", "Put everything back" must still be there, and pressing it
  must say to wait. `$f.Dispose()`, Refresh, put back: everything goes back. Does antivirus
  or the search indexer ever hold the file like this by itself?
- 51bh. Make changes, overwrite the record file with a few letters (as an administrator),
  Refresh: "is still on this PC, but it has been changed and can no longer be trusted".
  Never "can no longer be found".
- 51bi. Make changes, give a standard user ownership of `C:\ProgramData\TM Toolset\lowspec`
  (or add Users: Modify), Refresh: "is still on this PC, but it could have been written by
  someone other than an administrator". Put the owner and permissions back, Refresh: "The
  undo record is saved on this PC" and put back works.
- 51bj. `Test-LsThere` under Windows PowerShell 5.1: `Get-Item -LiteralPath <a path that
  does not exist> -Force -ErrorAction Stop` must throw an `ItemNotFoundException` (so a
  removed file or folder reads as "not there"), and a path that exists but may not be read
  must NOT (so it reads as "not known"). If 5.1 wraps the error differently, a removed
  folder would be worded as "could not check" instead of "can no longer be found": safe,
  but check it. Also `Get-ChildItem -Force -ErrorAction Stop` on the folder with an entry
  that cannot be read.
- 51bk. With 51be (folder deleted): after a restart, before opening the Low-spec PC tab's
  list, the note must already say "can no longer be found" (it used to say "could have
  been written by someone other than an administrator" if put back was pressed first).

### 51 round five (what is said LATER must still be true of the PC then)

The check of f927380 found one blocking fault and one more, both of the same kind: a
sentence that was true when it was first made was said again later, from the stick's note,
after the PC had changed.

- **A restore point named after TM Toolset's own put back removed it.** System Restore off;
  Apply with the restore point ticked (switched on, point made); "Put everything back" with
  one per-user row left (that person signed out): the card says "System Restore was off
  before, so it has been switched off again" (which deletes every restore point) and the
  record stays open; the undo folder is then removed, or the record damaged: the status
  line still ended "... or use the System Restore point made at 10:00."
  Fixed in `src/main/lowspec/index.js`:
  - `putBack()`: when the script answers that System Restore is off again (`systemRestore`
    `back` or `already`), the stick's note of a restore point is cleared (for the Apply put
    back and for every earlier one of the run): no later line names one.
  - `applyLine()` / `lostText()` / `noteRp()`: the Apply's own reply still says "a System
    Restore point was made at HH:MM" (it has just been made). Every LATER line knows of it
    only from the stick, so it says "A System Restore point was made at HH:MM. It can be
    used only if Windows still has it." or "..., or use the System Restore point made at
    HH:MM, if Windows still has it."
  - A put back refused for a record that is gone, and the note of the check after a
    restart, never knew of any restore point: "... or use a System Restore point from
    before the changes, if Windows has one."
  - Apply stopped because the undo record could not be kept, and System Restore was then
    asked to go off again with no answer from Windows: "A System Restore point had already
    been made. It can be used only if Windows still has it."
- **"The low-spec changes have been put back" while an earlier Apply was still in place.**
  Apply (2 changes); undo folder removed; second Apply (1 change); put back: the card, the
  result and the Syncro note all read as if everything were back. Fixed:
  - `src/main/lowspec/store.js` `cleanEntry`: the stick's entry for the PC keeps
    `earlier: [{ at, done, record, lost, restorePoint, restoreAt }]` (at most 6): each
    earlier Apply of the run that TM Toolset has no note of putting back. Counts, times and
    the record's own id only. It is kept past a second Apply and past a restart, and an
    entry goes only when that Apply is put back whole (or a new job starts on the PC).
  - `index.js` `keepEarlier` (at a new Apply, and at a new before reading),
    `syncEarlier` (after every read of the PC), `earlierCounts`, `earlierSaid`: the put
    back card, the status line and a later Apply's reply each say, per earlier Apply, that
    its changes have not been put back and what to do (three wordings: the record is on
    the PC; when last looked it could not be used; not looked at yet since the restart).
    `offered()` offers "Put everything back" for an earlier Apply whose record is whole.
    An earlier Apply put back in part keeps, as its count, what was left (so "N earlier
    changes not put back" stays true), and its own card does not repeat the sentence.
  - `src/main/lowspec/result.js`: headline "The low-spec changes made last have been put
    back, but N earlier changes could not be put back / have not been put back, ...", what
    to do in the sub-line (or after the list when figures are shown), the list of what was
    done, the Syncro note, and one line for the customer ("We switched off N things this
    computer does not need."). `counts.earlier`, `counts.earlierLost`.
    Under "Done between the two readings" an earlier change is listed only if it was made
    after the before reading (a new before reading taken with the change in place does not
    make it something done in between); what to do about it is said either way.
  - `status.earlier { changes, lost }`; `src/renderer/jobs-ui.js` `lsSync`: the job step
    note reads "N changes put back, N earlier not put back" (never plainly "put back");
    `jobs-store.js` / `jobs-data.js` allow the word "earlier" in a step note;
    `report-build.js` counts earlier changes as work done on the PC.
- **The table is now held clause by clause** (`test/lowspec/said-table.js`): every "and",
  "or", "so", "because" part, and every button, restore point or record a sentence points
  to, needs its own fact, and a fact about the PC is judged against the made-up PC as it
  is at THAT moment (facts marked `now`), also for a card left on screen from an earlier
  action. A sentence built on the stick's note must be worded as a memory. Clauses
  tightened: "a System Restore point was made at ..." (needs a restore point of ours on the
  PC now, or the conditional wording); "Undo record started ..." (the script said so, the
  record was saved and nothing had been written); "System Restore point made: ..." (made in
  this Apply); each row's "Switched off" / "Already ..." log line; every "press Put
  everything back again" (the button is offered for a record that is whole); "... will not
  use it" / "cannot undo them" (the button is NOT offered for that record); "Nothing was put
  back" (the PC is unchanged by that put back); "sign in as that person" (the row is still
  changed and that person is signed out); "From the undo record on this PC" (read in this
  put back); "The undo record is saved on this PC" (read whole at the last look); the
  result's "put back" lines (no earlier Apply in place); "nothing that TM Toolset recorded"
  (the stick holds no Apply).
- **What the tighter table turned up, each fixed in `index.js`:**
  1. A damaged or not-administrators-only record: the line said "Put everything back" will
     not use it while the button was still held out for it (`offered()` now leaves it out;
     it comes back when the folder is put right).
  2. The note of the check after a restart went on saying "The undo record on this PC could
     not be read, so this was not checked" after a Refresh had read the record whole
     (`status()` now drops that note and checks again).
  3. "The System Restore point had already been made." where System Restore was then asked
     to go off again and Windows gave no answer (worded as conditional, above).
  4. The status line "..., and a System Restore point was made at HH:MM." from memory on
     every later screen (the blocking fault's own sentence, in its ordinary form).
- **Tests.** `sweep.ps1 -Kind seq` and `sweep-seq-1.test.js` (about 15 seconds): 40 whole
  runs on the made-up Windows with the real script and the real message code (an Apply, a
  put back with the person signed out, the undo folder kept, removed, overwritten or made a
  standard user's, a second Apply, restarts, Refresh, put back again, the person signing
  in; System Restore on or off before; with and without the restore point). After EVERY
  step everything on screen (reply, status line, cards still shown, the note after a
  restart, the result page, the Syncro note) is held to the table against the PC as it is
  then: 436 moments. `said.test.js` has 11 new direct tests (6, 7, 8 and 9), `result.test.js`
  two and `pivot.test.js` one; `pivot-ui.test.js` checks the job step note. With the new
  test files laid over f927380: the whole-run sweep finds 623 faults in 40 cases, the
  record sweep 187, and 15 direct tests fail (10 in `said.test.js`, 2 in `result.test.js`,
  1 in `pivot.test.js`, 2 in `ipc.test.js`). The housekeeping test passes there because
  `helpers.js` is itself a test file; with f927380's own `helpers.js` the folder stays.
- **Housekeeping.** `test/lowspec/helpers.js` (`made`, `tmpDir`) and `sweep-lib.js`
  (`workDir`) remove, at `process.on('exit')`, the temporary folders that process made
  (synchronously, their own paths only). No assertion changed.
- No look-and-feel change: no CSS or HTML touched, no channel added (418 and 418).

Known limits (said, not fixed):
- Between something else changing the undo folder and TM Toolset's next read of it, the
  lines about the record stand on the last read ("The undo record is saved on this PC").
  Refresh, a put back or a restart reads again.
- An Apply that never answered leaves no note on the stick, so the result page says "Done
  on this PC: nothing that TM Toolset recorded" while a record of it may be open on the PC.
  The Low-spec PC tab does say so and offers "Put everything back".
- After a put back is refused because the record is gone, nothing on that card says
  whether System Restore was left switched on by the Apply (the Apply's own reply did).
- The stick keeps at most 6 earlier Applies per PC and job; a seventh would drop the oldest.

Nothing here ran on Windows. On the bench, a real Windows 11 PC:
- 51bl. System Restore off, no restore points. Tick the restore point, make two changes
  (one per-user). Sign that person out (use a second administrator), "Put everything back":
  one row left, "System Restore was off before, so it has been switched off again". Check
  in System Protection that it is off and there are no restore points. Then delete
  `C:\ProgramData\TM Toolset\lowspec` and press Refresh: the line must end "switch each
  setting back on by hand in Windows." with no restore point named.
- 51bm. System Restore already on. Same run: after the put back the line must say "A System
  Restore point was made at HH:MM. It can be used only if Windows still has it.", and
  after deleting the folder "..., or use the System Restore point made at HH:MM, if Windows
  still has it." Check rstrui.exe really lists it.
- 51bn. Make 2 changes; delete the undo folder; Refresh; make 1 more change; "Put
  everything back": the card must say the 2 earlier changes can no longer be put back and
  to switch them back by hand; the result must read "The low-spec changes made last have
  been put back, but 2 earlier changes could not be put back"; the Syncro note the same in
  counts. Restart TM Toolset: the status line and the result still say so.
- 51bo. Make 2 changes, then 1 more (both records on the PC). "Put everything back" once:
  the card says the 2 earlier changes are not put back and to press again; press again:
  everything is back and the result says "The low-spec changes have been put back".

### 51 round five, second set of fixes (a fresh check of c51d529: counts, and "was saved")

The check of c51d529 found two more blocking faults of the same family: something the stick
remembered was said as if it were still true of the PC.

- **A wrong count of earlier changes "not put back".** Apply two changes (Edge; see-through
  windows for one person); that person signs out; "Put everything back" says "1 setting put
  back. 1 left as it is."; they sign in, Refresh, a second Apply (Widgets). One of the first
  Apply's settings was still changed, but the result, the Syncro note, the customer's line,
  the status, the put back card and the stick all said 2 (also past a restart, and the same
  after: put back in part, restart, new before reading). Fixed:
  - `src/main/lowspec/index.js` `putBack()`: the stick's note of a put back keeps `still`:
    how many of the rows it left are still as TM Toolset set them (left because that person
    was signed out, or Windows refused). A row left because somebody has changed it since is
    not TM Toolset's to undo and is not counted.
  - `keepEarlier()` (at a second Apply and at a new before reading), `noted()`, `notes()`,
    `leftOf()`: an Apply that was put back in part is noted with `done` = what is still not
    put back and `of` = how many it made; with none left, no note is kept.
  - `noteWhat()`: the record sentences say "the 1 change left of the 2 TM Toolset made on
    this PC at HH:MM on D Mon YYYY" for such an Apply.
  - `offered()`: "Put everything back" is offered with the number of settings the record
    holds (`of`), which is what the page's "TM Toolset changed N settings" says.
  - `saveReading('before')`: a new before reading starts a new run, so the cards of the last
    Apply and the last put back are dropped (they were of the run before).
  - `src/main/lowspec/result.js`: "N low-spec changes made, then put back (1 left as it
    is)" in the list of what was done; after a put back that left some, the customer's line
    is "We switched off N things this computer does not need." for those still switched off
    (it used to say nothing).
  - `src/renderer/jobs-ui.js` `lsSync`: the job step note after a put back that left some is
    "N changes made, L not put back", or with earlier changes "B put back, L not, K earlier
    not put back" (never plainly "put back").
  - `src/renderer/report-build.js` `lowSpecFacts`: with no Apply noted for the new run, the
    earlier changes still count as work of this job while main says when they were made
    (`status.earlier.at`).
- **The Syncro note said "Undo record saved on the PC." after TM Toolset itself had read
  that record as gone.** Apply; the undo folder removed; Refresh. Fixed in `result.js` and
  `index.js` `result()` (`lastLost`):
  - while nothing says otherwise the note reads "Undo record was saved on the PC when the
    changes were made." (the stick's memory, in the past tense);
  - once the PC has said the record is gone, damaged or not administrators-only: "The undo
    record for them could not be used when TM Toolset last looked. Switch them back by hand
    in Windows if they are not wanted.", and the result page tells the technician "TM
    Toolset could not use the undo record for the 2 changes when it last looked, so “Put
    everything back” does not undo them. To undo them, switch each setting back on by hand
    in Windows.";
  - the stick keeps one word of that (`applied.lost`: gone, damaged or unsafe), so it is
    still said after a restart, before the PC has been read again (`syncEarlier`,
    `lastLookedText`), and "Put everything back" is not held out for that record until a
    read finds it whole again.
- **The Apply's own card and the restore point** (the check's non-blocking note). The card
  kept "a System Restore point was made at HH:MM" after somebody else switched System
  Restore off, or Windows deleted the point. Now only the Apply's own reply says it that
  way; the card kept on the page (`applyResultNow()`) says it as the status line does: "The
  undo record is saved on this PC. A System Restore point was made at HH:MM. It can be used
  only if Windows still has it."
- **The table** (`test/lowspec/said-table.js`): a COUNT is now a claim. Every sentence that
  counts changes not put back, things switched off, or settings left needs the fact that
  that many settings of that Apply are still changed on the made-up PC at that moment
  (`earlier.inPlace`, `earlier.lastLost`, `earlier.lastThere`, `note.count`, `last.left`,
  `report.count`); "the undo record was saved" needs `record.wasSaved`, which fails once the
  PC has said the record is lost. New must-say and never-say rules: the Syncro note and the
  result must say "could not be used ... by hand" once the last Apply's record was read as
  lost; nothing may say "saved" of it then; the customer's lines must count what is still
  switched off; "put back" is never said of an Apply without "(N left ...)" when its put
  back left a setting. The customer's report lines are now held to the table too.
  Tightening the table turned up, beyond the two faults above: the customer's report said
  nothing after a put back that left settings switched off; "N changes made, then put
  back" in the technician's list and the job step note with nothing about what was left;
  after a restart, "Put everything back" was offered again for a record the stick had been
  told was gone, until the first read; after a new before reading main still handed the
  page the cards of the Apply and put back of the run before.
- **Tests.** The whole-run sweep (`sweep.ps1 -Kind seq`, `sweep-seq-1.test.js`, about 20
  seconds) now has 19 scenarios, 76 runs: added a put back that left a row followed by a
  second Apply (with and without Refresh), then the folder gone; the other order (put back in
  part, restart, new before reading); two Applies with the first put back in part; the first
  record gone, the second put back, a new before reading; one Apply with the folder removed;
  System Restore switched off by somebody else; our restore point deleted. `said.test.js` has
  10 new direct tests (10, 11 and 12), `result.test.js` two, `pivot.test.js` two, and
  `pivot-ui.test.js` checks the new step note. With the new test files laid over f927380 all
  14 new direct tests fail and the whole-run sweep finds 2,594 faults in 76 cases (many are
  the old sentence "Undo record saved on the PC." itself); over c51d529 the same 14 fail and
  the sweep finds 2,004.
- No look-and-feel change: no CSS or HTML touched, no channel added (418 and 418).

Known limits (said, not fixed):
- The "Put everything back" strip says "TM Toolset changed N settings" with the number the
  record holds. After a put back in part, fewer than N are still to put back; the card of
  that put back, and the status line, say how many.
- "Later put back: 1 put back, 0 left as they are." in the Syncro note is clumsy (not new).
- A stick written before this change has no `still` or `of`: `left` and `done` stand in.

Nothing here ran on Windows. On the bench, a real Windows 11 PC:
- 51bp. Make two changes (Edge, and see-through windows). Sign that person out (use a second
  administrator), "Put everything back": "1 setting put back. 1 left as it is." Sign back in,
  Refresh, make one more change. The result must read "1 low-spec change, 1 earlier change
  not put back", the Syncro note "1 earlier change not put back", and the customer report
  must count 1 and 1 other thing. Nothing may say 2. Restart TM Toolset: the same.
- 51bq. As 51bp up to the first put back, then restart Windows and take a new before
  reading: the result must read "Done on this PC: 1 earlier change not put back." and "Put
  everything back" must still be offered and must undo it.
- 51br. Make two changes, delete `C:\ProgramData\TM Toolset\lowspec`, press Refresh, and
  post the note to Syncro: it must say "The undo record for them could not be used when TM
  Toolset last looked. Switch them back by hand in Windows if they are not wanted." and must
  not say the record was saved. Close and reopen TM Toolset: the same before Refresh.
- 51bs. Apply with the restore point ticked. Leave the page open, switch System Protection
  off in Windows, come back: the card must read "A System Restore point was made at HH:MM.
  It can be used only if Windows still has it."

### 51 round six (the gate: after a call that was not answered, nothing is stated until the PC is read)

The check of a52d726 found one blocking fault, and asked for its whole class to be closed.
Apply Edge and see-through windows; that person signs out; "Put everything back"; the script
puts Edge back, leaves theirs, and main never gets the answer (the 180 second limit). The
stick was not marked, so the result still said "We switched off 2 things this computer does
not need." (1 is), the Edge "Managed by your organisation" line, and the Syncro note
"Low-spec PC: 2 changes made."

- **The class, closed as one gate.** After ANY Apply or put back whose outcome main did not
  receive in full (no answer, an error, a time-out, a reply that fails its own checks, TM
  Toolset closed while the script ran), main does not know the PC's state. Until the PC has
  been read again in full, nothing states a count, a per-setting line, "made", "put back" or
  "nothing was changed": not the page, the result, the stick's notes for the job record, the
  customer report, the Syncro note or the job step note. They say the outcome is not known
  and what to do, and no before-and-after figures are shown.
  - `src/main/lowspec/store.js` `cleanEntry()`: one new field on the stick, `unsure`
    (`{ what: 'apply' | 'putback', at }`: one word and a time, nothing else).
  - `src/main/lowspec/index.js`: `markUnsure()` writes the mark BEFORE the script is asked
    (`apply()`, `putBack()`); `clearUnsure()` takes it off on a full answer (the script's own
    refusals before anything is written count as full answers); `settle()` takes it off after
    a read: the record list read whole (`list()`, `noAnswer()`, `backNoAnswer()`, `readPc()`)
    and each record in question read through the script (`readRecord()`, mode `check`).
    `gateOf()` is what every sentence-builder asks: `status()` (`gated()`), `result()`,
    `apply()` (a new Apply is refused while the gate is up).
  - On a read that settles it the stick's counts are rebuilt from the record, never from
    memory. After an Apply: the record this PC did not hold before is that Apply's, and the
    settings in it that read as TM Toolset sets them are the changes made (`applied.done`).
    After a put back: `applied.done` = the settings the record lists, `back.back` = those
    that no longer read as set, `back.left` = those that still do; an earlier Apply's note
    is rebuilt the same way; a record that now says it is put back is noted as put back with
    no counts.
  - `src/main/lowspec/lowspec.ps1` `Invoke-LsCheck`: each row now also says `part` (some of
    the setting's values are as TM Toolset set them: an Apply or put back stopped part way)
    and `read` (every value could be read), and the answer says `loaded` (that person's part
    of the registry is loaded). A signed-out person's settings read as "not set" only
    because they are not there to read: main counts nothing from them (`readRecord()`
    answers "not read", and the gate stays up until they sign in or put back answers in full).
  - A reply that fails its own checks (a setting reported as changed with no undo record
    named) is treated as no answer (`apply()`).
  - `src/main/lowspec/result.js` `unsureText()`, `unsureResult()`: the "not known" result,
    customer line, Syncro note and step note. `src/renderer/report-build.js`
    `lowSpecFacts()`: takes only those lines while `status.unsure` is set (and nothing from a
    result fetched before the lost call). `src/renderer/jobs-ui.js` `lsSync()`: the step
    note "Outcome not known, press Refresh" (`jobs-data.js` and `jobs-store.js` note words).
- **`noChanges()` wiped the note of a change that was left** (`lowspec:apply {ids: []}`
  after a put back in part). It now keeps the earlier note, as a second Apply does.
- **The status line was silent on earlier changes after a new before reading** until the
  next Apply. `status()` now gives the page a card for it ("1 earlier change not put back."
  and the sentence about its undo record).
- **Wording.** The Syncro note no longer says "0 left as they are" (`result.js`
  `laterBack()`), and "no changes chosen" with an earlier change still in place no longer
  prints "Nothing was changed." in front of the line about that change (`applyLine()`).
- **Table and sweeps.** `said-table.js` has the fact `sure` ("main received the full answer
  of its last Apply and put back, or has read the PC in full since") on every sentence
  except the script's own step lines, the "no answer" replies and the gate's own sentences
  (which need `unsure`), and five rules: while not sure nothing states a count, a setting,
  "made", "put back" or "nothing was changed"; the page, the result and the customer's lines
  say "not known"; once sure nothing still says it. The whole-run sweep (`sweep.ps1 -Kind
  seq`, now `sweep-seq-1` and `sweep-seq-2`) has 37 scenarios, 148 runs: an Apply and a put
  back stopped before any setting, between settings, part way through a setting, after the
  settings and before the record is saved for the last time, and finished with the answer
  lost; TM Toolset closed while the script ran (Apply and put back); the round-five fault
  itself (signed out, across a restart, and "Put everything back" pressed again); a second
  Apply lost with the first in place. Each is followed by a restart, the result, the report
  lines, the Syncro note, Refresh and put back again. The real script is stopped by freezing
  the made-up Windows at that write (`sweep.ps1` `Die-Tick`), and what main reads back is
  the real `Invoke-LsCheck` on the PC as it then is.
- **Tests.** New `test/lowspec/gate.test.js` (11 tests). With the new test files laid over
  a52d726: 10 of its 11 fail (the eleventh tests the table itself), 5 fail in
  `said/result/pivot`, 5 in `ipc.test.js`, and the whole-run sweep finds 3,585 faults in
  148 runs.
- No look-and-feel change: no CSS or HTML touched, `lowspec-ui.js` untouched, no channel
  added (418 and 418).

Known limits (said, not fixed):
- While a person is signed out their settings cannot be read, so after an unanswered call
  that touched them the job says "not known" until they sign in and Refresh is pressed, or
  "Put everything back" answers in full.
- If the undo record is lost (gone, damaged, or not administrators-only) while the outcome
  of a put back is not known, the record can never be read, so that job stays at "not
  known" on that stick for that PC, and a new Apply stays refused. Switch the settings back
  by hand in Windows; the PC's entry in `lowspec.json` on the stick can be removed to start
  again.
- After a read that settles a put back, "put back" counts the settings that no longer read
  as TM Toolset set them. TM Toolset cannot tell a setting the script put back from one
  somebody else changed in the meantime.
- After TM Toolset was closed mid-Apply, the record that Apply left is told from older ones
  by its time (made no earlier than five seconds before the mark). A PC clock put back
  between the two would hide it: the record is still offered for "Put everything back" from
  the PC's list, but the stick notes no change for it.
- An unanswered Apply whose record holds no changed setting (stopped before the first one)
  leaves no note on the stick. The record is still offered for "Put everything back", which
  also undoes System Restore having been switched on for the restore point.
- The reply to an unanswered put back still says "some of the settings may have been put
  back and some not" even where the read that follows at once settles the counts; the page,
  the result and the notes then carry the settled counts.
- The "Put everything back" strip still says "TM Toolset changed N settings" with the
  number the record (or, before the list is read, the stick) holds for that Apply.

Nothing here ran on Windows. On the bench, a real Windows 11 PC:
- 51bt. The round-five fault. Make two changes (Edge, and see-through windows). Sign that
  person out (use a second administrator). Press "Put everything back" and end
  `powershell.exe` from Task Manager as soon as the Edge line appears (or wait out the
  180 seconds with the script suspended). The page must read "TM Toolset does not know what
  is changed on this PC."; the result must show no figures; the customer report must carry
  only "We may have changed some settings on this computer to help it run better. Our tool
  could not confirm which of them are in place when this report was made, so no figures are
  shown."; the Syncro note must start "Low-spec PC: what is changed on this PC is not
  known." Nothing may say 2. Close and reopen TM Toolset: the same. Sign the person back in,
  press Refresh: the note must read "Low-spec PC: 2 changes made. Later put back: 1 put
  back, 1 left as it is." Press "Put everything back": both are back.
- 51bu. Start an Apply of three changes and end `powershell.exe` part way. The reply must
  say some of the changes may have been made; after Refresh the status line must count the
  changes that are really in place (check them in Windows), and "Put everything back" must
  undo exactly those.
- 51bv. Start an Apply and close TM Toolset from Task Manager while it runs. Open it again:
  "TM Toolset does not know what is changed on this PC." until the list has loaded, then the
  real count, and "Put everything back" is offered.
- 51bw. On a real PC, check that `lowspec.ps1 -Mode check` answers `loaded: false` for a
  record whose person is signed out, and `part: true` for a setting with one of its two
  values put back by hand in the registry.

### 51 round six, second set of fixes (a fresh attack on f82ba21: the mark came off without a note; readings while gated)

The check of f82ba21 found two blocking faults, both in `src/main/lowspec/index.js`.

- **The stick forgot a change still in place.** Apply three settings, the answer is lost, and
  the read that follows cannot settle (that person signed out, or one value will not read).
  "Put everything back" answers in full: "2 settings put back. 1 left as it is." The mark came
  off, the stick held no note of the Apply, and everything said "Done on this PC: nothing that
  TM Toolset recorded." with one setting still switched off.
  Now (`putBack()`, with the helpers `lostApplys()`, `notedOf()`): when the mark that is up is
  an Apply's, the stick has no note of this record, and the record is the one that Apply made
  (this PC did not hold it when the Apply was asked for; after TM Toolset has been started
  again, it was made no earlier than five seconds before the mark), the put back's full answer
  is taken as the first full account of that Apply. `applied` is written from it (`done` = the
  rows put back or left, not the ones already as they were), `back` with what went back and
  what was left, and the mark comes off in the same write. A record this PC already held is
  never taken for the lost Apply's: its put back is noted as before and the mark stays until
  the PC has been read.
- **A "before" reading taken after the changes.** With the mark up, "Read again" on the before
  card was accepted; Refresh then noted the lost Apply (dated before that reading), and the
  result showed before-and-after figures for changes made before the "before" reading.
  Now no reading is started while the mark is up (`lowspec:startReading` answers with a
  sentence that says what to do; the reading that starts by itself after a restart does not
  start; `saveReading()` keeps nothing from one that ends while the mark is up). And where a
  stick holds a before reading newer than the mark all the same, it is dropped when the lost
  Apply is noted (`notBefore()`, from `settle()` and `putBack()`).

The smaller points from the same report:
- While the call itself runs, `lowspec:result` (and so the customer report and the Syncro
  note) already says "not known" (`result()` goes by the mark alone; only the page's status
  waits for the call).
- A record file that would not read no longer stops a read from settling unless it is in
  question (`settle()`): after a put back only the records the stick notes count; after an
  Apply, a file this PC was known to hold before the Apply does not count.
- A row the record keeps without the Apply having changed it (a setting the Apply had not
  reached, or one kept only for an empty key) is not counted as "made" when the counts are
  rebuilt (`lowspec.ps1` `Invoke-LsCheck` says `done` for each row; `readRecord()`).
- The "no more changes" card follows the PC: once Refresh has found the earlier change's
  record gone, the card takes the status line (`noChanges()`, `applyResultNow()`).
- "Put everything back" is now also tried for a record that the PC's list read whole as not
  put back, where the script, asked for it by name, would not read it just then (`putBack()`).
- **Table and sweeps.** `said-table.js`: facts `figures.known` (the before reading on show was
  taken while main knew what was changed) and `between.made` (what is counted between the
  readings was made after the before reading), on every figure sentence; the new refusal
  sentence under `unsure`; three rules held to the PC itself (`inPlace.truth`: a setting an
  Apply of this run changed is still changed, whatever main has noted). The whole-run sweep
  has three new scenarios (40 scenarios, 160 runs): the lost Apply with the person signed out
  and a full put back (`lost-a-out-again`), the same after TM Toolset was closed mid-Apply
  (`crash-a-out-again`), and a before reading asked for while gated, then Refresh, the after
  reading and the figures (`lost-a-readings`).
- **Tests.** New `test/lowspec/gate2.test.js` (11 tests). With the new test files laid over
  f82ba21 and over a52d726: 10 of the 11 fail (the eleventh tests the table itself), and the
  whole-run sweep fails in both slices (120 faults each on f82ba21).
- No look-and-feel change: no CSS or HTML touched, `lowspec-ui.js` untouched, no channel
  added (418 and 418).

Known limits (said, not fixed), beside those of round six above:
- If the stick will not take the write of the mark itself (`markUnsure()`), the mark is held
  in memory for that run of TM Toolset only.
- A lost Apply that is noted afterwards (by Refresh or by a full put back) is noted without
  its restore point: no line names one, though Windows may hold it.
- A setting the customer switched back by hand between a lost put back and the read that
  settles it counts as "put back".
- Where a full put back stands in for a lost Apply's answer, every row it put back or left
  counts as a change that Apply made. A row the Apply was stopped before reaching, and that
  is left because its person is signed out, is counted too (as made, and as left) until that
  person signs in and it is put back again ("already back as it was").
- After a put back with only a before reading taken, the result's second line still reads
  "The readings were taken while the changes were in place, so they no longer describe this
  PC." (the before reading was taken before them).
- After a put back in part, the "Did the changes take effect?" check can say of a setting
  TM Toolset itself put back that it "did not stay".

On the bench, a real Windows 11 PC:
- 51bx. Fault one. Choose Edge, see-through windows and Widgets, press Apply, and end
  `TM Toolset.exe`'s `powershell.exe` child just after the last step line appears (or pull
  the answer by suspending it past 180 seconds). Sign that person out with a second
  administrator. Press "Put everything back": "2 settings put back. 1 left as it is." The
  result must then read "Done on this PC: 3 low-spec changes made, then put back (1 left as
  it is)." and the customer line "We switched off 1 thing this computer does not need.", also
  after closing and opening TM Toolset. Sign in again, put back again: all back.
- 51by. Fault two. Lose an Apply's answer as in 51bu, close TM Toolset before pressing
  Refresh, open it again and press "Read again" on the before card: it must refuse with "TM
  Toolset does not yet know what its last attempt changed on this PC, so a reading taken now
  could not be used as a before or an after reading. Press Refresh in Low-spec PC to read
  this PC again, then take the reading." After Refresh the before reading shown must still be
  the one taken before the Apply.

### 51 round six, last two wording points (the final check of ab0ab71)

The final check of ab0ab71 found no safety, undo, privacy or figure fault. It found two
sentences that could be false after an Apply whose answer was lost. Both are fixed here.

- A count stated as fact. The list counted every row a record lists, so "TM Toolset
  changed 3 settings" and "Put back 3 settings" were said of an Apply that was stopped
  before its first setting. `Get-LsRecordStore` now also hands over `done` (the rows the
  record notes as changed and read back); `catalogue.cleanList` keeps it (an older answer
  without it, or one that cannot be true, counts every row as before); `recordInfo` in
  `index.js` uses it. While the mark is up, `offered()` sends `count: null` and the page
  says "TM Toolset has an undo record on this PC from <date>. How many settings are
  changed now is not known." with the button "Put everything back".
- A record with no finished change in it is now "TM Toolset started an undo record on
  this PC with no finished change to a setting in it (for example, System Restore was
  switched on, or a change was stopped part way)", not "made a change".
- The effects card after a restart no longer says "the setting did not stay" of a
  setting the Apply never reached (nothing is said of it). A setting the Apply had
  started says "only part of this setting was made before the changes stopped.
  “Put everything back” undoes that part." A setting with a value that could not be read
  says "could not be checked".
- Tests: `test/lowspec/gate3.test.js` (7; 6 fail on ab0ab71, the seventh keeps old
  behaviour).

Known limits left, all after Windows or the script failed to answer, none of which
changes a setting or loses the undo:
- The mark can stay up for good where a put back was lost and its record then goes, or a
  lost Apply meets an old unreadable record: Apply and readings stay refused on that
  stick for that PC, and the message keeps saying "Press Refresh".
- A lost Apply whose undo folder is then deleted by someone: Refresh clears the mark and
  the result says "nothing that TM Toolset recorded".
- A settling read cannot tell "put back by the script" from "changed back by the
  customer"; both count as put back. "Left" counts are right.
- An adopted (lost, then read) Apply never notes its restore point.
- No screen test draws the gate card.

Bench checks:
- 51bz. End `powershell.exe` from Task Manager during Apply, after "Undo record started"
  shows and before the first setting. Reopen Low-spec PC: the strip must say "How many
  settings are changed now is not known", not a number. Press Refresh: it must then say
  the record has no finished change. "Put everything back" must close it.
- 51ca. End it after the first of two settings instead, press Refresh, restart: the
  effects card must not say "did not stay" of the setting that was never made.

### 51 after release: plain "Done, next step" on the Low-spec PC tab (0.97.1)

Owner approved the sample (30 Dec). In a job, while the Low-spec PC tab is on screen, the
bar's "Done, next step" / "Done" is drawn plain (`btn--ghost`), so the page's own button is
the only orange one. It does what it did before; on every other tab it is orange.

- `jobs-ui.js`: the bar's signature gains `'L'` when a step is current and the Low-spec PC
  tab shows (so a physical step's bar is rebuilt on the tab switch); focus after a rebuild
  looks for the Done button by its key before the orange class.
- Reviewed by two agents: 142 screens counted against 0.97.0; 22 differ, only in that class.
- Left as it is (would need its own sample): the finishing bar's "Finish and make report"
  stays orange on the Low-spec PC tab, so two orange buttons can still show there once only
  the report step is left. While a reading is under way, or on the result screen, the page
  has no orange button of its own and the plain Done means none is orange.
- Bench check 51cb: in a Tune-up with "Look it over" still open, open Low-spec PC at
  "choose changes": one orange button ("Apply N changes"); press the plain "Done, next
  step": "Look it over" is ticked and the Issue scan opens with an orange Done again.

