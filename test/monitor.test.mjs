import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  classifyError,
  estimateCostUsd,
  parseAnnotationTitle,
  parseTranscriptText,
} from '../sidecars/monitor/parser.mjs';
import {
  DEFAULT_REPO,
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
