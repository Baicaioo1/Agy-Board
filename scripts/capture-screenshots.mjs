#!/usr/bin/env node
/**
 * Generates sanitized, fictional 2x README screenshots using headless Chrome.
 * Zero real user data or local paths are ever read or embedded.
 */
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const OUT_DIR = join(ROOT, 'docs', 'screenshots');
const CHROME = process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const PORT = Number(process.env.DEMO_PORT || 49226);
const TOKEN = 'demo';

if (!existsSync(CHROME)) {
  console.error(`Chrome not found at: ${CHROME}`);
  process.exit(1);
}

const DEMO_CONVS = [
  { id: '11111111-1111-4111-8111-111111111101', title: '重构用户鉴权与 Token 刷新', model: 'gemini-4-neon-xhigh', turns: 42, scale: 1.3 },
  { id: '11111111-1111-4111-8111-111111111102', title: '优化 WebGL 渲染管线性能', model: 'gemini-4-hydrogen-xhigh', turns: 58, scale: 1.2 },
  { id: '11111111-1111-4111-8111-111111111103', title: '修复 Windows 端 Sidecar 启动兼容性', model: 'gemini-4-neon-high', turns: 28, scale: 1.0 },
  { id: '11111111-1111-4111-8111-111111111104', title: '多端增量额度校准算法', model: 'gemini-4-hydrogen-xhigh', turns: 36, scale: 1.1 },
  { id: '11111111-1111-4111-8111-111111111105', title: 'PostgreSQL 慢查询索引优化', model: 'claude-opus-5-5-high', turns: 16, scale: 0.9 },
  { id: '11111111-1111-4111-8111-111111111106', title: '重构前端路由懒加载', model: 'gemini-4-carbon-low', turns: 22, scale: 0.85 },
  { id: '11111111-1111-4111-8111-111111111107', title: '编写 E2E 自动化测试套件', model: 'claude-sonnet-5-5-low', turns: 19, scale: 0.8 },
  { id: '11111111-1111-4111-8111-111111111108', title: 'CI/CD 流水线构建加速', model: 'gemini-4-hydrogen-tiered-high', turns: 30, scale: 0.95 },
];

function createFictionalAppData(dir) {
  const brainDir = join(dir, 'brain');
  const annDir = join(dir, 'annotations');
  mkdirSync(brainDir, { recursive: true });
  mkdirSync(annDir, { recursive: true });

  const now = Date.now();
  let seed = 42;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };

  for (let cIdx = 0; cIdx < DEMO_CONVS.length; cIdx += 1) {
    const c = DEMO_CONVS[cIdx];
    const logDir = join(brainDir, c.id, '.system_generated', 'logs');
    mkdirSync(logDir, { recursive: true });
    writeFileSync(join(annDir, `${c.id}.pbtxt`), `title: "${c.title}"\n`, 'utf8');

    const entries = [];
    const daysSpan = 26;
    let ctx = Math.round(14000 * c.scale);
    let stepIdx = 0;
    const baseMs = now - (cIdx * 3.1 + 0.1) * 86400 * 1000;

    for (let t = 0; t < c.turns; t += 1) {
      const spreadBack = Math.round((c.turns - t) * (15 + rand() * 85) * 60 * 1000);
      const ts = Math.min(now - 60000, now - Math.floor((t === c.turns - 1 ? cIdx * 0.2 : (cIdx * 1.8 + rand() * daysSpan * 0.45)) * 86400 * 1000) - (t < 8 ? 0 : spreadBack));
      const iso = new Date(Math.max(now - 27 * 86400 * 1000, Math.min(now - 20000, t > c.turns - 10 ? now - (c.turns - t) * 14 * 60 * 1000 : ts))).toISOString();

      if (t % 7 === 0) {
        entries.push(JSON.stringify({
          step_index: stepIdx++,
          source: 'USER',
          type: 'USER_INPUT',
          created_at: iso,
          content: `<USER_REQUEST>${c.title} - step ${t + 1}</USER_REQUEST>`,
        }));
      }

      if (t > 0 && t % 21 === 0) {
        entries.push(JSON.stringify({
          step_index: stepIdx++,
          source: 'SYSTEM',
          type: 'CHECKPOINT',
          created_at: iso,
          input_tokens: 18400,
          cache_read_tokens: 142000,
          output_tokens: 4200,
          content: 'compaction checkpoint',
        }));
        ctx = Math.round(ctx * 0.35);
      }

      const freshIn = Math.round((3200 + rand() * 14500) * c.scale);
      const cacheRead = Math.round(ctx * (0.85 + rand() * 0.12));
      const outTok = Math.round((680 + rand() * 4800) * c.scale);
      ctx = Math.min(280000, ctx + Math.round(freshIn * 0.48));

      const isErr = (cIdx === 0 && t === 12) || (cIdx === 1 && t === 25) || (cIdx === 2 && t === 11);
      if (isErr) {
        entries.push(JSON.stringify({
          step_index: stepIdx++,
          source: 'SYSTEM',
          type: 'ERROR_MESSAGE',
          created_at: iso,
          error: t % 2 === 0 ? 'stream reading error: stream idle timeout (5m0s)' : 'Post "https://api.example": EOF',
        }));
      }

      entries.push(JSON.stringify({
        step_index: stepIdx++,
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        status: isErr && t === 12 ? 'ERROR' : 'DONE',
        created_at: iso,
        model: c.model,
        input_tokens: freshIn,
        cache_read_tokens: cacheRead,
        output_tokens: outTok,
        ...(isErr && t === 12 ? { error: 'stream idle timeout (5m0s)' } : {}),
      }));

      const nextIso = new Date(Date.parse(iso) + Math.round((4 + rand() * 32) * 1000)).toISOString();
      entries.push(JSON.stringify({
        step_index: stepIdx++,
        source: 'TOOL',
        type: 'GENERIC',
        created_at: nextIso,
      }));
    }

    writeFileSync(join(logDir, 'transcript.jsonl'), entries.join('\n') + '\n', 'utf8');
  }
}

