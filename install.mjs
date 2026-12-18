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
const DEFAULT_REPO = 'Baicaioo1/local-usage-monitor';
const DEFAULT_BRANCH = 'main';
const SRC_DIR = dirname(fileURLToPath(import.meta.url));
const DEST_DIR = join(homedir(), '.gemini', 'config', 'plugins', PLUGIN_NAME);
const SIDECAR_JSON = join(DEST_DIR, 'sidecars', 'monitor', 'sidecar.json');
const META_JSON = join(DEST_DIR, 'install_meta.json');

const nodeMajor = Number(process.versions.node.split('.')[0]);
if (!Number.isFinite(nodeMajor) || nodeMajor < 18) {
  console.error(`[${PLUGIN_NAME}] 需要 Node.js >= 18，当前版本为 v${process.versions.node}`);
  process.exit(1);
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

// Configure sidecar.json with this machine's exact Node.js path (keep native separators)
const nodeBin = process.execPath;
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
  repo: existingMeta.repo || DEFAULT_REPO,
  branch: existingMeta.branch || DEFAULT_BRANCH,
  installedCommit: commitSha,
  repoRoot,
  installedAtMs: Date.now(),
}, null, 2) + '\n', 'utf8');

console.log(`[${PLUGIN_NAME}] 安装完成！`);
console.log(`  系统平台 : ${process.platform} (${process.arch})`);
console.log(`  Node 路径: ${nodeBin}`);
console.log(`  插件目录 : ${DEST_DIR}`);
if (commitSha) console.log(`  当前提交 : ${commitSha.slice(0, 7)}`);
console.log('  下一步   : 打开或重启 Antigravity，在 Customizations → Installed 中确认「本地用量看板」已启用；以后可直接在面板右上角一键热更新。');
