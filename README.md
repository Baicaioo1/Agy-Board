<div align="center">

<img src="assets/logo.svg" width="84" height="84" alt="Agy-Borad Logo" />

# Agy-Borad

**本地用量看板 · 100% 合规的 Google Antigravity 烟熏毛玻璃用量与官方额度侧边栏**

**简体中文（当前）** &nbsp;·&nbsp; [English](./docs/README.en.md)

[快速安装](#快速安装) &nbsp;·&nbsp; [架构与合规](#架构与合规设计) &nbsp;·&nbsp; [功能一览](#四分栏图文一览) &nbsp;·&nbsp; [费率表](#模型参考费率表) &nbsp;·&nbsp; [更新记录](#近期更新)

<!-- AUTO:BADGES:START -->
<p align="center">
  <a href="https://github.com/Baicaioo1/Agy-Borad/releases"><img src="https://img.shields.io/badge/%E7%89%88%E6%9C%AC-v2.1.2-5b8cff?style=flat-square&labelColor=0f172a" alt="Version v2.1.2" /></a>
  <img src="https://img.shields.io/badge/node-%3E%3D18-32d583?style=flat-square&logo=node.js&logoColor=white&labelColor=0f172a" alt="Node.js >= 18" />
  <img src="https://img.shields.io/badge/%E5%A4%96%E9%83%A8%E4%BE%9D%E8%B5%96-0-38c9c0?style=flat-square&labelColor=0f172a" alt="0 Runtime Dependencies" />
  <img src="https://img.shields.io/badge/%E5%90%88%E8%A7%84-%E9%9B%B6%E9%A3%8E%E6%8E%A7%20%C2%B7%20%E9%9B%B6CDP-a78bfa?style=flat-square&labelColor=0f172a" alt="Compliant" />
  <img src="https://img.shields.io/badge/platform-macOS%20%7C%20Windows%20%7C%20Linux-64748b?style=flat-square&labelColor=0f172a" alt="Platforms" />
  <a href="./LICENSE"><img src="https://img.shields.io/badge/%E5%8D%8F%E8%AE%AE-MIT-f0b856?style=flat-square&labelColor=0f172a" alt="MIT License" /></a>
</p>
<!-- AUTO:BADGES:END -->

<br />

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/overview-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="docs/screenshots/overview-light.png" />
  <img src="docs/screenshots/overview-dark.png" width="100%" alt="Agy-Borad 本地用量看板 概览界面预览（深浅自适应）" />
</picture>

<sub>以上预览均由离线演示脚本基于虚构工程会话自动渲染，不包含任何真实用户数据或个人路径。仓库名为 <code>Agy-Borad</code>，Antigravity 客户端内插件与侧边栏名称保持 <strong>本地用量看板</strong>（<code>local-usage-monitor</code>）。</sub>

</div>

<br />

> 无需 CDP 注入、无需魔改客户端、无需抓取未公开内部 RPC，也不读取任何钥匙串或 OAuth 凭据。**Agy-Borad** 基于官方 `sidecar_sdk` 与公开 CLI `agy usage --json` 构建，以多层烟熏毛玻璃质感实时呈现本地 Token 消耗、官方 5h / 周额度、会话上下文与耗时错误分布。

| 外部依赖 | 客户端侵入 / 风控 | 实测斜率校准 | 支持平台 |
| :---: | :---: | :---: | :---: |
| **0**<br><sub>纯原生 Node.js ESM</sub> | **0**<br><sub>零 CDP · 零内部 RPC · 零补丁</sub> | **99.99%**<br><sub>官方 Δcost / Δused 实时反推</sub> | **macOS · Windows · Linux**<br><sub>Node.js ≥ 18（推荐 22 LTS）</sub> |

---

## 架构与合规设计

<div align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/architecture-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/architecture-light.svg" />
  <img src="docs/assets/architecture-dark.svg" width="100%" alt="Agy-Borad 零侵入合规架构图" />
</picture>
</div>

| 维度 | Agy-Borad（本地用量看板） | CDP 注入 / 内部 RPC 抓包工具 |
| :--- | :---: | :---: |
| `--remote-debugging-port` / CDP 注入 | **不需要（0）** | 通常开启调试端口并注入 JS |
| 修改 `app.asar` / 客户端文件 | **不需要（0）** | 可能修改宿主资源 |
| 调用未公开内部 Language Server RPC | **不需要（0）** | 探测本地端口与内部接口 |
| 读取 OAuth / Keychain 凭据 | **不需要（0）** | 部分工具直接读取令牌 |
| 官方额度来源 | 官方 CLI `agy usage --json` | 内部私有协议 |
| 网络监听范围 | 仅 `127.0.0.1` 回环网关 | 视实现而定 |

---

## 四分栏图文一览

### 1. 概览 — 多层毛玻璃指标卡、各精确模型消耗、透明热力图与双环形图
- 周期选择器（`5h / 今日 / 7天 / 30天 / 累计`）内聚至概览顶部，全局头部保持克制清爽。
- 三次贝塞尔渐变折线卡、固定 8 色模型映射（双环形图同模型颜色完全一致）、固定 `12px` 时段轴 CSS-Grid 热力图（`00–04时`–`20–24时`）以及 `USD / CNY` 实时切换。
- 完整合并 **App + CLI** 本地日志及上下文压缩（`CHECKPOINT`）真实 Token 消耗。

### 2. 额度统计 — 官方双模型池实时同步 + 实测扣减斜率校准
<p align="center">
  <img src="docs/screenshots/quota-dark.png" width="96%" alt="Agy-Borad 官方双模型池额度统计" />
</p>

- 按需自适应调用官方 `agy usage --json` 同步 **Gemini 模型组** 与 **Claude & GPT 模型组** 的 5 小时与周剩余额度及精确重置倒计时（面板活跃 60s / 后台编码 3m / 空闲 15m），自动隔离 CLI 更新弹窗与日志堆积，未登录时提供面板内一键登录协助（亦支持手动点「同步官方额度」）。
- 严格按官方 `[reset_time - window, reset_time]` 周期归集消耗，并自动通过实时扣减斜率 $\Delta\text{cost} / \Delta\text{used}$ 校准 100% 满额 Token 与等价价格，多设备共用账号时自动标注下限参考。

### 3. 低额度阶梯预警弹窗 — `25% / 20% / 15% / 10% / 5% / 0%`
<p align="center">
  <img src="docs/screenshots/alert-dark.png" width="88%" alt="Agy-Borad 低额度预警弹窗" />
</p>

- 启动 Antigravity 时自动检测当前官方剩余额度，低于 **25%** 即以丝滑磨砂动画弹窗提醒；每跨过下一档（**20% / 15% / 10% / 5%**）再次提醒，降至 **0%** 显示红警「已耗尽」，点击「查看额度详情」直达对应模型池。

### 4. 会话排行 & 耗时与错误 — 上下文曲线与精确到秒排错日志
<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/sessions-dark.png" alt="Agy-Borad 会话排行与上下文曲线" /></td>
    <td width="50%"><img src="docs/screenshots/timing-dark.png" alt="Agy-Borad 耗时与错误分析" /></td>
  </tr>
  <tr>
    <td align="center"><sub><strong>会话排行</strong>：解码官方中文标题、支持搜索排序与上下文曲线联动</sub></td>
    <td align="center"><sub><strong>耗时与错误</strong>：均值/P50/P95/峰值耗时、24h 分布、健康时间线与秒级错误跳转</sub></td>
  </tr>
</table>

---

## 快速安装

前置条件：已安装 **Node.js ≥ 18**（推荐 22 LTS）与 **Git**；如需自动同步官方实时额度，请同时安装并登录官方 `agy` CLI（`agy login`）。

### 一键安装（推荐）

**macOS / Linux：**
```bash
curl -fsSL https://raw.githubusercontent.com/Baicaioo1/Agy-Borad/main/install.sh | sh
```

**Windows（PowerShell）：**
```powershell
irm https://raw.githubusercontent.com/Baicaioo1/Agy-Borad/main/install.ps1 | iex
```

<details>
<summary>手动克隆安装 & 一键热更新说明</summary>

#### 手动克隆
```bash
git clone --depth 1 https://github.com/Baicaioo1/Agy-Borad.git ~/Agy-Borad
node ~/Agy-Borad/install.mjs
```

#### Windows 手动克隆
```powershell
git clone --depth 1 https://github.com/Baicaioo1/Agy-Borad.git "$env:USERPROFILE\Agy-Borad"
node "$env:USERPROFILE\Agy-Borad\install.mjs"
```

#### 面板内一键热更新（零命令行）
安装完成后，以后有新版本时只需点击看板右上角 **「热更新」** 按钮：
- 公开仓库自动走零鉴权 HTTPS 拉取（无需配置 `gh` 或 Git 凭据，亦兼容本地 `git pull` / `gh api`）；
- 自动识别并无缝迁移旧仓库名 `local-usage-monitor`；
- Windows 端自动保持 `"command": "node"` 并内置 `sidecar_sdk` 动态兜底加载器与 `install.mjs` 启动诊断输出。

安装后打开或重启 Antigravity，在 **Customizations → Installed** 确认 **「本地用量看板」** 已开启即可使用。
</details>

---

## 模型参考费率表

> 本表由 `scripts/sync-readme.mjs` 每次更新自动从 `sidecars/monitor/parser.mjs` 同步生成（仅用于本地等价费用估算，单位 USD / 1M Token，输出含思考 Token）。

<!-- AUTO:PRICING:START -->
| 模型族 | 所属额度池 | 输入 ($/1M) | 缓存读取 ($/1M) | 输出 ($/1M) | 备注 |
| :--- | :---: | :---: | :---: | :---: | :--- |
| `gemini-4-carbon` | Gemini | $4.00 | $0.20 | $20.00 | 2026-12-01 前促销价 $2.00 / $0.10 / $10.00 |
| `gemini-4-neon` | Gemini | $3.00 | $0.15 | $15.00 | 标准 API 费率 |
| `gemini-4-hydrogen` | Gemini | $1.50 | $0.075 | $7.50 | 标准 API 费率 |
| `gemini-flash` | Gemini | $0.30 | $0.03 | $2.50 | 标准 API 费率 |
| `gemini-pro` | Gemini | $1.25 | $0.125 | $10.00 | 标准 API 费率 |
| `claude-opus-5-5` | Claude & GPT | $4.00 | $0.20 | $20.00 | 标准 API 费率 |
| `claude-sonnet-5-5` | Claude & GPT | $2.00 | $0.10 | $10.00 | 标准 API 费率 |
| `claude-opus` | Claude & GPT | $5.00 | $0.50 | $25.00 | 标准 API 费率 |
| `claude-sonnet` | Claude & GPT | $3.00 | $0.30 | $15.00 | 标准 API 费率 |
| `claude-haiku` | Claude & GPT | $0.80 | $0.08 | $4.00 | 标准 API 费率 |
<!-- AUTO:PRICING:END -->

---

## 近期更新

> 以下记录与顶部徽章、架构图版本号均由 GitHub Actions 在 `plugin.json`、`parser.mjs` 或 `CHANGELOG.md` 变更时自动同步。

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

查看完整更新历史 → [CHANGELOG.md](./CHANGELOG.md)
<!-- AUTO:RELEASES:END -->

---

## 自动维护与本地开发

- **自动同步 README / 徽章 / 架构图**：`node scripts/sync-readme.mjs`（CI 校验：`node scripts/sync-readme.mjs --check`）
- **重新生成脱敏演示截图**：`node scripts/capture-screenshots.mjs`（需本机安装 Google Chrome）
- **开源协议**：[MIT License](./LICENSE)
