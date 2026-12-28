# Changelog

All notable changes to **Agy-Board** (`local-usage-monitor` / **本地用量看板**) are documented in this file.

## v2.2.0 — 2026-12-29
- **Refined Smoked-Graphite & Frosted Alabaster UI Redesign**: Kept tactile frosted-glass surfaces (`backdrop-filter`) while removing purple/teal ambient glows and SVG noise; introduced neutral graphite (dark) and alabaster (light) palettes, a flat cobalt 3-bar logo, strict 4px spacing with nested radii, unified 16px/1.5-stroke icons, crisp CJK + monospace (`--font-mono`) typography, and cross-tab consistent theme-aware chart colors.
- **Compact Overview with Collapsible Models & Top 5 Sessions**: Collapsed **各模型使用数据** to top 4 models by default with an inline expand/collapse toggle and aggregated tail models (`其他`) in dual distribution donuts; added a compact **会话消耗排行** Top 5 preview card synced to Overview's selected period with one-click jump to **会话排行**.
- **Period-Scoped Session Rankings (`5h` / `今日` / `7天` / `30天` / `累计`)**: Added per-period `conversationRanks` aggregation in `parser.mjs` (zero extra I/O) and a dedicated period selector + clean filter/sort toolbar in the **会话排行** tab, covered by expanded unit tests (14/14 passing) and refreshed 2x screenshots.

## v2.1.4 — 2026-12-27
- **Incremental Transcript Parser & Atomic Updater Rollback**: Replaced full-file transcript reads (removing the 64 MB cap) with 64 KiB streaming incremental parsing, `ino`/truncation reset, and fast pre-filtering; added reverse-order rollback on updater write failures, `main`-branch/clean-tree checks in `fetchFilesViaLocalRepo`, and parallel raw HTTPS downloads before `gh` fallback.
- **Security, Stability & DST Fixes**: Added write-token guards on `/api/update/apply`, `/api/quota/login`, and `/api/quota/open-terminal`; fixed local-calendar DST heatmap continuity, UTF-16 surrogate-pair `.pbtxt` unescaping, epoch-0/NaN pricing guards, fail-fast `EADDRINUSE` exit, and UI fetch/tab-render races.
- **Tests, Dev Preview & Windows CI Fix**: Added root `package.json`, `scripts/dev-preview.mjs` (`--smoke`), 3-OS CI matrix (13 tests normal + `TZ=America/Los_Angeles`), and CRLF normalization in `scripts/sync-readme.mjs` so `sync-docs:check` passes on Windows.

## v2.1.3 — 2026-12-24
- **Fix Repository & Project Name Spelling**: Renamed GitHub repository and all branding/installer/doc references from `Agy-Borad` to `Agy-Board` (`Baicaioo1/Agy-Board`; in-app Antigravity plugin/sidecar name remains **本地用量看板** / `local-usage-monitor`).
- **Seamless Legacy Hot-Update Migration**: Added `baicaioo1/agy-borad` to `LEGACY_REPOS` in `sidecars/monitor/updater.mjs` and `install.mjs`, and preserved `AGY_BORAD_REPO_URL` / `AGY_BORAD_DIR` env fallbacks in `install.sh` and `install.ps1` so existing machines migrate cleanly on next one-click update.

## v2.1.2 — 2026-12-21
- **Fix Light-Mode Theme Transition Flash & Active Pill Contrast**: Wrapped `applyTheme()` with a `.theme-switching` transition guard and layout flush so switching dark → light never flashes white-on-white active tabs/segments; sharpened light-mode `--fg-2` / `--fg-muted` tokens and added subtle ring elevation on active `.nav-tab` and `.seg-btn` pills.
- **Deterministic Unclipped 2x README Screenshots**: Upgraded `scripts/capture-screenshots.mjs` to drive headless Chrome directly over CDP (`static=1`, awaiting rendered DOM/fonts and exact panel `opacity === '1'`, dynamically sizing each shot to full `.shell` height), eliminating the washed-out mid-fade `overview-light.png` and bottom card cutoffs across `overview`, `sessions`, and `timing`.
- **Docs Sync**: Updated stale `45s` polling references in `README.md`, `docs/README.en.md`, and dark/light architecture SVGs to match adaptive polling.

## v2.1.1 — 2026-12-21
- **Fix Windows 15-Minute Terminal Flash (`auto_updater.go`)**: Scoped official `AGY_CLI_DISABLE_AUTO_UPDATE=true` solely to sidecar-spawned `agy` child processes (`usage --json`, `login --status`, `login`), preventing `agy.exe`'s built-in 15-minute background updater from spawning an unhidden Windows Terminal window without touching user shell profiles or `settings.json`.
- **Eliminate `cli-*.log` Disk Accumulation**: Passes official `--log-file` (`/dev/null` on macOS/Linux; single truncated `agy-quota-poll.log` inside the sidecar data directory on Windows) to background `agy` invocations, with automatic retry fallback for older CLI versions that do not support `--log-file`.
- **Adaptive Demand-Driven Quota Polling**: Replaced fixed 45-second 24/7 polling with lightweight local transcript `stat` change detection (`getLocalActivitySig()`): 60s when panel is open with new usage, 3m when panel is open idle or during active background coding, 15m when completely idle, and paused in the background when `agy` CLI is not installed or signed out.

