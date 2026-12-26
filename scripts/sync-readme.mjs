#!/usr/bin/env node
/**
 * Automatically syncs version badges, API pricing tables, recent releases,
 * and architecture SVG version tags across README.md and docs/README.en.md
 * from plugin.json, sidecars/monitor/parser.mjs, and CHANGELOG.md.
 *
 * Usage:
 *   node scripts/sync-readme.mjs          # update files in place
 *   node scripts/sync-readme.mjs --check  # exit 1 if out of sync (for CI)
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const CHECK_ONLY = process.argv.includes('--check');
const REPO = 'Baicaioo1/Agy-Board';

const readUtf8 = (p) => readFileSync(p, 'utf8').replace(/\r\n/g, '\n');

const pkg = JSON.parse(readUtf8(join(ROOT, 'plugin.json')));
const version = String(pkg.version || '2.0.0').trim();
const parserMod = await import(pathToFileURL(join(ROOT, 'sidecars', 'monitor', 'parser.mjs')).href);
const pricingRules = Array.isArray(parserMod.MODEL_PRICING_USD_PER_M) ? parserMod.MODEL_PRICING_USD_PER_M : [];

function replaceBlock(content, name, inner) {
  const start = `<!-- AUTO:${name}:START -->`;
  const end = `<!-- AUTO:${name}:END -->`;
  const re = new RegExp(`${escapeRe(start)}[\\s\\S]*?${escapeRe(end)}`);
  if (!re.test(content)) return content;
  return content.replace(re, `${start}\n${inner}\n${end}`);
}

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildBadges(lang) {
  const verLabel = lang === 'zh' ? '版本' : 'version';
  const depLabel = lang === 'zh' ? encodeURIComponent('外部依赖') : 'runtime%20deps';
  const licLabel = lang === 'zh' ? encodeURIComponent('协议') : 'license';
  const cmpLabel = lang === 'zh' ? encodeURIComponent('合规') : 'policy';
  const cmpVal = lang === 'zh' ? encodeURIComponent('零风控 · 零CDP') : 'Zero%20CDP%20·%20Read--Only';
  return [
    `<p align="center">`,
    `  <a href="https://github.com/${REPO}/releases"><img src="https://img.shields.io/badge/${encodeURIComponent(verLabel)}-v${version}-5b8cff?style=flat-square&labelColor=0f172a" alt="Version v${version}" /></a>`,
    `  <img src="https://img.shields.io/badge/node-%3E%3D18-32d583?style=flat-square&logo=node.js&logoColor=white&labelColor=0f172a" alt="Node.js >= 18" />`,
    `  <img src="https://img.shields.io/badge/${depLabel}-0-38c9c0?style=flat-square&labelColor=0f172a" alt="0 Runtime Dependencies" />`,
    `  <img src="https://img.shields.io/badge/${cmpLabel}-${cmpVal}-a78bfa?style=flat-square&labelColor=0f172a" alt="Compliant" />`,
    `  <img src="https://img.shields.io/badge/platform-macOS%20%7C%20Windows%20%7C%20Linux-64748b?style=flat-square&labelColor=0f172a" alt="Platforms" />`,
    `  <a href="${lang === 'zh' ? './LICENSE' : '../LICENSE'}"><img src="https://img.shields.io/badge/${licLabel}-MIT-f0b856?style=flat-square&labelColor=0f172a" alt="MIT License" /></a>`,
    `</p>`,
  ].join('\n');
}

function fmtUsd(v) {
  const n = Number(v);
  const rounded2 = Math.round(n * 100) / 100;
  return `$${Math.abs(n - rounded2) > 1e-6 ? n.toFixed(3) : n.toFixed(2)}`;
}

function buildPricingTable(lang) {
  const header = lang === 'zh'
    ? '| 模型族 | 所属额度池 | 输入 ($/1M) | 缓存读取 ($/1M) | 输出 ($/1M) | 备注 |\n| :--- | :---: | :---: | :---: | :---: | :--- |'
    : '| Model Family | Quota Pool | Input ($/1M) | Cache Read ($/1M) | Output ($/1M) | Notes |\n| :--- | :---: | :---: | :---: | :---: | :--- |';
  const rows = pricingRules
    .filter((r) => !['gemini-other', 'openai-gpt'].includes(r.family))
    .map((r) => {
      const pool = r.pool === '3p' ? 'Claude & GPT' : 'Gemini';
      const note = r.promoUntil
        ? (lang === 'zh' ? `${r.promoUntil} 前促销价 ${fmtUsd(r.promo.input)} / ${fmtUsd(r.promo.cacheRead)} / ${fmtUsd(r.promo.output)}` : `Promo before ${r.promoUntil}: ${fmtUsd(r.promo.input)} / ${fmtUsd(r.promo.cacheRead)} / ${fmtUsd(r.promo.output)}`)
        : (lang === 'zh' ? '标准 API 费率' : 'Standard API rate');
      return `| \`${r.family}\` | ${pool} | ${fmtUsd(r.input)} | ${fmtUsd(r.cacheRead)} | ${fmtUsd(r.output)} | ${note} |`;
    });
  return [header, ...rows].join('\n');
}

function buildRecentReleases(lang) {
  const clPath = join(ROOT, 'CHANGELOG.md');
  if (!existsSync(clPath)) return '';
  const md = readUtf8(clPath);
  const sections = [];
  const rawParts = md.split(/^##\s+/m).slice(1);
  for (const part of rawParts.slice(0, 4)) {
    const lines = part.trim().split('\n');
    const title = lines[0].trim();
    const bullets = lines.slice(1).filter((l) => l.trim().startsWith('- ')).slice(0, 3);
    sections.push(`### ${title}\n${bullets.join('\n')}`);
  }
  const moreLink = lang === 'zh'
    ? `\n查看完整更新历史 → [CHANGELOG.md](./CHANGELOG.md)`
    : `\nFull history → [CHANGELOG.md](../CHANGELOG.md)`;
  return `${sections.join('\n\n')}\n${moreLink}`;
}

const targets = [
  { path: join(ROOT, 'README.md'), lang: 'zh' },
  { path: join(ROOT, 'docs', 'README.en.md'), lang: 'en' },
];

let outOfSync = false;

for (const t of targets) {
  if (!existsSync(t.path)) continue;
  const orig = readUtf8(t.path);
  let next = orig;
  next = replaceBlock(next, 'BADGES', buildBadges(t.lang));
  next = replaceBlock(next, 'PRICING', buildPricingTable(t.lang));
  next = replaceBlock(next, 'RELEASES', buildRecentReleases(t.lang));
  if (next !== orig) {
    if (CHECK_ONLY) {
      console.error(`[sync-readme] Out of sync: ${t.path}`);
      outOfSync = true;
    } else {
      writeFileSync(t.path, next, 'utf8');
      console.log(`[sync-readme] Updated ${t.path}`);
    }
  }
}

for (const svgRel of ['docs/assets/architecture-dark.svg', 'docs/assets/architecture-light.svg']) {
  const svgPath = join(ROOT, ...svgRel.split('/'));
  if (!existsSync(svgPath)) continue;
  const orig = readUtf8(svgPath);
  const next = orig.replace(/(id="arch-ver"[^>]*>)v[^<]+(<\/text>)/, `$1v${version}$2`);
  if (next !== orig) {
    if (CHECK_ONLY) {
      console.error(`[sync-readme] Out of sync: ${svgPath}`);
      outOfSync = true;
    } else {
      writeFileSync(svgPath, next, 'utf8');
      console.log(`[sync-readme] Updated ${svgPath}`);
    }
  }
}

// Keep sidecars/monitor/package.json and fallback version strings in sync with plugin.json.
const sidecarPkgPath = join(ROOT, 'sidecars', 'monitor', 'package.json');
if (existsSync(sidecarPkgPath)) {
  const orig = readUtf8(sidecarPkgPath);
  const parsed = JSON.parse(orig);
  if (parsed.version !== version) {
    parsed.version = version;
    if (CHECK_ONLY) {
      console.error(`[sync-readme] Out of sync: ${sidecarPkgPath} (${orig.trim()} -> ${version})`);
      outOfSync = true;
    } else {
      writeFileSync(sidecarPkgPath, JSON.stringify(parsed, null, 2) + '\n', 'utf8');
      console.log(`[sync-readme] Updated ${sidecarPkgPath}`);
    }
  }
}

for (const [rel, re, repl] of [
  ['sidecars/monitor/main.mjs', /(let readInstalledVersion = \(\) => ')[^']+(';)/, `$1${version}$2`],
  ['sidecars/monitor/index.html', /(id="plugin-ver">)v[^<]+(<\/span>)/, `$1v${version}$2`],
  ['sidecars/monitor/app.js', /(\? `v\$\{data\.pluginMeta\.version\}` : ')v[^']+(';)/, `$1v${version}$2`],
]) {
  const p = join(ROOT, ...rel.split('/'));
  if (!existsSync(p)) continue;
  const orig = readUtf8(p);
  if (!re.test(orig)) continue;
  const next = orig.replace(re, repl);
  if (next !== orig) {
    if (CHECK_ONLY) {
      console.error(`[sync-readme] Out of sync version fallback: ${p}`);
      outOfSync = true;
    } else {
      writeFileSync(p, next, 'utf8');
      console.log(`[sync-readme] Updated ${p}`);
    }
  }
}

if (outOfSync) {
  process.exit(1);
}
console.log(`[sync-readme] OK (v${version})`);