function buildDemoQuotaSnapshot() {
  const now = Date.now();
  const gem5hReset = new Date(now + (2 * 3600 + 48 * 60) * 1000).toISOString();
  const gemWkReset = new Date(now + (1 * 86400 + 9 * 3600) * 1000).toISOString();
  const tpWkReset = new Date(now + (2 * 86400 + 16 * 3600) * 1000).toISOString();
  return {
    status: 'ok',
    source: 'agy usage --json',
    cliPath: 'agy',
    fetchedAtMs: now,
    refreshing: false,
    error: '',
    description: 'Demo snapshot with fictional quota values.',
    groups: [
      {
        id: 'gemini',
        name: 'Gemini 模型组',
        rawName: 'Gemini Models',
        description: 'Gemini Neon, Carbon, Hydrogen',
        buckets: [
          {
            id: 'gemini-5h', groupId: 'gemini', groupName: 'Gemini 模型组', window: '5h', windowMs: 5 * 3600 * 1000,
            remainingFraction: 0.864, usedFraction: 0.136, resetTime: gem5hReset, resetTimeMs: Date.parse(gem5hReset),
            cycleStartMs: Date.parse(gem5hReset) - 5 * 3600 * 1000, name: 'Five Hour Limit Remaining', description: '',
          },
          {
            id: 'gemini-weekly', groupId: 'gemini', groupName: 'Gemini 模型组', window: 'weekly', windowMs: 7 * 86400 * 1000,
            remainingFraction: 0.238, usedFraction: 0.762, resetTime: gemWkReset, resetTimeMs: Date.parse(gemWkReset),
            cycleStartMs: Date.parse(gemWkReset) - 7 * 86400 * 1000, name: 'Weekly Limit Remaining', description: '',
          },
        ],
      },
      {
        id: '3p',
        name: 'Claude & GPT 模型组',
        rawName: 'Claude and GPT models',
        description: 'Claude Opus 5.5, Claude Sonnet 5.5',
        buckets: [
          {
            id: '3p-5h', groupId: '3p', groupName: 'Claude & GPT 模型组', window: '5h', windowMs: 5 * 3600 * 1000,
            remainingFraction: 1, usedFraction: 0, resetTime: '', resetTimeMs: 0, cycleStartMs: 0,
            name: 'Five Hour Limit Remaining', description: '',
          },
          {
            id: '3p-weekly', groupId: '3p', groupName: 'Claude & GPT 模型组', window: 'weekly', windowMs: 7 * 86400 * 1000,
            remainingFraction: 0.162, usedFraction: 0.838, resetTime: tpWkReset, resetTimeMs: Date.parse(tpWkReset),
            cycleStartMs: Date.parse(tpWkReset) - 7 * 86400 * 1000, name: 'Weekly Limit Remaining', description: '',
          },
        ],
      },
    ],
    buckets: [],
    calibration: {
      byBucket: {
        'gemini-5h': { sampleCount: 12, observedUsedFrac: 0.08, medianFullTokens: 1480000000, medianFullCostUsd: 600, lastSampleTs: now },
        'gemini-weekly': { sampleCount: 9, observedUsedFrac: 0.22, medianFullTokens: 5120000000, medianFullCostUsd: 2400, lastSampleTs: now },
      },
      weeklyTo5hRatio: { gemini: { ratio: 4.0, sampleCount: 9 } },
    },
  };
}

