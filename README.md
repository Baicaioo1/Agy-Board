# 本地用量看板 (`local-usage-monitor`)

基于 Antigravity 官方 `sidecar_sdk` 构建的深/浅双色毛玻璃中文侧边栏用量与上下文看板，支持 macOS、Windows 与 Linux。

## 合规与安全设计
- **零运行时侵入**：不开启 `--remote-debugging-port`，不进行 CDP 注入，不修改 `app.asar` 或宿主任何文件。
- **零未公开接口**：不扫描二进制，不调用未公开的内部 Language Server RPC，不读取 OAuth/钥匙串凭据。
- **零外网请求**：100% 本地只读 `~/.gemini/antigravity/brain/*/.system_generated/logs/transcript.jsonl` 与 `~/.gemini/antigravity/annotations/*.pbtxt`。

## 核心功能
- **顶部 KPI + 迷你折线图**：支持 `5h / 今日 / 7天 / 30天 / 累计` 切换，查看请求次数、累计 Token、缓存命中率与按公开费率估算的等价费用。
- **28 天用量热力图**：支持 `Token / 请求 / 费用` 一键切换，悬浮查看每 4 小时明细。
- **模型健康时间线 & 双环形图 & 堆叠柱状图**：直观展示各模型每日状态、Token 分布、预估费用分布及近 7/14 天新输入/缓存/输出柱状图。
- **可选会话上下文 & 会话 Token 排行榜**：直接读取官方侧边栏会话标题，支持下拉自由切换任意会话查看上下文曲线，也可在排行榜按 `总 Token / 上下文 / 输出 / 最近` 排序、筛选并一键联动。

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
