# 本地用量看板 (`local-usage-monitor`)

基于 Antigravity 官方 `sidecar_sdk` 构建的深/浅双色 Obsidian 暗黑玻璃质感中文侧边栏看板，支持 macOS、Windows 与 Linux。

## 合规与安全设计
- **零运行时侵入**：不开启 `--remote-debugging-port`，不进行 CDP 注入，不修改 `app.asar` 或宿主任何文件。
- **零未公开接口**：不扫描二进制，不调用未公开的内部 Language Server RPC，不读取 OAuth/钥匙串凭据。
- **默认零外网请求**：常规运行 100% 本地只读 `~/.gemini/antigravity/brain/*/.system_generated/logs/transcript.jsonl` 与 `~/.gemini/antigravity/annotations/*.pbtxt`；仅在你主动点击「热更新」时连接 GitHub 拉取更新。

## 核心功能（四分栏）
- **概览**：`5h / 今日 / 7天 / 30天 / 累计` 切换与 `USD / CNY` 币种切换；顶部 KPI 折线卡、各精确模型消耗明细（请求数、Token、缓存命中率、估算费用）、28 天无背景透明热力图、Token/费用双环形图与每日堆叠柱状图。
- **额度统计**：每 5 秒实时刷新 **5 小时滚动窗口** 与 **本周 / 7 天滚动窗口** 的已用 Token、估算价格、历史峰值及速率推算，并支持填入官方 `View Usage` 剩余百分比反推 100% 满额 Token 与价格。
- **会话排行**：独立分栏查看任意选中会话（读取官方侧边栏标题）的上下文成长曲线与多维排行榜（支持按 `总 Token / 上下文 / 输出 / 最近` 排序、标题检索与一键联动）。
- **耗时与错误**：统计请求响应耗时（均值 / P50 / P95 / 峰值）、各模型响应耗时排行、24 小时请求与错误分布、28 天模型健康时间线、错误类型分布及带精确时间戳与会话跳转的错误明细。

## 安装到其他 Mac / Windows 电脑

前置条件：目标电脑已安装 **Node.js ≥ 18**（终端运行 `node -v` 确认）。

### macOS（终端）
```bash
git clone https://github.com/Baicaioo1/local-usage-monitor.git ~/local-usage-monitor
node ~/local-usage-monitor/install.mjs
```
（若目标 Mac 已登录 `gh` CLI，也可直接用 `gh repo clone Baicaioo1/local-usage-monitor ~/local-usage-monitor`。）

### Windows（PowerShell）
```powershell
git clone https://github.com/Baicaioo1/local-usage-monitor.git "$env:USERPROFILE\local-usage-monitor"
node "$env:USERPROFILE\local-usage-monitor\install.mjs"
```

### 后续一键热更新（免命令行）
安装完成后，以后有新版本时只需在侧边栏面板右上角点击 **「热更新」** 按钮：
- 自动对接 GitHub 仓库拉取最新文件并保留本机 `node` 路径；
- 仅前端更新自动刷新页面，涉及后端更新自动重启 Sidecar 并自动重载，全程无需手动敲命令或重启 Antigravity。
- 若使用私有仓库，请确保目标电脑已登录 `gh auth login` 或配置好 Git 凭据管理器（macOS Keychain / Windows Git Credential Manager）。

安装完成后打开（或重启）Antigravity，进入 **Customizations → Installed** 确认 **「本地用量看板」** 已开启即可在侧边栏打开。
