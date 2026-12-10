# TM Toolset — follow-ups to test / decide later

Dev notes only. **Not shipped to the fleet** (the release zips stage specific `src/` files; this file is never included). A running list of things that need hardware, a live Windows box, or a decision from Jonny before they can be finished. We'll work through these in a dedicated testing session.

_Last updated: 2026-12-10_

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

## (pending audit) deep-audit workflow findings
A fresh reviewer sweep over the ~28 renderer + ~25 PowerShell modules not covered by 0.70.62–0.70.74 is running. Confirmed fixes will ship as normal releases; anything that needs hardware or a live Windows box to verify gets appended here.