## v2.1.0 — 2026-12-19
- **In-Panel `agy` CLI Login & Install Assistant**: Added a contextual frosted-glass assist card and header action button in the **额度统计** tab whenever `agy` CLI is not installed or not signed in — supports one-click browser login (`agy login`), visible native Terminal / PowerShell launch for install or SSO login (Windows uses UTF-16LE `-EncodedCommand`, macOS uses Terminal.app, Linux detects installed terminal emulators), one-click command copy, clickable authorization URL fallback, and automatic status polling. Automatically stays hidden once signed in.
- **Accurate Auth State Detection (`agy login --status`)**: Distinguishes `not_installed`, `not_logged_in`, and transient read errors via official `agy login --status`, exposing `/api/quota/auth-status`, `/api/quota/login`, and `/api/quota/open-terminal`.
- **Windows Default `agy.exe` Discovery Fix**: Prepended `%LOCALAPPDATA%\agy\bin\agy.exe` (official Windows installer path) to `agyCandidates()` so freshly installed `agy` CLI is detected immediately without restarting Antigravity.

## v2.0.1 — 2026-12-19
- **Windows Hot-Update & Installer Runtime Fix**: Added `isHostElectronExe()` guard in `sidecars/monitor/updater.mjs` and `install.mjs` so `sidecar.json` `"command"` keeps `"node"` (or any valid standalone Node path) and never writes `Antigravity.exe` / Electron GUI binaries (which exit immediately without host-injected `ELECTRON_RUN_AS_NODE=1` and cause `exited prematurely before becoming ready`); automatically self-heals corrupted `sidecar.json` entries on update.
- **No-Node Windows Fallback in `install.ps1`**: Falls back to `$env:LOCALAPPDATA\Programs\Antigravity\Antigravity.exe` with `ELECTRON_RUN_AS_NODE=1` when standalone `node.exe` is not on `PATH`; `install.mjs` also passes `ELECTRON_RUN_AS_NODE=1` during `--check` module syntax verification.

## v2.0.0 — 2026-12-19
- **Public Release & Rename**: Renamed repository to public `Baicaioo1/Agy-Borad` (plugin/app display name remains `本地用量看板` / `local-usage-monitor`), with zero-auth public HTTPS hot-update support (`raw.githubusercontent.com` + GitHub REST API) and seamless migration from legacy `local-usage-monitor` installs.
- **Multi-Layer Frosted-Glass UI Refactor**: Sculpted floating glass header with live status pill and full-width 4-column icon tab bar; moved Overview period selector inside the Overview panel; added ultra-subtle SVG glass grain, recessed glass wells, smooth panel transitions, and cubic-Bezier gradient sparklines.
- **Illustrated Docs & Auto-Sync Pipeline**: Added 2x fictional demo screenshots (Dark / Light / Quota / Alert / Sessions / Timing), adaptive dark/light architecture SVGs, one-command `install.sh` / `install.ps1` installers, bilingual README (`README.md` + `docs/README.en.md`), and GitHub Actions auto-sync (`scripts/sync-readme.mjs`).

## v1.3.3 — 2026-12-19
- **Windows Sidecar Startup Fix**: Added dynamic `loadSidecarSdk()` fallback resolver in `main.mjs` and aligned Windows `sidecar.json` `"command"` to `"node"` when `node` is on `PATH` (matching Google's official `swarm` sidecar), plus built-in syntax, SDK, and `sidecar.log` diagnostics in `install.mjs`.

## v1.3.2 — 2026-12-19
- **VisionOS Smoked Frosted-Glass & Deterministic 8-Color Palette**: Introduced deep obsidian ambient mesh with macOS Light Vibrancy acrylic mode and deterministic per-model colors across dual donuts and model tables (eliminating color swaps and error-red confusion).

## v1.3.1 — 2026-12-19
- **Low-Quota Alert Modal & CSS-Grid Heatmap**: Added smooth 25% / 20% / 15% / 10% / 5% / 0% low-quota alert modal (triggers on Antigravity launch and threshold crossings), replaced SVG heatmap axis labels with crisp fixed `12px` CSS-Grid time labels (`00–04时`–`20–24时`), and hardened startup error handling.

## v1.3.0 — 2026-12-19
- **Official Live Quota Auto-Sync & Accuracy Audit**: Integrated official `agy usage --json` polling for both **Gemini** and **Claude & GPT** pools with live delta-slope calibration (multi-device aware); updated Gemini 4 / Claude 5.5 standard API pricing; included `CHECKPOINT` compaction tokens and Antigravity CLI local logs; aligned quota cycles exactly to official reset windows.

## v1.2.1 — 2026-12-19
- **Icon Refresh**: Replaced rectangular teal icon with a transparent 3-bar blue gradient chart SVG across both plugin list and dashboard header.

## v1.2.0 — 2026-12-19
- **4-Tab Obsidian Redesign**: Split dashboard into **概览** (with exact per-model breakdown), **额度统计**, **会话排行**, and **耗时与错误** (avg/P50/P95/max latencies, 24h distribution, 28d health timeline, exact-second error log with conversation jump), with USD/CNY toggle and transparent dark charts.

## v1.1.0 — 2026-12-19
- **One-Click In-Panel Hot Updater**: Added `updater.mjs` supporting local git pull, `gh api`, and credentialed clone updates with atomic file replacement and in-process module hot-reloading.

## v1.0.0 — 2026-12-18
- **Initial Release**: Read-only Antigravity `sidecar_sdk` local usage dashboard with conversation title decoding, context window chart, 28-day heatmap, and token ranking.