async function waitHealth(url) {
  for (let i = 0; i < 30; i += 1) {
    try {
      const r = await fetch(url);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error('Demo sidecar failed to become ready');
}

const tmpAppData = mkdtempSync(join(tmpdir(), 'agy-borad-demo-'));
mkdirSync(OUT_DIR, { recursive: true });
createFictionalAppData(tmpAppData);

const realHome = homedir();
const serverProc = spawn(process.execPath, ['main.mjs'], {
  cwd: join(ROOT, 'sidecars', 'monitor'),
  env: {
    ...process.env,
    HOME: tmpAppData,
    USERPROFILE: tmpAppData,
    NODE_PATH: join(realHome, '.gemini', 'antigravity', 'lib', 'node_modules'),
    ANTIGRAVITY_APP_DATA_DIR: tmpAppData,
    ANTIGRAVITY_LS_ADDRESS: '127.0.0.1:1',
    ANTIGRAVITY_CSRF_TOKEN: 'demo',
    ANTIGRAVITY_SIDECAR_WEB_PORT: String(PORT),
    ANTIGRAVITY_SIDECAR_UI_TOKEN: TOKEN,
    AGY_DEMO_QUOTA_JSON: JSON.stringify(buildDemoQuotaSnapshot()),
  },
  stdio: ['ignore', 'pipe', 'inherit'],
});

try {
  await waitHealth(`http://127.0.0.1:${PORT}/healthz`);
  const shots = [
    { file: 'overview-dark.png', query: 'tab=overview&theme=dark&hideAlert=1', size: '960,860' },
    { file: 'overview-light.png', query: 'tab=overview&theme=light&hideAlert=1', size: '960,860' },
    { file: 'quota-dark.png', query: 'tab=quota&theme=dark&hideAlert=1', size: '960,820' },
    { file: 'alert-dark.png', query: 'tab=overview&theme=dark&showAlert=1', size: '960,720' },
    { file: 'sessions-dark.png', query: 'tab=sessions&theme=dark&hideAlert=1', size: '960,820' },
    { file: 'timing-dark.png', query: 'tab=timing&theme=dark&hideAlert=1', size: '960,860' },
  ];

  for (const s of shots) {
    const outPath = join(OUT_DIR, s.file);
    const url = `http://127.0.0.1:${PORT}/?token=${TOKEN}&${s.query}`;
    execFileSync(CHROME, [
      '--headless=new',
      '--disable-gpu',
      '--hide-scrollbars',
      '--force-device-scale-factor=2',
      `--window-size=${s.size}`,
      '--virtual-time-budget=3500',
      `--screenshot=${outPath}`,
      url,
    ], { stdio: 'ignore', timeout: 30000 });
    const sz = statSync(outPath).size;
    console.log(`Captured ${s.file} (${Math.round(sz / 1024)} KB)`);
  }
} finally {
  serverProc.kill('SIGTERM');
  rmSync(tmpAppData, { recursive: true, force: true });
}
