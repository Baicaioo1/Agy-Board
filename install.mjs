#!/usr/bin/env node
/**
 * Cross-platform installer for local-usage-monitor (macOS / Windows / Linux).
 * - Copies the plugin into ~/.gemini/config/plugins/local-usage-monitor
 * - Automatically writes the current machine's Node.js binary path into sidecar.json
 * - Records install_meta.json so the in-panel one-click hot-update button works immediately
 * - Never touches ~/.gemini/config/config.json or Antigravity runtime files
 */
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PLUGIN_NAME = 'local-usage-monitor';
const DEFAULT_REPO = 'Baicaioo1/Agy-Board';
const LEGACY_REPOS = new Set(['baicaioo1/local-usage-monitor', 'baicaioo1/agy-borad']);
const DEFAULT_BRANCH = 'main';
const SRC_DIR = dirname(fileURLToPath(import.meta.url));
const DEST_DIR = join(homedir(), '.gemini', 'config', 'plugins', PLUGIN_NAME);
const SIDECAR_JSON = join(DEST_DIR, 'sidecars', 'monitor', 'sidecar.json');
const META_JSON = join(DEST_DIR, 'install_meta.json');

const [nodeMajor, nodeMinor] = process.versions.node.split('.').map(Number);
if (!Number.isFinite(nodeMajor) || nodeMajor < 18) {
  console.error(`[${PLUGIN_NAME}] 需要 Node.js >= 18，当前版本为 v${process.versions.node}`);
  process.exit(1);
}
if (nodeMajor < 18 || (nodeMajor === 18 && nodeMinor < 19) || (nodeMajor === 20 && nodeMinor < 6)) {
  console.warn(`[${PLUGIN_NAME}] 警告：当前 Node.js v${process.versions.node} 可能缺少 module.register() 支持，推荐升级至 Node 20.18+ 或 22 LTS。`);
}

function isHostElectronExe(cmd) {
  const s = String(cmd || '').trim();
  if (!s) return false;
  return /(?:^|[\\/])(?:antigravity|electron)(?:\.exe)?$/i.test(s);
}

function resolveSidecarNodeCommand() {
  const runningInHostElectron = Boolean(process.versions?.electron) || isHostElectronExe(process.execPath);
  if (runningInHostElectron || process.platform === 'win32') {
    return 'node';
  }
  if (['/usr/bin/node', '/usr/local/bin/node', '/opt/homebrew/bin/node'].includes(process.execPath)) {
    return 'node';
  }
  return process.execPath;
}

const FILES_TO_COPY = [
  'plugin.json',
  'README.md',
  'install.mjs',
  join('assets', 'logo.svg'),
  join('sidecars', 'monitor', 'package.json'),
  join('sidecars', 'monitor', 'sidecar.json'),
  join('sidecars', 'monitor', 'parser.mjs'),
  join('sidecars', 'monitor', 'updater.mjs'),
  join('sidecars', 'monitor', 'main.mjs'),
  join('sidecars', 'monitor', 'index.html'),
  join('sidecars', 'monitor', 'styles.css'),
  join('sidecars', 'monitor', 'app.js'),
];

const sameDir = resolve(SRC_DIR) === resolve(DEST_DIR);
if (!sameDir) {
  mkdirSync(DEST_DIR, { recursive: true });
  for (const rel of FILES_TO_COPY) {
    const src = join(SRC_DIR, rel);
    const dst = join(DEST_DIR, rel);
    if (!existsSync(src)) {
      console.error(`[${PLUGIN_NAME}] 缺少文件: ${rel}`);
      process.exit(1);
    }
    mkdirSync(dirname(dst), { recursive: true });
    cpSync(src, dst, { force: true });
  }
}

// Configure sidecar.json with portable "node" when on PATH, else exact Node.js binary
const nodeBin = resolveSidecarNodeCommand();
const manifest = JSON.parse(readFileSync(SIDECAR_JSON, 'utf8'));
manifest.command = nodeBin;
writeFileSync(SIDECAR_JSON, JSON.stringify(manifest, null, 2) + '\n', 'utf8');

// Record commit SHA and git clone root for one-click hot updates
let existingMeta = {};
if (existsSync(META_JSON)) {
  try { existingMeta = JSON.parse(readFileSync(META_JSON, 'utf8')); } catch {}
}
let commitSha = existingMeta.installedCommit || '';
let repoRoot = existingMeta.repoRoot || '';
if (existsSync(join(SRC_DIR, '.git'))) {
  repoRoot = resolve(SRC_DIR).replace(/\\/g, '/');
  try {
    const sha = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: SRC_DIR,
      encoding: 'utf8',
      timeout: 3000,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim().toLowerCase();
    if (/^[0-9a-f]{40}$/.test(sha)) commitSha = sha;
  } catch {}
}

writeFileSync(META_JSON, JSON.stringify({
  repo: (existingMeta.repo && !LEGACY_REPOS.has(existingMeta.repo.toLowerCase())) ? existingMeta.repo : DEFAULT_REPO,
  branch: existingMeta.branch || DEFAULT_BRANCH,
  installedCommit: commitSha,
  repoRoot,
  installedAtMs: Date.now(),
}, null, 2) + '\n', 'utf8');

console.log(`[${PLUGIN_NAME}] 安装完成！`);
console.log(`  系统平台 : ${process.platform} (${process.arch})`);
console.log(`  Node 路径: ${process.execPath} (sidecar command: ${nodeBin})`);
console.log(`  插件目录 : ${DEST_DIR}`);
if (commitSha) console.log(`  当前提交 : ${commitSha.slice(0, 7)}`);

// Syntax check installed sidecar modules
for (const mod of ['main.mjs', 'parser.mjs', 'updater.mjs']) {
  try {
    execFileSync(process.execPath, ['--check', join(DEST_DIR, 'sidecars', 'monitor', mod)], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 5000,
    });
  } catch (err) {
    console.warn(`  [警告] ${mod} 语法校验未通过: ${err?.stderr?.toString()?.trim() || err.message}`);
  }
}

// Diagnostic: check sidecar_sdk presence & recent sidecar.log
const sdkPath = join(homedir(), '.gemini', 'antigravity', 'lib', 'node_modules', 'sidecar_sdk', 'index.mjs');
console.log(`  SDK 状态 : ${existsSync(sdkPath) ? `已就绪 (${sdkPath})` : `未找到 (${sdkPath})`}`);
const logPath = join(homedir(), '.gemini', 'antigravity', 'sidecar_data', PLUGIN_NAME, 'monitor', 'logs', 'sidecar.log');
console.log(`  日志路径 : ${logPath}`);
if (existsSync(logPath)) {
  try {
    const lines = readFileSync(logPath, 'utf8').trim().split(/\r?\n/).slice(-12);
    if (lines.length) {
      console.log('  [诊断] 最近一次 sidecar.log:');
      for (const line of lines) console.log(`    ${line}`);
    }
  } catch {}
}

console.log('  下一步   : 打开或重启 Antigravity，在 Customizations → Installed 中确认「本地用量看板」已启用；以后可直接在面板右上角一键热更新。');
