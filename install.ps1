# One-command installer for Agy-Borad (本地用量看板) — Windows PowerShell
# Usage: irm https://raw.githubusercontent.com/Baicaioo1/Agy-Borad/main/install.ps1 | iex
$ErrorActionPreference = "Stop"

$RepoUrl = if ($env:AGY_BORAD_REPO_URL) { $env:AGY_BORAD_REPO_URL } else { "https://github.com/Baicaioo1/Agy-Borad.git" }
$DestDir = if ($env:AGY_BORAD_DIR) { $env:AGY_BORAD_DIR } else { Join-Path $env:USERPROFILE "Agy-Borad" }

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Error "[Agy-Borad] 未检测到 Node.js，请先安装 Node.js >= 18（推荐 22 LTS）：https://nodejs.org/"
  exit 1
}

$NodeMajor = [int](node -p "process.versions.node.split('.')[0]")
if ($NodeMajor -lt 18) {
  Write-Error "[Agy-Borad] 需要 Node.js >= 18，当前版本：$(node -v)"
  exit 1
}

if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
  Write-Error "[Agy-Borad] 未检测到 git，请先安装 Git for Windows：https://git-scm.com/"
  exit 1
}

if (Test-Path (Join-Path $DestDir ".git")) {
  Write-Host "[Agy-Borad] 检测到已有仓库，正在拉取最新版本：$DestDir"
  git -C $DestDir pull --ff-only origin main
} else {
  Write-Host "[Agy-Borad] 正在克隆仓库到：$DestDir"
  git clone --depth 1 $RepoUrl $DestDir
}

node (Join-Path $DestDir "install.mjs")
