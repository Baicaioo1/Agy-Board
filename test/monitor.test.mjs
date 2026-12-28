import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import {
  classifyError,
  createUsageScanner,
  estimateCostUsd,
  parseAgyUsageJson,
  parseAnnotationTitle,
  parseTranscriptText,
  resolveQuietAgyLogPath,
} from '../sidecars/monitor/parser.mjs';
import {
  DEFAULT_REPO,
  applyFilesWithRollback,
  fetchFilesViaLocalRepo,
  isHostElectronExe,
  readInstallMeta,
} from '../sidecars/monitor/updater.mjs';

test('estimateCostUsd applies standard and promo pricing', () => {
  // gemini-4-carbon: promo until 2026-12-01 (in 2.0, cache 0.1, out 10.0), standard (in 4.0, cache 0.2, out 20.0)
  const promo = estimateCostUsd('gemini-4-carbon', 1_000_000, 1_000_000, 1_000_000, '2026-11-30');
  assert.equal(promo, 12.1);
  const standard = estimateCostUsd('gemini-4-carbon', 1_000_000, 1_000_000, 1_000_000, '2026-12-01');
  assert.equal(standard, 24.2);
  // gemini-4-neon: in 3.0, cache 0.15, out 15.0
  const neon = estimateCostUsd('gemini-4-neon', 500_000, 1_000_000, 200_000, '2026-12-24');
  assert.equal(neon, 1.5 + 0.15 + 3.0);
});

test('parseAnnotationTitle prefers custom_title and unescapes octal UTF-8', () => {
  const pbtxt = [
    'title: "fallback title"',
    'custom_title: "\\344\\270\\255\\346\\226\\207\\n\\tTitle"',
  ].join('\n');
  assert.equal(parseAnnotationTitle(pbtxt), '中文 Title');
  assert.equal(parseAnnotationTitle('title: "Only Title"'), 'Only Title');
  assert.equal(parseAnnotationTitle(''), '');
});

test('classifyError categorizes errors and redacts URLs', () => {
  assert.equal(classifyError('anything', 'CANCELED').category, 'canceled');
  assert.equal(classifyError('stream idle timeout (30s)').category, 'timeout');
  assert.equal(classifyError('HTTP 429 RESOURCE_EXHAUSTED').category, 'quota');
  assert.equal(classifyError('unexpected EOF reading stream').category, 'network');
  assert.equal(classifyError('503 service unavailable').category, 'server');
  const other = classifyError('failed calling https://secret.example.com/tok?a=1 boom');
  assert.equal(other.category, 'other');
  assert.ok(!other.summary.includes('secret.example.com'));
  assert.ok(other.summary.includes('[endpoint]'));
});

test('parseTranscriptText aggregates prompts, checkpoints, turns, and errors', () => {
  const lines = [
    '{not json',
    JSON.stringify({
      type: 'USER_INPUT',
      created_at: '2026-12-24T01:00:00Z',
      content: '<USER_REQUEST>测试会话标题</USER_REQUEST>',
    }),
    JSON.stringify({
      type: 'CHECKPOINT',
      created_at: '2026-12-24T01:00:05Z',
      model: 'gemini-4-neon',
      input_tokens: 1000,
      cache_read_tokens: 2000,
      output_tokens: 500,
    }),
    JSON.stringify({
      type: 'PLANNER_RESPONSE',
      created_at: '2026-12-24T01:00:10Z',
      model: 'gemini-4-neon',
      status: 'DONE',
      input_tokens: 4000,
      cache_read_tokens: 6000,
      output_tokens: 1000,
    }),
    JSON.stringify({
      type: 'ERROR_MESSAGE',
      created_at: '2026-12-24T01:00:15Z',
      error: '429 rate limit exceeded',
    }),
    JSON.stringify({
      type: 'PLANNER_RESPONSE',
      created_at: '2026-12-24T01:00:20Z',
      model: 'gemini-4-neon',
      status: 'ERROR',
      error: 'unexpected EOF',
      input_tokens: 0,
      cache_read_tokens: 0,
      output_tokens: 0,
    }),
  ].join('\n');

  const parsed = parseTranscriptText(lines, '12345678-1234-1234-1234-1234567890ab', 0);
  assert.equal(parsed.title, '测试会话标题');
  assert.equal(parsed.userPrompts, 1);
  assert.equal(parsed.checkpoints, 1);
  assert.equal(parsed.compactionCalls, 1);
  assert.equal(parsed.compactionTokens, 3500);
  assert.equal(parsed.turns, 2);
  assert.equal(parsed.successTurns, 1);
  assert.equal(parsed.errorTurns, 1);
  assert.equal(parsed.retryErrors, 1);
  assert.equal(parsed.totalInputTokens, 5000);
  assert.equal(parsed.totalCacheReadTokens, 8000);
  assert.equal(parsed.totalOutputTokens, 1500);
  assert.equal(parsed.peakContextTokens, 10000);
  assert.equal(parsed.contextSeries[0].afterCheckpoint, true);
  assert.equal(parsed.errorEvents.length, 2);
  assert.equal(parsed.errorEvents[0].category, 'quota');
  assert.equal(parsed.errorEvents[1].category, 'network');
});

