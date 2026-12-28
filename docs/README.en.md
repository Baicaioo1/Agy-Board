<div align="center">

<img src="../assets/logo.svg" width="84" height="84" alt="Agy-Board Logo" />

# Agy-Board

**Local Usage Monitor · 100% Policy-Compliant Frosted-Glass Usage & Official Quota Sidebar for Google Antigravity**

[简体中文](../README.md) &nbsp;·&nbsp; **English (Current)**

[Quick Install](#quick-install) &nbsp;·&nbsp; [Architecture](#architecture--compliance) &nbsp;·&nbsp; [Tour](#four-tab-tour) &nbsp;·&nbsp; [Pricing](#reference-model-pricing) &nbsp;·&nbsp; [Releases](#recent-releases)

<!-- AUTO:BADGES:START -->
<p align="center">
  <a href="https://github.com/Baicaioo1/Agy-Board/releases"><img src="https://img.shields.io/badge/version-v2.2.0-5b8cff?style=flat-square&labelColor=0f172a" alt="Version v2.2.0" /></a>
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
  <img src="./screenshots/overview-dark.png" width="100%" alt="Agy-Board Overview preview (adaptive dark/light)" />
</picture>

<sub>All screenshots are rendered offline from fictional demo sessions with zero personal paths or private conversations. GitHub repo name is <code>Agy-Board</code>; the in-app Antigravity plugin remains <strong>本地用量看板</strong> (<code>local-usage-monitor</code>).</sub>

</div>

<br />

> No CDP injection, no binary patching, no undocumented internal RPC probing, and no Keychain/OAuth token access. **Agy-Board** runs purely on Antigravity's official `sidecar_sdk` and documented `agy usage --json` CLI, presenting local token usage, official 5-hour / weekly quotas, session context curves, and timing/error diagnostics inside a multi-layer frosted-glass sidebar.

| Runtime Deps | Client Intrusion | Slope Calibration | Platforms |
| :---: | :---: | :---: | :---: |
| **0**<br><sub>Pure Node.js ESM</sub> | **0**<br><sub>Zero CDP · Zero Internal RPC</sub> | **99.99%**<br><sub>Live Δcost / Δused ratio</sub> | **macOS · Windows · Linux**<br><sub>Node.js ≥ 18 (22 LTS rec.)</sub> |

---

## Architecture & Compliance

<div align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/architecture-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="./assets/architecture-light.svg" />
  <img src="./assets/architecture-dark.svg" width="100%" alt="Agy-Board zero-intrusion architecture diagram" />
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
curl -fsSL https://raw.githubusercontent.com/Baicaioo1/Agy-Board/main/install.sh | sh
```

**Windows (PowerShell):**
```powershell
irm https://raw.githubusercontent.com/Baicaioo1/Agy-Board/main/install.ps1 | iex
```

One-click in-panel **Hot Update** pulls directly over zero-auth public HTTPS (`raw.githubusercontent.com` + GitHub REST API), falls back to local git / `gh api`, and automatically migrates legacy `local-usage-monitor` and `Agy-Borad` repo metadata.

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
### v2.2.0 — 2026-12-29
- **Refined Smoked-Graphite & Frosted Alabaster UI Redesign**: Kept tactile frosted-glass surfaces (`backdrop-filter`) while removing purple/teal ambient glows and SVG noise; introduced neutral graphite (dark) and alabaster (light) palettes, a flat cobalt 3-bar logo, strict 4px spacing with nested radii, unified 16px/1.5-stroke icons, crisp CJK + monospace (`--font-mono`) typography, and cross-tab consistent theme-aware chart colors.
- **Compact Overview with Collapsible Models & Top 5 Sessions**: Collapsed **各模型使用数据** to top 4 models by default with an inline expand/collapse toggle and aggregated tail models (`其他`) in dual distribution donuts; added a compact **会话消耗排行** Top 5 preview card synced to Overview's selected period with one-click jump to **会话排行**.
- **Period-Scoped Session Rankings (`5h` / `今日` / `7天` / `30天` / `累计`)**: Added per-period `conversationRanks` aggregation in `parser.mjs` (zero extra I/O) and a dedicated period selector + clean filter/sort toolbar in the **会话排行** tab, covered by expanded unit tests (14/14 passing) and refreshed 2x screenshots.

### v2.1.4 — 2026-12-27
- **Incremental Transcript Parser & Atomic Updater Rollback**: Replaced full-file transcript reads (removing the 64 MB cap) with 64 KiB streaming incremental parsing, `ino`/truncation reset, and fast pre-filtering; added reverse-order rollback on updater write failures, `main`-branch/clean-tree checks in `fetchFilesViaLocalRepo`, and parallel raw HTTPS downloads before `gh` fallback.
- **Security, Stability & DST Fixes**: Added write-token guards on `/api/update/apply`, `/api/quota/login`, and `/api/quota/open-terminal`; fixed local-calendar DST heatmap continuity, UTF-16 surrogate-pair `.pbtxt` unescaping, epoch-0/NaN pricing guards, fail-fast `EADDRINUSE` exit, and UI fetch/tab-render races.
- **Tests, Dev Preview & Windows CI Fix**: Added root `package.json`, `scripts/dev-preview.mjs` (`--smoke`), 3-OS CI matrix (13 tests normal + `TZ=America/Los_Angeles`), and CRLF normalization in `scripts/sync-readme.mjs` so `sync-docs:check` passes on Windows.

### v2.1.3 — 2026-12-24
- **Fix Repository & Project Name Spelling**: Renamed GitHub repository and all branding/installer/doc references from `Agy-Borad` to `Agy-Board` (`Baicaioo1/Agy-Board`; in-app Antigravity plugin/sidecar name remains **本地用量看板** / `local-usage-monitor`).
- **Seamless Legacy Hot-Update Migration**: Added `baicaioo1/agy-borad` to `LEGACY_REPOS` in `sidecars/monitor/updater.mjs` and `install.mjs`, and preserved `AGY_BORAD_REPO_URL` / `AGY_BORAD_DIR` env fallbacks in `install.sh` and `install.ps1` so existing machines migrate cleanly on next one-click update.

### v2.1.2 — 2026-12-21
- **Fix Light-Mode Theme Transition Flash & Active Pill Contrast**: Wrapped `applyTheme()` with a `.theme-switching` transition guard and layout flush so switching dark → light never flashes white-on-white active tabs/segments; sharpened light-mode `--fg-2` / `--fg-muted` tokens and added subtle ring elevation on active `.nav-tab` and `.seg-btn` pills.
- **Deterministic Unclipped 2x README Screenshots**: Upgraded `scripts/capture-screenshots.mjs` to drive headless Chrome directly over CDP (`static=1`, awaiting rendered DOM/fonts and exact panel `opacity === '1'`, dynamically sizing each shot to full `.shell` height), eliminating the washed-out mid-fade `overview-light.png` and bottom card cutoffs across `overview`, `sessions`, and `timing`.
- **Docs Sync**: Updated stale `45s` polling references in `README.md`, `docs/README.en.md`, and dark/light architecture SVGs to match adaptive polling.

Full history → [CHANGELOG.md](../CHANGELOG.md)
<!-- AUTO:RELEASES:END -->

---

## License

[MIT License](../LICENSE)
