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
