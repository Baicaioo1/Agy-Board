#!/usr/bin/env node
/**
 * Cross-platform installer for local-usage-monitor (macOS / Windows / Linux).
 * - Copies the plugin into ~/.gemini/config/plugins/local-usage-monitor
 * - Automatically writes the current machine's Node.js binary path into sidecar.json
 * - Never touches ~/.gemini/config/config.json or Antigravity runtime files
 */
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PLUGIN_NAME = 'local-usage-monitor';
const SRC_DIR = dirname(fileURLToPath(import.meta.url));
const DEST_DIR = join(homedir(), '.gemini', 'config', 'plugins', PLUGIN_NAME);
const SIDECAR_JSON = join(DEST_DIR, 'sidecars', 'monitor', 'sidecar.json');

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

// Configure sidecar.json with this machine's exact Node.js path (works on macOS/Windows/Linux)
const nodeBin = process.execPath.replace(/\\/g, '/');
const manifest = JSON.parse(readFileSync(SIDECAR_JSON, 'utf8'));
manifest.command = nodeBin;
writeFileSync(SIDECAR_JSON, JSON.stringify(manifest, null, 2) + '\n', 'utf8');

console.log(`[${PLUGIN_NAME}] 安装完成！`);
console.log(`  系统平台 : ${process.platform} (${process.arch})`);
console.log(`  Node 路径: ${nodeBin}`);
console.log(`  插件目录 : ${DEST_DIR}`);
console.log('  下一步   : 打开或重启 Antigravity，在 Customizations → Installed 中确认「本地用量看板」已启用即可。');
