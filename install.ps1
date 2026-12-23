# One-command installer for Agy-Board (本地用量看板) — Windows PowerShell
# Usage: irm https://raw.githubusercontent.com/Baicaioo1/Agy-Board/main/install.ps1 | iex
$ErrorActionPreference = "Stop"

$RepoUrl = if ($env:AGY_BOARD_REPO_URL) { $env:AGY_BOARD_REPO_URL } elseif ($env:AGY_BORAD_REPO_URL) { $env:AGY_BORAD_REPO_URL } else { "https://github.com/Baicaioo1/Agy-Board.git" }
$DestDir = if ($env:AGY_BOARD_DIR) { $env:AGY_BOARD_DIR } elseif ($env:AGY_BORAD_DIR) { $env:AGY_BORAD_DIR } else { Join-Path $env:USERPROFILE "Agy-Board" }

$RunnerExe = $null
$UseElectronAsNode = $false
if (Get-Command node -ErrorAction SilentlyContinue) {
  $NodeMajor = [int](node -p "process.versions.node.split('.')[0]")
  if ($NodeMajor -lt 18) {
    Write-Error "[Agy-Board] 需要 Node.js >= 18，当前版本：$(node -v)"
    exit 1
  }
  $RunnerExe = "node"
} else {
  $AgyExe = if ($env:LOCALAPPDATA) { Join-Path $env:LOCALAPPDATA "Programs\Antigravity\Antigravity.exe" } else { "" }
  if ($AgyExe -and (Test-Path $AgyExe)) {
    Write-Host "[Agy-Board] 未检测到独立 Node.js，改用 Antigravity 内置运行时 (ELECTRON_RUN_AS_NODE=1)"
    $RunnerExe = $AgyExe
    $UseElectronAsNode = $true
  } else {
    Write-Error "[Agy-Board] 未检测到 Node.js 或 Antigravity.exe，请先安装 Node.js >= 18（推荐 22 LTS）：https://nodejs.org/"
    exit 1
  }
}

if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
  Write-Error "[Agy-Board] 未检测到 git，请先安装 Git for Windows：https://git-scm.com/"
  exit 1
}

if (Test-Path (Join-Path $DestDir ".git")) {
  Write-Host "[Agy-Board] 检测到已有仓库，正在拉取最新版本：$DestDir"
  git -C $DestDir pull --ff-only origin main
} else {
  Write-Host "[Agy-Board] 正在克隆仓库到：$DestDir"
  git clone --depth 1 $RepoUrl $DestDir
}

$InstallScript = Join-Path $DestDir "install.mjs"
if ($UseElectronAsNode) {
  $PrevElectronRunAsNode = $env:ELECTRON_RUN_AS_NODE
  try {
    $env:ELECTRON_RUN_AS_NODE = "1"
    & $RunnerExe $InstallScript | Out-Host
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  } finally {
    if ($null -eq $PrevElectronRunAsNode) {
      Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
    } else {
      $env:ELECTRON_RUN_AS_NODE = $PrevElectronRunAsNode
    }
  }
} else {
  & $RunnerExe $InstallScript
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}