test('isHostElectronExe detects Antigravity and Electron binaries only', () => {
  assert.equal(isHostElectronExe('C:\\Users\\a\\Antigravity\\Antigravity.exe'), true);
  assert.equal(isHostElectronExe('/Applications/Antigravity.app/Contents/MacOS/Antigravity'), true);
  assert.equal(isHostElectronExe('/usr/bin/electron'), true);
  assert.equal(isHostElectronExe('electron.exe'), true);
  assert.equal(isHostElectronExe('node'), false);
  assert.equal(isHostElectronExe('/usr/local/bin/node'), false);
  assert.equal(isHostElectronExe(''), false);
});

test('readInstallMeta returns normalized metadata for Agy-Board', () => {
  const meta = readInstallMeta();
  assert.equal(DEFAULT_REPO, 'Baicaioo1/Agy-Board');
  assert.equal(typeof meta.repo, 'string');
  assert.ok(!/agy-borad|local-usage-monitor/i.test(meta.repo));
  assert.equal(typeof meta.branch, 'string');
  assert.ok(meta.branch.length > 0);
  assert.equal(typeof meta.installedCommit, 'string');
  assert.equal(typeof meta.repoRoot, 'string');
  assert.equal(typeof meta.installedAtMs, 'number');
});

test('estimateCostUsd sanitizes negative/NaN/string tokens and invalid dates', () => {
  assert.equal(estimateCostUsd('gemini-4-carbon', -500, NaN, 'abc', 'not-a-date'), 0);
  // Missing/invalid date must NOT trigger pre-2026-12-01 promo rate (standard 4.0 + 0.2 + 20.0 = 24.2)
  assert.equal(estimateCostUsd('gemini-4-carbon', 1_000_000, 1_000_000, 1_000_000, ''), 24.2);
  assert.equal(estimateCostUsd('gemini-4-carbon', '1000000', 0, Infinity, '1970-01-01'), 2.0);
});

test('parseAnnotationTitle preserves UTF-16 surrogate pairs (emoji) and \\xNN escapes', () => {
  const pbtxt = 'custom_title: "🚀 修复 \\344\\270\\255\\346\\226\\207\\x20\\x41\\"B\\""';
  assert.equal(parseAnnotationTitle(pbtxt), '🚀 修复 中文 A"B"');
});

test('parseTranscriptText handles BOM, CRLF, truncated JSON, 10MB tool line, and epoch-0 timestamps', () => {
  const hugeTool = JSON.stringify({ type: 'TOOL_OUTPUT', created_at: '2026-12-24T01:00:12Z', content: 'x'.repeat(10 * 1024 * 1024) });
  const text = '\uFEFF' + [
    '[]',
    'null',
    '123',
    JSON.stringify({ type: 'USER_INPUT', created_at: '2026-12-24T01:00:00Z', content: '<USER_REQUEST>极端用例</USER_REQUEST>' }),
    JSON.stringify({ type: 'PLANNER_RESPONSE', created_at: '2026-12-24T01:00:10Z', model: 'gemini-4-carbon', status: 'DONE', input_tokens: 1_000_000, cache_read_tokens: 0, output_tokens: 0 }),
    hugeTool,
    JSON.stringify({ type: 'PLANNER_RESPONSE', model: 'gemini-4-carbon', status: 'DONE', input_tokens: 1_000_000, cache_read_tokens: 0, output_tokens: 0 }),
    '{"type":"PLANNER_RESPONSE","input_tok',
  ].join('\r\n');

  const t0 = Date.now();
  const parsed = parseTranscriptText(text, 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 0);
  assert.ok(Date.now() - t0 < 2000, '10MB tool line should parse quickly without full JSON.parse');
  assert.equal(parsed.turns, 2);
  assert.equal(parsed.events[0].durationSec, 2);
  // Second planner has no created_at and fileMtimeMs=0 => must use standard rate (4.0, NOT promo 2.0) and hour -1
  assert.equal(parsed.events[1].hour, -1);
  assert.equal(parsed.events[1].estCostUsd, 4.0);
  assert.equal(parsed.events[0].estCostUsd, 4.0);
});

