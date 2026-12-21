<div align="center">

<img src="../assets/logo.svg" width="84" height="84" alt="Agy-Borad Logo" />

# Agy-Borad

**Local Usage Monitor · 100% Policy-Compliant Frosted-Glass Usage & Official Quota Sidebar for Google Antigravity**

[简体中文](../README.md) &nbsp;·&nbsp; **English (Current)**

[Quick Install](#quick-install) &nbsp;·&nbsp; [Architecture](#architecture--compliance) &nbsp;·&nbsp; [Tour](#four-tab-tour) &nbsp;·&nbsp; [Pricing](#reference-model-pricing) &nbsp;·&nbsp; [Releases](#recent-releases)

<!-- AUTO:BADGES:START -->
<p align="center">
  <a href="https://github.com/Baicaioo1/Agy-Borad/releases"><img src="https://img.shields.io/badge/version-v2.1.2-5b8cff?style=flat-square&labelColor=0f172a" alt="Version v2.1.2" /></a>
  <img src="https://img.shields.io/badge/node-%3E%3D18-32d583?style=flat-square&logo=node.js&logoColor=white&labelColor=0f172a" alt="Node.js >= 18" />
  <img src="https://img.shields.io/badge/runtime%20deps-0-38c9c0?style=flat-square&labelColor=0f172a" alt="0 Runtime Dependencies" />
  <img src="https://img.shields.io/badge/policy-Zero%20CDP%20·%20Read--Only-a78bfa?style=flat-square&labelColor=0f172a" alt="Compliant" />
  <img src="https://img.shields.io/badge/platform-macOS%20%7C%20Windows%20%7C%20Linux-64748b?style=flat-square&labelColor=0f172a" alt="Platforms" />
  <a href="../LICENSE"><img src="https://img.shields.io/badge/license-MIT-f0b856?style=flat-square&labelColor=0f172a" alt="MIT License" /></a>
</p>
<!-- AUTO:BADGES:END -->

<br />

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./screenshots/overview-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="./screenshots/overview-light.png" />
  <img src="./screenshots/overview-dark.png" width="100%" alt="Agy-Borad Overview preview (adaptive dark/light)" />
</picture>

<sub>All screenshots are rendered offline from fictional demo sessions with zero personal paths or private conversations. GitHub repo name is <code>Agy-Borad</code>; the in-app Antigravity plugin remains <strong>本地用量看板</strong> (<code>local-usage-monitor</code>).</sub>

</div>

<br />

> No CDP injection, no binary patching, no undocumented internal RPC probing, and no Keychain/OAuth token access. **Agy-Borad** runs purely on Antigravity's official `sidecar_sdk` and documented `agy usage --json` CLI, presenting local token usage, official 5-hour / weekly quotas, session context curves, and timing/error diagnostics inside a multi-layer frosted-glass sidebar.

| Runtime Deps | Client Intrusion | Slope Calibration | Platforms |
| :---: | :---: | :---: | :---: |
| **0**<br><sub>Pure Node.js ESM</sub> | **0**<br><sub>Zero CDP · Zero Internal RPC</sub> | **99.99%**<br><sub>Live Δcost / Δused ratio</sub> | **macOS · Windows · Linux**<br><sub>Node.js ≥ 18 (22 LTS rec.)</sub> |

---

## Architecture & Compliance

<div align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/architecture-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="./assets/architecture-light.svg" />
  <img src="./assets/architecture-dark.svg" width="100%" alt="Agy-Borad zero-intrusion architecture diagram" />
</picture>
</div>

---

## Four-Tab Tour

- **Overview**: Period selector (`5h / Today / 7d / 30d / All`) inside the panel, smooth Bezier gradient sparklines, deterministic 8-color model breakdown (consistent across dual donuts), crisp fixed-`12px` CSS-Grid heatmap (`00–04时`–`20–24时`), `USD / CNY` toggle, and merged **App + CLI + `CHECKPOINT`** totals.
- **Official Quota**: Auto-syncs both **Gemini** and **Claude & GPT** pools via `agy usage --json` with adaptive demand-driven polling (60s active panel / 3m active background coding / 15m idle), isolates CLI auto-updater popups and log spam, offers in-panel login assistance when signed out, and aligns strictly to official `[reset_time - window, reset_time]` cycles with live Δcost/Δused slope calibration.
- **Low-Quota Alert Modal**: Smooth frosted-glass modal triggers at startup and each threshold crossing (`25% / 20% / 15% / 10% / 5% / 0%` exhausted).
- **Sessions & Timing/Errors**: Official conversation title decoding, searchable token ranking, context growth chart, latency metrics (avg / P50 / P95 / max), 24h distribution, 28d health timeline, and exact-second error log with conversation jump.

<p align="center">
  <img src="./screenshots/quota-dark.png" width="49%" alt="Official dual-pool quota view" />
  <img src="./screenshots/alert-dark.png" width="49%" alt="Low-quota alert modal" />
</p>

<p align="center">
  <img src="./screenshots/sessions-dark.png" width="49%" alt="Session ranking and context window chart" />
  <img src="./screenshots/timing-dark.png" alt="Timing and error diagnostics" width="49%" />
</p>

---

## Quick Install

Requires **Node.js ≥ 18** and **Git** (plus authenticated `agy` CLI for automatic official quota sync).

**macOS / Linux:**
```bash
curl -fsSL https://raw.githubusercontent.com/Baicaioo1/Agy-Borad/main/install.sh | sh
```

**Windows (PowerShell):**
```powershell
irm https://raw.githubusercontent.com/Baicaioo1/Agy-Borad/main/install.ps1 | iex
```

One-click in-panel **Hot Update** pulls directly over zero-auth public HTTPS (`raw.githubusercontent.com` + GitHub REST API), falls back to local git / `gh api`, and automatically migrates legacy `local-usage-monitor` repo metadata.

---

## Reference Model Pricing

> Auto-synced from `sidecars/monitor/parser.mjs` by `scripts/sync-readme.mjs` (USD per 1M tokens, output includes thinking).

<!-- AUTO:PRICING:START -->
| Model Family | Quota Pool | Input ($/1M) | Cache Read ($/1M) | Output ($/1M) | Notes |
| :--- | :---: | :---: | :---: | :---: | :--- |
| `gemini-4-carbon` | Gemini | $4.00 | $0.20 | $20.00 | Promo before 2026-12-01: $2.00 / $0.10 / $10.00 |
| `gemini-4-neon` | Gemini | $3.00 | $0.15 | $15.00 | Standard API rate |
| `gemini-4-hydrogen` | Gemini | $1.50 | $0.075 | $7.50 | Standard API rate |
| `gemini-flash` | Gemini | $0.30 | $0.03 | $2.50 | Standard API rate |
| `gemini-pro` | Gemini | $1.25 | $0.125 | $10.00 | Standard API rate |
| `claude-opus-5-5` | Claude & GPT | $4.00 | $0.20 | $20.00 | Standard API rate |
| `claude-sonnet-5-5` | Claude & GPT | $2.00 | $0.10 | $10.00 | Standard API rate |
| `claude-opus` | Claude & GPT | $5.00 | $0.50 | $25.00 | Standard API rate |
| `claude-sonnet` | Claude & GPT | $3.00 | $0.30 | $15.00 | Standard API rate |
| `claude-haiku` | Claude & GPT | $0.80 | $0.08 | $4.00 | Standard API rate |
<!-- AUTO:PRICING:END -->

---

## Recent Releases

> Auto-synced from `CHANGELOG.md` via GitHub Actions.

<!-- AUTO:RELEASES:START -->
### v2.1.2 — 2026-12-21
- **Fix Light-Mode Theme Transition Flash & Active Pill Contrast**: Wrapped `applyTheme()` with a `.theme-switching` transition guard and layout flush so switching dark → light never flashes white-on-white active tabs/segments; sharpened light-mode `--fg-2` / `--fg-muted` tokens and added subtle ring elevation on active `.nav-tab` and `.seg-btn` pills.
- **Deterministic Unclipped 2x README Screenshots**: Upgraded `scripts/capture-screenshots.mjs` to drive headless Chrome directly over CDP (`static=1`, awaiting rendered DOM/fonts and exact panel `opacity === '1'`, dynamically sizing each shot to full `.shell` height), eliminating the washed-out mid-fade `overview-light.png` and bottom card cutoffs across `overview`, `sessions`, and `timing`.
- **Docs Sync**: Updated stale `45s` polling references in `README.md`, `docs/README.en.md`, and dark/light architecture SVGs to match adaptive polling.

### v2.1.1 — 2026-12-21
- **Fix Windows 15-Minute Terminal Flash (`auto_updater.go`)**: Scoped official `AGY_CLI_DISABLE_AUTO_UPDATE=true` solely to sidecar-spawned `agy` child processes (`usage --json`, `login --status`, `login`), preventing `agy.exe`'s built-in 15-minute background updater from spawning an unhidden Windows Terminal window without touching user shell profiles or `settings.json`.
- **Eliminate `cli-*.log` Disk Accumulation**: Passes official `--log-file` (`/dev/null` on macOS/Linux; single truncated `agy-quota-poll.log` inside the sidecar data directory on Windows) to background `agy` invocations, with automatic retry fallback for older CLI versions that do not support `--log-file`.
- **Adaptive Demand-Driven Quota Polling**: Replaced fixed 45-second 24/7 polling with lightweight local transcript `stat` change detection (`getLocalActivitySig()`): 60s when panel is open with new usage, 3m when panel is open idle or during active background coding, 15m when completely idle, and paused in the background when `agy` CLI is not installed or signed out.

### v2.1.0 — 2026-12-19
- **In-Panel `agy` CLI Login & Install Assistant**: Added a contextual frosted-glass assist card and header action button in the **额度统计** tab whenever `agy` CLI is not installed or not signed in — supports one-click browser login (`agy login`), visible native Terminal / PowerShell launch for install or SSO login (Windows uses UTF-16LE `-EncodedCommand`, macOS uses Terminal.app, Linux detects installed terminal emulators), one-click command copy, clickable authorization URL fallback, and automatic status polling. Automatically stays hidden once signed in.
- **Accurate Auth State Detection (`agy login --status`)**: Distinguishes `not_installed`, `not_logged_in`, and transient read errors via official `agy login --status`, exposing `/api/quota/auth-status`, `/api/quota/login`, and `/api/quota/open-terminal`.
- **Windows Default `agy.exe` Discovery Fix**: Prepended `%LOCALAPPDATA%\agy\bin\agy.exe` (official Windows installer path) to `agyCandidates()` so freshly installed `agy` CLI is detected immediately without restarting Antigravity.

### v2.0.1 — 2026-12-19
- **Windows Hot-Update & Installer Runtime Fix**: Added `isHostElectronExe()` guard in `sidecars/monitor/updater.mjs` and `install.mjs` so `sidecar.json` `"command"` keeps `"node"` (or any valid standalone Node path) and never writes `Antigravity.exe` / Electron GUI binaries (which exit immediately without host-injected `ELECTRON_RUN_AS_NODE=1` and cause `exited prematurely before becoming ready`); automatically self-heals corrupted `sidecar.json` entries on update.
- **No-Node Windows Fallback in `install.ps1`**: Falls back to `$env:LOCALAPPDATA\Programs\Antigravity\Antigravity.exe` with `ELECTRON_RUN_AS_NODE=1` when standalone `node.exe` is not on `PATH`; `install.mjs` also passes `ELECTRON_RUN_AS_NODE=1` during `--check` module syntax verification.

Full history → [CHANGELOG.md](../CHANGELOG.md)
<!-- AUTO:RELEASES:END -->

---

## License

[MIT License](../LICENSE)
