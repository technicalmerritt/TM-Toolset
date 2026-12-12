# TM Toolset: working notes for Claude

TM Toolset is an Electron 33 app for a UK PC repair shop (Technical Merritt
Computer Services). The packaged build always runs as administrator
(`requestedExecutionLevel: requireAdministrator`). This repository is
**public**, so never commit secrets, customer data or personal details.

Read `FOLLOWUPS.md` before starting. It lists what still needs a real Windows
PC, the bench, or a decision from the owner. Earlier work was built and tested
in a Linux container, where PowerShell could only be parse- and logic-tested
against stubs. **When you're running on Windows, testing those scripts for
real is the priority.**

## How the owner wants to work

- Work autonomously: when one task is done, move on to the next. Ask only when
  there is a real reason to question something.
- **Look-and-feel changes need a visual sample first, then approval before you
  apply them.** That includes any new tab or feature UI. Microcopy, behaviour,
  accessibility, correctness and security fixes do not need a sample.
- Write UI text in plain UK English. Errors say what went wrong and what to do.
- Report results honestly: say what was tested, what failed, what was skipped.

## Security invariants (never weaken)

- `BrowserWindow`: `contextIsolation: true`, `nodeIntegration: false`,
  `sandbox: true`.
- Strict CSP in `src/renderer/index.html`: `default-src 'self'; script-src
  'self'; style-src 'self'; img-src 'self' data:`. No inline JS and no inline
  event handlers.
- `src/main/preload.js` exposes only named, typed `ipcRenderer.invoke`
  channels. Each has exactly one `ipcMain.handle` in main that returns
  `{ ok, data }` or `{ ok: false, error }`.
- All network I/O and process spawning happen in the main process. The
  renderer opens URLs only through `window.sys.openUrl`.
- External data is never inserted as HTML. Use `textContent`, or escape it.
- Self-update verifies SHA-256 (fail closed) and guards against zip-slip.
- Do not bypass websites' bot protection or spoof user agents.

## Privacy rules

- API tokens (Syncro and others), the owner's email address, supplier account
  numbers and security codes must never be logged, synced, sent to third
  parties or shown in the renderer.
- Secrets live in a portable `tools.json` next to the executable (base64
  obfuscation only; no DPAPI or safeStorage, so the USB stick stays portable).
- Supplier (Target) ordering may only ever **create a basket**, never submit
  an order.
- PC Builder: customer names in saved builds stay on the USB stick only (never
  synced, uploaded or logged; logs record counts only). The customer handout
  PDF never shows trade prices or supplier part codes. The saved-builds panel
  is never shown in Customer view.

## Code layout

- `src/main/`: main process. `main.js` holds the IPC handlers; feature folders
  (`drives/`, `battery/`, `backup/` …) hold PowerShell scripts and helpers.
  `ps-runner.js` runs scripts, reads JSON from stdout (first `{` to last `}`)
  and `@@STEP@@` progress lines from stderr.
- `src/renderer/`: one `*-ui.js` per tab, loaded by plain `<script>` tags in
  `index.html`. Shared helpers expose globals such as `window.tmSyncroPost`,
  `window.tmConfirm` and `window.TMActivity`.
- PowerShell targets Windows PowerShell 5.1. With `$ErrorActionPreference =
  'Stop'`, native commands that write to stderr throw, so run them with
  `EAP = 'Continue'` and check `$LASTEXITCODE`.

## Versions and releases

- Bump PATCH for each fix release and MINOR for each new feature. Only go to
  1.0 when the owner says so.
- A release is a code-only zip, `update/tmtoolset-app-<version>.zip`. Build it
  by copying the previous zip and adding the changed `src/` files and
  `package.json` under an `app/` prefix (no duplicate entries). Then update
  `update/latest.json` (`version`, `notes`, `zip`, `sha256` of the zip), commit
  and push to `main`. Fleet installs pick it up from there.
- `FOLLOWUPS.md` and this file are dev notes and are never shipped in a zip.

## Checks before shipping

- `node --check` every changed JS file. Parse every changed `.ps1` file.
- Every channel in `preload.js` must have a matching `ipcMain.handle`.
- Run `npm start` and exercise the changed tab. On Windows, run the changed
  PowerShell scripts for real. Ask before running anything that changes
  system settings on the owner's PC.