test('createUsageScanner reads incrementally across appends, handles incomplete tail & DST heatmap continuity', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-board-scan-'));
  try {
    const convId = '11111111-1111-1111-1111-111111111111';
    const logDir = join(dir, 'brain', convId, '.system_generated', 'logs');
    mkdirSync(logDir, { recursive: true });
    const logPath = join(logDir, 'transcript.jsonl');

    const line1 = JSON.stringify({ type: 'USER_INPUT', created_at: '2026-03-08T18:00:00Z', content: '<USER_REQUEST>DST Test</USER_REQUEST>' }) + '\n';
    const line2 = JSON.stringify({ type: 'PLANNER_RESPONSE', created_at: '2026-03-08T18:00:05Z', model: 'gemini-4-neon', input_tokens: 1000, cache_read_tokens: 0, output_tokens: 200 }) + '\n';
    const partial = '{"type":"PLANNER_RESPONSE","created_at":"2026-03-08T18:01:00Z","model":"gemini-4-neon","input_tokens":500';
    writeFileSync(logPath, line1 + line2 + partial, 'utf8');

    // Day after US spring-forward DST (2026-03-08 is 23h in America/Los_Angeles)
    const fixedNow = Date.parse('2026-03-09T20:00:00Z');
    const scanner = createUsageScanner({ appDataDir: dir, extraRoots: [{ dir, surface: 'app' }], now: () => fixedNow });
    const r1 = scanner.scan();
    assert.equal(r1.summary.allTime.turns, 1);
    const heatDates = r1.heatmap.days.map((d) => d.date);
    assert.equal(new Set(heatDates).size, 28, 'heatmap must have 28 unique calendar days across DST');
    assert.ok(heatDates.includes('2026-03-08'), 'spring DST day must not be skipped');

    // Complete the partial line and append; scanner should pick it up incrementally without double-counting
    writeFileSync(logPath, line1 + line2 + partial + ',"output_tokens":100}\n', 'utf8');
    const r2 = scanner.scan();
    assert.equal(r2.summary.allTime.turns, 2);
    assert.equal(r2.summary.allTime.inputTokens, 1500);
    assert.equal(r2.summary.allTime.outputTokens, 300);

    // Truncate/rewrite with smaller content => scanner resets byteOffset cleanly
    writeFileSync(logPath, line1 + line2, 'utf8');
    const r3 = scanner.scan();
    assert.equal(r3.summary.allTime.turns, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('createUsageScanner computes range-scoped conversationRanks accurately across periods', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-board-ranks-'));
  try {
    const fixedNow = Date.parse('2026-06-15T12:00:00Z');
    const idRecent = '22222222-2222-4222-8222-222222222201';
    const idOlder = '22222222-2222-4222-8222-222222222202';

    const writeConv = (id, events) => {
      const logDir = join(dir, 'brain', id, '.system_generated', 'logs');
      mkdirSync(logDir, { recursive: true });
      writeFileSync(join(logDir, 'transcript.jsonl'), events.map((e) => JSON.stringify(e)).join('\n') + '\n', 'utf8');
    };

    // idRecent has 1 turn 1h ago (2500 tok) + 1 turn 10d ago (10000 tok)
    writeConv(idRecent, [
      { type: 'USER_INPUT', created_at: new Date(fixedNow - 10 * 86400_000).toISOString(), content: '<USER_REQUEST>Recent Conv</USER_REQUEST>' },
      { type: 'PLANNER_RESPONSE', created_at: new Date(fixedNow - 10 * 86400_000).toISOString(), model: 'gemini-4-neon', input_tokens: 8000, cache_read_tokens: 1000, output_tokens: 1000 },
      { type: 'PLANNER_RESPONSE', created_at: new Date(fixedNow - 3600_000).toISOString(), model: 'gemini-4-neon', input_tokens: 1500, cache_read_tokens: 500, output_tokens: 500 },
    ]);
    // idOlder has 1 turn 3d ago (5000 tok)
    writeConv(idOlder, [
      { type: 'USER_INPUT', created_at: new Date(fixedNow - 3 * 86400_000).toISOString(), content: '<USER_REQUEST>Older Conv</USER_REQUEST>' },
      { type: 'PLANNER_RESPONSE', created_at: new Date(fixedNow - 3 * 86400_000).toISOString(), model: 'claude-opus-5-5', input_tokens: 3000, cache_read_tokens: 1000, output_tokens: 1000 },
    ]);

    const scanner = createUsageScanner({ appDataDir: dir, extraRoots: [{ dir, surface: 'app' }], now: () => fixedNow });
    const res = scanner.scan();

    // 5h: only idRecent with its 1 recent turn (2500 tok, 100% share)
    assert.equal(res.summary['5h'].conversationRanks.length, 1);
    assert.equal(res.summary['5h'].conversationRanks[0].conversationId, idRecent);
    assert.equal(res.summary['5h'].conversationRanks[0].totalTokens, 2500);
    assert.equal(res.summary['5h'].conversationRanks[0].turns, 1);
    assert.equal(res.summary['5h'].conversationRanks[0].tokenShareAll, 1);

    // last7d: idOlder (5000 tok) ranks above idRecent (2500 tok)
    assert.equal(res.summary.last7d.conversationRanks.length, 2);
    assert.equal(res.summary.last7d.conversationRanks[0].conversationId, idOlder);
    assert.equal(res.summary.last7d.conversationRanks[0].totalTokens, 5000);
    assert.equal(res.summary.last7d.conversationRanks[1].conversationId, idRecent);
    assert.equal(res.summary.last7d.conversationRanks[1].totalTokens, 2500);

    // allTime: idRecent (12500 tok) ranks above idOlder (5000 tok)
    assert.equal(res.summary.allTime.conversationRanks.length, 2);
    assert.equal(res.summary.allTime.conversationRanks[0].conversationId, idRecent);
    assert.equal(res.summary.allTime.conversationRanks[0].totalTokens, 12500);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('parseAgyUsageJson ignores noisy brace prefixes and clamps fractions', () => {
  const noisy = [
    'warning: {config: legacy} loaded',
    JSON.stringify({
      command: {
        data: {
          description: 'ok',
          groups: [{
            name: 'Gemini',
            buckets: [{ id: 'gemini-5h', window: '5h', remaining_fraction: 1.8, reset_time: '2026-12-27T10:00:00Z' }],
          }],
        },
      },
    }),
  ].join('\n');
  const parsed = parseAgyUsageJson(noisy);
  assert.ok(parsed);
  assert.equal(parsed.buckets[0].remainingFraction, 1);
  assert.equal(parsed.buckets[0].usedFraction, 0);
  assert.equal(resolveQuietAgyLogPath('/tmp/x', 'win32'), 'NUL');
});

test('applyFilesWithRollback restores prior files and removes new files on failure', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-board-rb-'));
  try {
    const f1 = join(dir, 'a.txt');
    const f2 = join(dir, 'b.txt');
    const f3 = join(dir, 'c.txt');
    writeFileSync(f1, 'old-a', 'utf8');
    writeFileSync(f2, 'old-b', 'utf8');
    const pending = [
      { rel: 'a.txt', dest: f1, prevBuf: Buffer.from('old-a'), nextBuf: Buffer.from('new-a') },
      { rel: 'new.txt', dest: f3, prevBuf: null, nextBuf: Buffer.from('new-c') },
      { rel: 'b.txt', dest: f2, prevBuf: Buffer.from('old-b'), nextBuf: Buffer.from('new-b') },
    ];
    let calls = 0;
    const res = applyFilesWithRollback(pending, (dest, buf) => {
      calls += 1;
      if (calls === 3) throw new Error('EPERM simulated');
      writeFileSync(dest, buf);
    });
    assert.equal(res.ok, false);
    assert.equal(readFileSync(f1, 'utf8'), 'old-a');
    assert.equal(readFileSync(f2, 'utf8'), 'old-b');
    assert.throws(() => readFileSync(f3), /ENOENT/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('fetchFilesViaLocalRepo refuses non-target branches', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-board-git-'));
  try {
    execFileSync('git', ['init', '-b', 'feature/dev'], { cwd: dir, stdio: 'ignore' });
    const res = await fetchFilesViaLocalRepo(dir, 'main', '0'.repeat(40));
    assert.equal(res, null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
