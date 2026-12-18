/**
 * Read-only local transcript parser for Antigravity local usage monitoring.
 * Reads ONLY:
 *   - `<appDataDir>/brain/<uuid>/.system_generated/logs/transcript.jsonl`
 *   - `<appDataDir>/annotations/<uuid>.pbtxt`
 * Zero external network calls, zero CDP, zero undocumented RPCs, zero credential access.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_TRANSCRIPT_BYTES = 64 * 1024 * 1024;
const MAX_SERIES_POINTS = 64;
const HEATMAP_DAYS = 28;
const HEATMAP_SLOTS = 6;
const SLOT_LABELS = ['00-04', '04-08', '08-12', '12-16', '16-20', '20-24'];
const SPARKLINE_BUCKETS = 24;
const FIVE_HOURS_MS = 5 * 3600 * 1000;
const SEVEN_DAYS_MS = 7 * 86400 * 1000;
const MAX_VALID_LATENCY_SEC = 600; // Exclude idle human gaps (>10m)

// Public API reference rates (USD per 1M tokens) strictly for local estimation.
export const MODEL_PRICING_USD_PER_M = [
  { match: /^gemini-4-hydrogen/i, family: 'gemini-4-hydrogen', input: 0.30, cacheRead: 0.03, output: 2.50 },
  { match: /^gemini-4-neon/i, family: 'gemini-4-neon', input: 1.25, cacheRead: 0.125, output: 10.00 },
  { match: /^gemini-4-carbon/i, family: 'gemini-4-carbon', input: 2.50, cacheRead: 0.25, output: 15.00 },
  { match: /^gemini-.*flash/i, family: 'gemini-flash', input: 0.30, cacheRead: 0.03, output: 2.50 },
  { match: /^gemini-.*pro/i, family: 'gemini-pro', input: 1.25, cacheRead: 0.125, output: 10.00 },
  { match: /^claude-opus/i, family: 'claude-opus', input: 5.00, cacheRead: 0.50, output: 25.00 },
  { match: /^claude-sonnet/i, family: 'claude-sonnet', input: 3.00, cacheRead: 0.30, output: 15.00 },
  { match: /^claude-haiku/i, family: 'claude-haiku', input: 0.80, cacheRead: 0.08, output: 4.00 },
];
const FALLBACK_PRICING = { family: 'other', input: 1.25, cacheRead: 0.125, output: 10.00 };

export function resolveModelPricing(modelName) {
  const clean = typeof modelName === 'string' ? modelName.trim() : '';
  if (!clean) return FALLBACK_PRICING;
  for (const rule of MODEL_PRICING_USD_PER_M) {
    if (rule.match.test(clean)) return rule;
  }
  const stripped = clean.replace(/-(?:xhigh|high|medium|low|minimal)$/i, '');
  return { ...FALLBACK_PRICING, family: stripped || clean };
}

export function estimateCostUsd(modelName, inputTokens, cacheReadTokens, outputTokens) {
  const rate = resolveModelPricing(modelName);
  return (
    (inputTokens * rate.input + cacheReadTokens * rate.cacheRead + outputTokens * rate.output) /
    1_000_000
  );
}

export function resolveAppDataDir(env = process.env, home = homedir()) {
  const fromEnv = typeof env.ANTIGRAVITY_APP_DATA_DIR === 'string'
    ? env.ANTIGRAVITY_APP_DATA_DIR.trim()
    : '';
  if (fromEnv) return fromEnv;
  return join(home, '.gemini', 'antigravity');
}

export function localDateKey(ms) {
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '';
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function localHour(ms) {
  const d = new Date(ms);
  return Number.isNaN(d.getTime()) ? 0 : d.getHours();
}

function localSlotIndex(ms) {
  return Math.min(HEATMAP_SLOTS - 1, Math.floor(localHour(ms) / 4));
}

function startOfLocalDay(ms) {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function startOfLocalWeekMonday(ms) {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  const dow = (d.getDay() + 6) % 7; // Monday = 0
  d.setDate(d.getDate() - dow);
  return d.getTime();
}

export function unescapePbtxtString(raw) {
  if (typeof raw !== 'string' || !raw) return '';
  const bytes = [];
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (ch !== '\\' || i + 1 >= raw.length) {
      for (const b of Buffer.from(ch, 'utf8')) bytes.push(b);
      continue;
    }
    const next = raw[i + 1];
    if (next >= '0' && next <= '7') {
      const oct = raw.slice(i + 1, i + 4).match(/^[0-7]{1,3}/)[0];
      bytes.push(parseInt(oct, 8) & 0xff);
      i += oct.length;
      continue;
    }
    const map = { n: 0x0a, r: 0x0d, t: 0x09, '"': 0x22, "'": 0x27, '\\': 0x5c };
    if (next in map) {
      bytes.push(map[next]);
      i += 1;
    } else {
      for (const b of Buffer.from(next, 'utf8')) bytes.push(b);
      i += 1;
    }
  }
  return Buffer.from(bytes).toString('utf8').replace(/\s+/g, ' ').trim();
}

export function parseAnnotationTitle(pbtxt) {
  if (typeof pbtxt !== 'string' || !pbtxt) return '';
  const customMatch = /\bcustom_title\s*:\s*"((?:\\.|[^"\\])*)"/.exec(pbtxt);
  if (customMatch) {
    const t = unescapePbtxtString(customMatch[1]);
    if (t) return t;
  }
  const titleMatch = /\btitle\s*:\s*"((?:\\.|[^"\\])*)"/.exec(pbtxt);
  if (titleMatch) {
    const t = unescapePbtxtString(titleMatch[1]);
    if (t) return t;
  }
  return '';
}

export function extractPreviewTitle(content, fallbackId) {
  if (typeof content !== 'string' || !content.trim()) {
    return `会话 ${String(fallbackId || '').slice(0, 8)}`;
  }
  const reqMatch = /<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/i.exec(content);
  const raw = reqMatch ? reqMatch[1] : content;
  const cleaned = raw
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return `会话 ${String(fallbackId || '').slice(0, 8)}`;
  return cleaned.length > 52 ? `${cleaned.slice(0, 51)}…` : cleaned;
}

export function classifyError(rawText, status = '') {
  const s = String(rawText || '');
  if (status === 'CANCELED') {
    return { category: 'canceled', label: '手动取消', summary: '请求被取消' };
  }
  if (/idle timeout|deadline exceeded|timed?\s*out/i.test(s)) {
    const m = /\(([^)]+)\)/.exec(s);
    return {
      category: 'timeout',
      label: '流式超时',
      summary: m ? `流式响应空闲超时 (${m[1]})` : '流式响应超时 (deadline exceeded)',
    };
  }
  if (/RESOURCE_EXHAUSTED|\b429\b|rate.?limit|quota|capacity/i.test(s)) {
    return { category: 'quota', label: '限流 / 429', summary: '触发模型速率或容量限流' };
  }
  if (/\bEOF\b|connection reset|broken pipe|TLS|network|dial tcp|socket|ECONN|ENOTFOUND|stream reading error/i.test(s)) {
    return { category: 'network', label: '网络断连', summary: 'SSE / 网络连接异常断开 (EOF)' };
  }
  if (/\b5\d\d\b|internal|unavailable|overloaded/i.test(s)) {
    return { category: 'server', label: '服务端 5xx', summary: '上游服务暂时不可用' };
  }
  const clean = s
    .replace(/https?:\/\/\S+/g, '[endpoint]')
    .replace(/\s+/g, ' ')
    .trim();
  return {
    category: 'other',
    label: '其他异常',
    summary: clean ? (clean.length > 88 ? `${clean.slice(0, 87)}…` : clean) : '未知请求错误',
  };
}

function toSafeInt(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
}

function percentile(sortedNums, p) {
  if (!sortedNums.length) return 0;
  const idx = Math.min(sortedNums.length - 1, Math.max(0, Math.ceil((p / 100) * sortedNums.length) - 1));
  return sortedNums[idx];
}

export function parseTranscriptText(text, conversationId, fileMtimeMs = 0) {
  const lines = String(text || '').split('\n');
  const rawEntries = [];
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    try {
      const parsed = JSON.parse(line);
      if (parsed && typeof parsed === 'object') rawEntries.push(parsed);
    } catch {
      continue;
    }
  }

  let title = '';
  let userPrompts = 0;
  let turns = 0;
  let successTurns = 0;
  let errorTurns = 0;
  let canceledTurns = 0;
  let retryErrors = 0;
  let checkpoints = 0;
  let totalInputTokens = 0;
  let totalCacheReadTokens = 0;
  let totalOutputTokens = 0;
  let totalEstCostUsd = 0;
  let currentContextTokens = 0;
  let peakContextTokens = 0;
  let latestModel = '';
  let firstActivityMs = 0;
  let lastActivityMs = 0;
  let pendingCheckpointFlag = false;

  const events = [];
  const errorEvents = [];
  const contextSeries = [];

  for (let i = 0; i < rawEntries.length; i += 1) {
    const entry = rawEntries[i];
    const ts = entry.created_at ? Date.parse(entry.created_at) : NaN;
    const validTs = Number.isFinite(ts) ? ts : 0;
    if (validTs > 0) {
      if (firstActivityMs === 0 || validTs < firstActivityMs) firstActivityMs = validTs;
      if (validTs > lastActivityMs) lastActivityMs = validTs;
    }

    const type = entry.type;
    if (type === 'USER_INPUT') {
      userPrompts += 1;
      if (!title && typeof entry.content === 'string') {
        title = extractPreviewTitle(entry.content, conversationId);
      }
      continue;
    }

    if (type === 'CHECKPOINT') {
      checkpoints += 1;
      pendingCheckpointFlag = true;
      continue;
    }

    if (type === 'ERROR_MESSAGE') {
      retryErrors += 1;
      const errTs = validTs || fileMtimeMs;
      const info = classifyError(entry.error || entry.content || '');
      errorEvents.push({
        ts: errTs,
        date: localDateKey(errTs),
        hour: localHour(errTs),
        kind: 'retry',
        category: info.category,
        label: info.label,
        summary: info.summary,
        model: latestModel || '未知模型',
        family: latestModel ? resolveModelPricing(latestModel).family : 'other',
      });
      continue;
    }

    if (type === 'PLANNER_RESPONSE') {
      const inputTokens = toSafeInt(entry.input_tokens);
      const cacheReadTokens = toSafeInt(entry.cache_read_tokens);
      const outputTokens = toSafeInt(entry.output_tokens);
      const promptTokens = inputTokens + cacheReadTokens;
      const totalTokens = promptTokens + outputTokens;
      const model = typeof entry.model === 'string' && entry.model.trim()
        ? entry.model.trim()
        : 'unknown';
      const pricing = resolveModelPricing(model);
      const family = pricing.family;
      const estCostUsd = estimateCostUsd(model, inputTokens, cacheReadTokens, outputTokens);
      const status = typeof entry.status === 'string' ? entry.status.toUpperCase() : 'DONE';
      const evTs = validTs || fileMtimeMs;

      // Estimate request response duration from delta to the next non-user step
      let durationSec = null;
      if (validTs > 0 && i + 1 < rawEntries.length) {
        const nextEntry = rawEntries[i + 1];
        if (nextEntry && nextEntry.type !== 'USER_INPUT' && nextEntry.created_at) {
          const nextTs = Date.parse(nextEntry.created_at);
          if (Number.isFinite(nextTs) && nextTs >= validTs) {
            const deltaSec = (nextTs - validTs) / 1000;
            if (deltaSec <= MAX_VALID_LATENCY_SEC) {
              durationSec = deltaSec;
            }
          }
        }
      }

      turns += 1;
      if (status === 'ERROR') {
        errorTurns += 1;
        const info = classifyError(entry.error || '', status);
        errorEvents.push({
          ts: evTs,
          date: localDateKey(evTs),
          hour: localHour(evTs),
          kind: 'response_error',
          category: info.category,
          label: info.label,
          summary: info.summary,
          model,
          family,
        });
      } else if (status === 'CANCELED') {
        canceledTurns += 1;
      } else {
        successTurns += 1;
      }

      totalInputTokens += inputTokens;
      totalCacheReadTokens += cacheReadTokens;
      totalOutputTokens += outputTokens;
      totalEstCostUsd += estCostUsd;

      if (promptTokens > 0) {
        currentContextTokens = promptTokens;
        if (promptTokens > peakContextTokens) peakContextTokens = promptTokens;
      }
      if (model !== 'unknown') latestModel = model;

      events.push({
        ts: evTs,
        date: localDateKey(evTs),
        hour: localHour(evTs),
        slot: localSlotIndex(evTs),
        model,
        family,
        status,
        durationSec,
        inputTokens,
        cacheReadTokens,
        outputTokens,
        totalTokens,
        estCostUsd,
      });

      contextSeries.push({
        turn: turns,
        contextTokens: promptTokens,
        inputTokens,
        cacheReadTokens,
        outputTokens,
        estCostUsd,
        durationSec,
        model,
        status,
        ts: evTs,
        afterCheckpoint: pendingCheckpointFlag,
      });
      pendingCheckpointFlag = false;
    }
  }

  const totalPromptTokens = totalInputTokens + totalCacheReadTokens;
  const cacheHitRate = totalPromptTokens > 0 ? totalCacheReadTokens / totalPromptTokens : 0;

  return {
    conversationId,
    title: title || `会话 ${String(conversationId).slice(0, 8)}`,
    promptPreview: title || '',
    userPrompts,
    turns,
    successTurns,
    errorTurns,
    canceledTurns,
    retryErrors,
    checkpoints,
    latestModel: latestModel || '未知模型',
    latestFamily: latestModel ? resolveModelPricing(latestModel).family : 'other',
    currentContextTokens,
    peakContextTokens,
    totalInputTokens,
    totalCacheReadTokens,
    totalPromptTokens,
    totalOutputTokens,
    totalTokens: totalPromptTokens + totalOutputTokens,
    estCostUsd: totalEstCostUsd,
    cacheHitRate,
    firstActivityMs: firstActivityMs || fileMtimeMs,
    lastActivityMs: lastActivityMs || fileMtimeMs,
    contextSeries: contextSeries.slice(-MAX_SERIES_POINTS),
    events,
    errorEvents,
  };
}

function aggregateModelList(map, totalTokens, estCostUsd) {
  return Array.from(map.values())
    .map((m) => {
      const pTok = m.inputTokens + m.cacheReadTokens;
      const durs = m.durations.sort((a, b) => a - b);
      const avgSec = durs.length ? durs.reduce((s, v) => s + v, 0) / durs.length : 0;
      return {
        name: m.name,
        family: m.family,
        turns: m.turns,
        successTurns: m.successTurns,
        errorTurns: m.errorTurns,
        inputTokens: m.inputTokens,
        cacheReadTokens: m.cacheReadTokens,
        promptTokens: pTok,
        outputTokens: m.outputTokens,
        totalTokens: m.totalTokens,
        estCostUsd: m.estCostUsd,
        cacheHitRate: pTok > 0 ? m.cacheReadTokens / pTok : 0,
        tokenShare: totalTokens > 0 ? m.totalTokens / totalTokens : 0,
        costShare: estCostUsd > 0 ? m.estCostUsd / estCostUsd : 0,
        successRate: m.turns > 0 ? (m.turns - m.errorTurns) / m.turns : 1,
        avgDurationSec: avgSec,
        p50DurationSec: percentile(durs, 50),
        p95DurationSec: percentile(durs, 95),
        maxDurationSec: durs.length ? durs[durs.length - 1] : 0,
        latencySamples: durs.length,
      };
    })
    .sort((a, b) => b.totalTokens - a.totalTokens);
}

function addEventToModelMap(map, key, family, ev) {
  let row = map.get(key);
  if (!row) {
    row = {
      name: key,
      family,
      turns: 0,
      successTurns: 0,
      errorTurns: 0,
      inputTokens: 0,
      cacheReadTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      estCostUsd: 0,
      durations: [],
    };
    map.set(key, row);
  }
  row.turns += 1;
  if (ev.status === 'ERROR') row.errorTurns += 1;
  else if (ev.status !== 'CANCELED') row.successTurns += 1;
  row.inputTokens += ev.inputTokens;
  row.cacheReadTokens += ev.cacheReadTokens;
  row.outputTokens += ev.outputTokens;
  row.totalTokens += ev.totalTokens;
  row.estCostUsd += ev.estCostUsd;
  if (ev.durationSec !== null && ev.durationSec >= 0) row.durations.push(ev.durationSec);
}

function buildRangeStats(parsedList, startMs, endMs) {
  let turns = 0;
  let successTurns = 0;
  let errorTurns = 0;
  let canceledTurns = 0;
  let retryErrors = 0;
  let inputTokens = 0;
  let cacheReadTokens = 0;
  let outputTokens = 0;
  let estCostUsd = 0;
  let conversations = 0;

  const spanMs = Math.max(1, endMs - startMs);
  const sparkRequests = new Array(SPARKLINE_BUCKETS).fill(0);
  const sparkTokens = new Array(SPARKLINE_BUCKETS).fill(0);
  const sparkCost = new Array(SPARKLINE_BUCKETS).fill(0);
  const familyMap = new Map();
  const exactModelMap = new Map();

  for (const conv of parsedList) {
    let convTouched = false;
    for (const ev of conv.events) {
      if (ev.ts < startMs || ev.ts > endMs) continue;
      convTouched = true;
      turns += 1;
      if (ev.status === 'ERROR') errorTurns += 1;
      else if (ev.status === 'CANCELED') canceledTurns += 1;
      else successTurns += 1;

      inputTokens += ev.inputTokens;
      cacheReadTokens += ev.cacheReadTokens;
      outputTokens += ev.outputTokens;
      estCostUsd += ev.estCostUsd;

      const idx = Math.min(
        SPARKLINE_BUCKETS - 1,
        Math.max(0, Math.floor(((ev.ts - startMs) / spanMs) * SPARKLINE_BUCKETS))
      );
      sparkRequests[idx] += 1;
      sparkTokens[idx] += ev.totalTokens;
      sparkCost[idx] += ev.estCostUsd;

      addEventToModelMap(familyMap, ev.family, ev.family, ev);
      addEventToModelMap(exactModelMap, ev.model, ev.family, ev);
    }

    for (const errEv of conv.errorEvents) {
      if (errEv.kind === 'retry' && errEv.ts >= startMs && errEv.ts <= endMs) {
        retryErrors += 1;
      }
    }

    if (convTouched) conversations += 1;
  }

  const promptTokens = inputTokens + cacheReadTokens;
  const totalTokens = promptTokens + outputTokens;
  const cacheHitRate = promptTokens > 0 ? cacheReadTokens / promptTokens : 0;
  const avgCostUsd = turns > 0 ? estCostUsd / turns : 0;

  return {
    turns,
    successTurns,
    errorTurns,
    canceledTurns,
    retryErrors,
    conversations,
    inputTokens,
    cacheReadTokens,
    promptTokens,
    outputTokens,
    totalTokens,
    cacheHitRate,
    estCostUsd,
    avgCostUsd,
    sparkline: {
      requests: sparkRequests,
      tokens: sparkTokens,
      cost: sparkCost,
    },
    models: aggregateModelList(familyMap, totalTokens, estCostUsd),
    exactModels: aggregateModelList(exactModelMap, totalTokens, estCostUsd),
  };
}

function computeHistoricalWindowPeak(allEventsSorted, windowMs) {
  let left = 0;
  let curTokens = 0;
  let curCost = 0;
  let peakTokens = 0;
  let peakCost = 0;
  for (let right = 0; right < allEventsSorted.length; right += 1) {
    curTokens += allEventsSorted[right].totalTokens;
    curCost += allEventsSorted[right].estCostUsd;
    while (allEventsSorted[right].ts - allEventsSorted[left].ts > windowMs) {
      curTokens -= allEventsSorted[left].totalTokens;
      curCost -= allEventsSorted[left].estCostUsd;
      left += 1;
    }
    if (curTokens > peakTokens) peakTokens = curTokens;
    if (curCost > peakCost) peakCost = curCost;
  }
  return { peakTokens, peakCost };
}

function buildQuotaWindows(parsedList, currentNow) {
  const allEvents = [];
  for (const conv of parsedList) {
    for (const ev of conv.events) {
      if (ev.ts > 0) allEvents.push(ev);
    }
  }
  allEvents.sort((a, b) => a.ts - b.ts);

  const peak5h = computeHistoricalWindowPeak(allEvents, FIVE_HOURS_MS);
  const peak7d = computeHistoricalWindowPeak(allEvents, SEVEN_DAYS_MS);

  const win5hStart = currentNow - FIVE_HOURS_MS;
  const win7dStart = currentNow - SEVEN_DAYS_MS;
  const calWeekStart = startOfLocalWeekMonday(currentNow);

  const stats5h = buildRangeStats(parsedList, win5hStart, currentNow);
  const stats7d = buildRangeStats(parsedList, win7dStart, currentNow);
  const statsCalWeek = buildRangeStats(parsedList, calWeekStart, currentNow);

  // 5h window: 20 x 15-minute slices + oldest active event expiry countdown
  const SLICE_COUNT = 20;
  const SLICE_MS = FIVE_HOURS_MS / SLICE_COUNT;
  const slices5h = [];
  for (let i = 0; i < SLICE_COUNT; i += 1) {
    const sliceStart = win5hStart + i * SLICE_MS;
    const d = new Date(sliceStart);
    const lbl = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    slices5h.push({ startMs: sliceStart, label: lbl, tokens: 0, turns: 0, estCostUsd: 0 });
  }
  let oldest5hTs = 0;
  for (const ev of allEvents) {
    if (ev.ts < win5hStart || ev.ts > currentNow) continue;
    if (!oldest5hTs) oldest5hTs = ev.ts;
    const idx = Math.min(SLICE_COUNT - 1, Math.max(0, Math.floor((ev.ts - win5hStart) / SLICE_MS)));
    slices5h[idx].tokens += ev.totalTokens;
    slices5h[idx].turns += 1;
    slices5h[idx].estCostUsd += ev.estCostUsd;
  }

  let oldest7dTs = 0;
  for (const ev of allEvents) {
    if (ev.ts >= win7dStart && ev.ts <= currentNow) {
      oldest7dTs = ev.ts;
      break;
    }
  }

  // Last 7 days daily breakdown for the weekly quota card
  const todayStart = startOfLocalDay(currentNow);
  const daily7d = [];
  const d7Map = new Map();
  for (let i = 6; i >= 0; i -= 1) {
    const key = localDateKey(todayStart - i * 86400 * 1000);
    const item = { date: key, short: key.slice(5).replace('-', '/'), tokens: 0, turns: 0, estCostUsd: 0 };
    d7Map.set(key, item);
    daily7d.push(item);
  }
  for (const ev of allEvents) {
    const row = d7Map.get(ev.date);
    if (row) {
      row.tokens += ev.totalTokens;
      row.turns += 1;
      row.estCostUsd += ev.estCostUsd;
    }
  }

  // Natural pace projection for 5h (from active elapsed span inside 5h) and 7d (from elapsed days in calendar week)
  const elapsed5hHours = oldest5hTs ? Math.max(0.25, (currentNow - oldest5hTs) / 3600000) : 0;
  const pace5hTokens = elapsed5hHours > 0 ? (stats5h.totalTokens / elapsed5hHours) * 5 : 0;
  const pace5hCost = elapsed5hHours > 0 ? (stats5h.estCostUsd / elapsed5hHours) * 5 : 0;

  const elapsedWeekDays = Math.max(0.5, (currentNow - calWeekStart) / 86400000);
  const paceWeekTokens = (statsCalWeek.totalTokens / elapsedWeekDays) * 7;
  const paceWeekCost = (statsCalWeek.estCostUsd / elapsedWeekDays) * 7;

  return {
    window5h: {
      ...stats5h,
      oldestEventMs: oldest5hTs,
      nextRollOffMs: oldest5hTs ? oldest5hTs + FIVE_HOURS_MS : 0,
      historicalPeakTokens: peak5h.peakTokens,
      historicalPeakCostUsd: peak5h.peakCost,
      projectedTokens: Math.max(stats5h.totalTokens, Math.round(pace5hTokens)),
      projectedCostUsd: Math.max(stats5h.estCostUsd, pace5hCost),
      slices: slices5h,
    },
    window7d: {
      ...stats7d,
      oldestEventMs: oldest7dTs,
      nextRollOffMs: oldest7dTs ? oldest7dTs + SEVEN_DAYS_MS : 0,
      historicalPeakTokens: peak7d.peakTokens,
      historicalPeakCostUsd: peak7d.peakCost,
      daily: daily7d,
    },
    calendarWeek: {
      ...statsCalWeek,
      weekStartMs: calWeekStart,
      projectedTokens: Math.max(statsCalWeek.totalTokens, Math.round(paceWeekTokens)),
      projectedCostUsd: Math.max(statsCalWeek.estCostUsd, paceWeekCost),
    },
  };
}

function buildTimingAndErrors(parsedList, currentNow, daily14Dates) {
  const hourly = Array.from({ length: 24 }, (_, hour) => ({
    hour,
    label: `${String(hour).padStart(2, '0')}:00`,
    requests: 0,
    errors: 0,
    retries: 0,
    tokens: 0,
    durations: [],
  }));

  const dailyErrors = daily14Dates.map((d) => ({
    date: d.date,
    short: d.short,
    responseErrors: 0,
    retries: 0,
    total: 0,
  }));
  const dailyErrIdx = new Map(dailyErrors.map((d, i) => [d.date, i]));

  const allDurations = [];
  const exactModelMap = new Map();
  const categoryMap = new Map();
  const recentErrors = [];
  let totalRequests = 0;
  let totalResponseErrors = 0;
  let totalRetries = 0;
  let totalCanceled = 0;

  for (const conv of parsedList) {
    for (const ev of conv.events) {
      totalRequests += 1;
      if (ev.status === 'ERROR') totalResponseErrors += 1;
      if (ev.status === 'CANCELED') totalCanceled += 1;

      const h = hourly[ev.hour];
      if (h) {
        h.requests += 1;
        h.tokens += ev.totalTokens;
        if (ev.status === 'ERROR') h.errors += 1;
        if (ev.durationSec !== null && ev.durationSec >= 0) {
          h.durations.push(ev.durationSec);
          allDurations.push(ev.durationSec);
        }
      }

      addEventToModelMap(exactModelMap, ev.model, ev.family, ev);
    }

    for (const errEv of conv.errorEvents) {
      if (errEv.kind === 'retry') totalRetries += 1;
      const h = hourly[errEv.hour];
      if (h && errEv.kind === 'retry') h.retries += 1;

      const dIdx = dailyErrIdx.get(errEv.date);
      if (dIdx !== undefined) {
        const de = dailyErrors[dIdx];
        if (errEv.kind === 'retry') de.retries += 1;
        else de.responseErrors += 1;
        de.total += 1;
      }

      let cat = categoryMap.get(errEv.category);
      if (!cat) {
        cat = { category: errEv.category, label: errEv.label, count: 0 };
        categoryMap.set(errEv.category, cat);
      }
      cat.count += 1;

      recentErrors.push({
        ts: errEv.ts,
        date: errEv.date,
        kind: errEv.kind,
        category: errEv.category,
        label: errEv.label,
        summary: errEv.summary,
        model: errEv.model,
        family: errEv.family,
        conversationId: conv.conversationId,
        conversationTitle: conv.title,
      });
    }
  }

  allDurations.sort((a, b) => a - b);
  const avgSec = allDurations.length
    ? allDurations.reduce((s, v) => s + v, 0) / allDurations.length
    : 0;

  const hourlyOut = hourly.map((h) => {
    const durs = h.durations.sort((a, b) => a - b);
    return {
      hour: h.hour,
      label: h.label,
      requests: h.requests,
      errors: h.errors,
      retries: h.retries,
      totalErrors: h.errors + h.retries,
      tokens: h.tokens,
      avgDurationSec: durs.length ? durs.reduce((s, v) => s + v, 0) / durs.length : 0,
    };
  });

  const peakReqHour = [...hourlyOut].sort((a, b) => b.requests - a.requests)[0] || null;
  const peakErrHour = [...hourlyOut].sort((a, b) => b.totalErrors - a.totalErrors)[0] || null;

  recentErrors.sort((a, b) => b.ts - a.ts);
  const totalErrorEvents = recentErrors.length;
  const categories = Array.from(categoryMap.values())
    .map((c) => ({ ...c, share: totalErrorEvents > 0 ? c.count / totalErrorEvents : 0 }))
    .sort((a, b) => b.count - a.count);

  const modelLatencies = aggregateModelList(exactModelMap, 1, 1)
    .filter((m) => m.turns > 0)
    .sort((a, b) => b.turns - a.turns);

  return {
    totalRequests,
    totalResponseErrors,
    totalRetries,
    totalCanceled,
    totalErrorEvents,
    successRate: totalRequests > 0 ? (totalRequests - totalResponseErrors) / totalRequests : 1,
    latency: {
      samples: allDurations.length,
      avgSec,
      p50Sec: percentile(allDurations, 50),
      p95Sec: percentile(allDurations, 95),
      maxSec: allDurations.length ? allDurations[allDurations.length - 1] : 0,
    },
    peakRequestHour: peakReqHour && peakReqHour.requests > 0 ? peakReqHour : null,
    peakErrorHour: peakErrHour && peakErrHour.totalErrors > 0 ? peakErrHour : null,
    hourly: hourlyOut,
    dailyErrors,
    categories,
    modelLatencies,
    recentErrors: recentErrors.slice(0, 60),
    generatedAt: currentNow,
  };
}

function buildHeatmapAndTimeline(parsedList, currentNow) {
  const todayStart = startOfLocalDay(currentNow);
  const days = [];
  const dayIndex = new Map();
  for (let i = HEATMAP_DAYS - 1; i >= 0; i -= 1) {
    const ms = todayStart - i * 86400 * 1000;
    const key = localDateKey(ms);
    dayIndex.set(key, days.length);
    days.push({ date: key, short: key.slice(5).replace('-', '/') });
  }

  const cells = [];
  for (let r = 0; r < HEATMAP_SLOTS; r += 1) {
    const row = [];
    for (let c = 0; c < HEATMAP_DAYS; c += 1) {
      row.push({
        date: days[c].date,
        shortDate: days[c].short,
        slot: r,
        slotLabel: SLOT_LABELS[r],
        tokens: 0,
        requests: 0,
        estCostUsd: 0,
      });
    }
    cells.push(row);
  }

  const daily14 = days.slice(-14).map((d) => ({
    date: d.date,
    short: d.short,
    turns: 0,
    inputTokens: 0,
    cacheReadTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    estCostUsd: 0,
  }));
  const daily14Index = new Map(daily14.map((d, i) => [d.date, i]));

  const familyTimelineMap = new Map();
  let timelineTotalTurns = 0;
  let timelineErrorTurns = 0;

  for (const conv of parsedList) {
    for (const ev of conv.events) {
      const dIdx = dayIndex.get(ev.date);
      if (dIdx !== undefined) {
        const cell = cells[ev.slot][dIdx];
        cell.tokens += ev.totalTokens;
        cell.requests += 1;
        cell.estCostUsd += ev.estCostUsd;

        let row = familyTimelineMap.get(ev.family);
        if (!row) {
          row = {
            family: ev.family,
            totalTurns: 0,
            errorTurns: 0,
            totalTokens: 0,
            buckets: days.map((d) => ({
              date: d.date,
              shortDate: d.short,
              turns: 0,
              errors: 0,
              tokens: 0,
            })),
          };
          familyTimelineMap.set(ev.family, row);
        }
        row.totalTurns += 1;
        row.totalTokens += ev.totalTokens;
        const b = row.buckets[dIdx];
        b.turns += 1;
        b.tokens += ev.totalTokens;
        timelineTotalTurns += 1;
        if (ev.status === 'ERROR') {
          row.errorTurns += 1;
          b.errors += 1;
          timelineErrorTurns += 1;
        }
      }

      const d14 = daily14Index.get(ev.date);
      if (d14 !== undefined) {
        const bar = daily14[d14];
        bar.turns += 1;
        bar.inputTokens += ev.inputTokens;
        bar.cacheReadTokens += ev.cacheReadTokens;
        bar.outputTokens += ev.outputTokens;
        bar.totalTokens += ev.totalTokens;
        bar.estCostUsd += ev.estCostUsd;
      }
    }
  }

  let maxTokens = 0;
  let maxRequests = 0;
  let maxCost = 0;
  for (const row of cells) {
    for (const cell of row) {
      if (cell.tokens > maxTokens) maxTokens = cell.tokens;
      if (cell.requests > maxRequests) maxRequests = cell.requests;
      if (cell.estCostUsd > maxCost) maxCost = cell.estCostUsd;
    }
  }

  const modelTimelineRows = Array.from(familyTimelineMap.values())
    .sort((a, b) => b.totalTokens - a.totalTokens)
    .slice(0, 6)
    .map((r) => ({
      family: r.family,
      totalTurns: r.totalTurns,
      errorTurns: r.errorTurns,
      successRate: r.totalTurns > 0 ? (r.totalTurns - r.errorTurns) / r.totalTurns : 1,
      buckets: r.buckets,
    }));

  return {
    heatmap: {
      days,
      slotLabels: SLOT_LABELS,
      cells,
      maxTokens,
      maxRequests,
      maxCost,
    },
    modelTimeline: {
      days,
      overallSuccessRate: timelineTotalTurns > 0
        ? (timelineTotalTurns - timelineErrorTurns) / timelineTotalTurns
        : 1,
      rows: modelTimelineRows,
    },
    daily14,
  };
}

export function createUsageScanner({ appDataDir = resolveAppDataDir(), now = () => Date.now() } = {}) {
  const fileCache = new Map();
  const titleCache = new Map();

  function readOfficialTitle(annotationsDir, convId) {
    const annPath = join(annotationsDir, `${convId}.pbtxt`);
    let st;
    try {
      st = statSync(annPath);
    } catch {
      titleCache.delete(convId);
      return '';
    }
    if (!st.isFile() || st.size === 0 || st.size > 65536) return '';
    const cached = titleCache.get(convId);
    if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
      return cached.title;
    }
    try {
      const raw = readFileSync(annPath, 'utf8');
      const parsedTitle = parseAnnotationTitle(raw);
      titleCache.set(convId, { mtimeMs: st.mtimeMs, size: st.size, title: parsedTitle });
      return parsedTitle;
    } catch {
      return '';
    }
  }

  function scan(requestedConversationId = '') {
    const brainDir = join(appDataDir, 'brain');
    const annotationsDir = join(appDataDir, 'annotations');
    const currentNow = now();
    const todayStart = startOfLocalDay(currentNow);
    const todayKey = localDateKey(currentNow);

    const parsedList = [];
    const seenIds = new Set();

    if (existsSync(brainDir)) {
      let entries = [];
      try {
        entries = readdirSync(brainDir, { withFileTypes: true });
      } catch {
        entries = [];
      }

      for (const dirent of entries) {
        if (!dirent.isDirectory() || !UUID_RE.test(dirent.name)) continue;
        const convId = dirent.name;
        const transcriptPath = join(brainDir, convId, '.system_generated', 'logs', 'transcript.jsonl');
        let st;
        try {
          st = statSync(transcriptPath);
        } catch {
          continue;
        }
        if (!st.isFile() || st.size === 0 || st.size > MAX_TRANSCRIPT_BYTES) continue;

        seenIds.add(convId);
        const cached = fileCache.get(convId);
        let parsed;
        if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
          parsed = cached.parsed;
        } else {
          try {
            const raw = readFileSync(transcriptPath, 'utf8');
            parsed = parseTranscriptText(raw, convId, Math.round(st.mtimeMs));
            fileCache.set(convId, { mtimeMs: st.mtimeMs, size: st.size, parsed });
          } catch {
            continue;
          }
        }
        const officialTitle = readOfficialTitle(annotationsDir, convId);
        const isSubagent = parsed.userPrompts === 0 && !officialTitle;
        const displayTitle = officialTitle
          || parsed.promptPreview
          || (isSubagent ? `子代理 ${convId.slice(0, 8)}` : `会话 ${convId.slice(0, 8)}`);
        parsedList.push({
          ...parsed,
          title: displayTitle,
          hasOfficialTitle: Boolean(officialTitle),
          isSubagent,
        });
      }
    }

    for (const key of fileCache.keys()) {
      if (!seenIds.has(key)) {
        fileCache.delete(key);
        titleCache.delete(key);
      }
    }

    parsedList.sort((a, b) => b.lastActivityMs - a.lastActivityMs);

    let earliestMs = currentNow - SEVEN_DAYS_MS;
    for (const conv of parsedList) {
      if (conv.firstActivityMs > 0 && conv.firstActivityMs < earliestMs) {
        earliestMs = conv.firstActivityMs;
      }
    }

    const summary = {
      '5h': buildRangeStats(parsedList, currentNow - FIVE_HOURS_MS, currentNow),
      today: buildRangeStats(parsedList, todayStart, currentNow),
      last7d: buildRangeStats(parsedList, todayStart - 6 * 86400 * 1000, currentNow),
      last30d: buildRangeStats(parsedList, todayStart - 29 * 86400 * 1000, currentNow),
      allTime: buildRangeStats(parsedList, earliestMs, currentNow),
    };

    const { heatmap, modelTimeline, daily14 } = buildHeatmapAndTimeline(parsedList, currentNow);
    const quotaWindows = buildQuotaWindows(parsedList, currentNow);
    const timingAndErrors = buildTimingAndErrors(parsedList, currentNow, daily14);

    const allTotalTokens = Math.max(1, summary.allTime.totalTokens);
    const allTotalCost = Math.max(1e-9, summary.allTime.estCostUsd);

    const normalizedReqId = typeof requestedConversationId === 'string' && UUID_RE.test(requestedConversationId.trim())
      ? requestedConversationId.trim()
      : '';
    const firstPrimary = parsedList.find((c) => !c.isSubagent) || parsedList[0] || null;
    const activeConv = (normalizedReqId && parsedList.find((c) => c.conversationId === normalizedReqId))
      || firstPrimary;

    const conversations = parsedList.map((c) => ({
      conversationId: c.conversationId,
      title: c.title,
      promptPreview: c.promptPreview || '',
      hasOfficialTitle: Boolean(c.hasOfficialTitle),
      isSubagent: Boolean(c.isSubagent),
      userPrompts: c.userPrompts,
      turns: c.turns,
      successTurns: c.successTurns,
      errorTurns: c.errorTurns,
      checkpoints: c.checkpoints,
      latestModel: c.latestModel,
      latestFamily: c.latestFamily,
      currentContextTokens: c.currentContextTokens,
      peakContextTokens: c.peakContextTokens,
      totalInputTokens: c.totalInputTokens,
      totalCacheReadTokens: c.totalCacheReadTokens,
      totalPromptTokens: c.totalPromptTokens,
      totalOutputTokens: c.totalOutputTokens,
      totalTokens: c.totalTokens,
      estCostUsd: c.estCostUsd,
      tokenShareAll: c.totalTokens / allTotalTokens,
      costShareAll: c.estCostUsd / allTotalCost,
      cacheHitRate: c.cacheHitRate,
      lastActivityMs: c.lastActivityMs,
    }));

    return {
      generatedAt: currentNow,
      todayKey,
      currentConversationId: activeConv ? activeConv.conversationId : '',
      current: activeConv ? {
        conversationId: activeConv.conversationId,
        title: activeConv.title,
        promptPreview: activeConv.promptPreview || '',
        hasOfficialTitle: Boolean(activeConv.hasOfficialTitle),
        isSubagent: Boolean(activeConv.isSubagent),
        userPrompts: activeConv.userPrompts,
        turns: activeConv.turns,
        successTurns: activeConv.successTurns,
        errorTurns: activeConv.errorTurns,
        retryErrors: activeConv.retryErrors,
        checkpoints: activeConv.checkpoints,
        latestModel: activeConv.latestModel,
        latestFamily: activeConv.latestFamily,
        currentContextTokens: activeConv.currentContextTokens,
        peakContextTokens: activeConv.peakContextTokens,
        totalInputTokens: activeConv.totalInputTokens,
        totalCacheReadTokens: activeConv.totalCacheReadTokens,
        totalPromptTokens: activeConv.totalPromptTokens,
        totalOutputTokens: activeConv.totalOutputTokens,
        totalTokens: activeConv.totalTokens,
        estCostUsd: activeConv.estCostUsd,
        tokenShareAll: activeConv.totalTokens / allTotalTokens,
        costShareAll: activeConv.estCostUsd / allTotalCost,
        cacheHitRate: activeConv.cacheHitRate,
        lastActivityMs: activeConv.lastActivityMs,
        contextSeries: activeConv.contextSeries,
      } : null,
      summary,
      heatmap,
      modelTimeline,
      daily14,
      quotaWindows,
      timingAndErrors,
      conversations,
      totalTrackedConversations: parsedList.length,
    };
  }

  return { scan };
}
