# TM Toolset — follow-ups to test / decide later

Dev notes only. **Not shipped to the fleet** (the release zips stage specific `src/` files; this file is never included). A running list of things that need hardware, a live Windows box, or a decision from Jonny before they can be finished. We'll work through these in a dedicated testing session.

_Last updated: 2026-12-11 (GPU live sensors 0.71.0; Backup busy-lock 0.71.1)_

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

## 6. Broader emoji → line-icon sweep (preview first, then ship)
**Status:** sidebar nav done in 0.70.79, top-bar chrome + dashboard done in 0.70.90; in-content emoji remain (Overview cards, Parts categories/badges, Diagnose categories, Information headings, Feedback type buttons, a few status glyphs) · **Approach:** build a visual sample for Jonny before changing (standing preference — always show samples for look/feel changes)

0.70.79 converted the **sidebar** nav to the orange Feather-style line-icon set (direction A1). Emoji still live in these in-content spots and look half-done next to the new sidebar:
- **Storage panel sub-tabs** (`index.html` ~543–545): 🩺 Drive Health, 🧹 Disk Tools, 💾 Backup & Clone (`.subtab .nav-ico`).
- **Top-bar Search button** (`#quickFindBtn`): inline 🔍.
- **Overview summary cards** + "Where to start" map: card icons (💽 🔋 💥 🔌 🌐 …) and the Build Health Passport button.
- Scan through other panels for stray emoji in headings/badges/buttons.

Plan: extend the same inline-SVG set (reuse the `ICONS` map from `apply_nav_icons.py`), add a shared `.ico` helper class so in-content icons can be mono/orange as appropriate, preview a before/after, then ship. Keep it CSP-safe (inline SVG, no runtime JS dependency).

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

## 10. Amber status text on light themes (app-wide)

Warning text across the app uses `#f3b23c`, which is faint on the Light,
Paper and Oaklands presets. The battery finder now blends its small status
text toward `--text` (`color-mix(in srgb, #f3b23c 62%, var(--text))`) and
reads well on both. Applying the same blend app-wide is a look/feel change,
so it needs a before/after sample first.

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

## 12. Battery cross-reference: remaining research

battery-packs.json covers 172 laptops with 126 packs (HP, Lenovo, Acer, Dell, Asus, Apple,
MSI, Samsung, Dynabook, Microsoft, Huawei, LG, Framework), with every verifier correction
applied and anything under 50% confidence left out. Still unverified: 17 Dell models
(listed under "unverified" in the file). Two research attempts ran out of the shared
web-search allowance because other research was running at the same time, so re-run them
on their own. Verifier notes worth keeping for that run: 69KF2 / 8FCTC are XPS 15 9500 /
Precision 5550 packs, not G15 5520; G91J0 is a 41Wh 11.25V pack (not the 54Wh V6W33);
266J9 (51Wh 11.4V) and MV07R (68Wh 15.2V) are separate G3 3500 packs.
The build script is in the session scratchpad (battery/build_packs.py).
