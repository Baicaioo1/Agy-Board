/**
 * Read-only local transcript parser for Antigravity local usage monitoring.
 * Reads ONLY official local logs:
 *   - `<appDataDir>/brain/<uuid>/.system_generated/logs/transcript.jsonl`
 *   - `<appDataDir>/annotations/<uuid>.pbtxt`
 *   - `~/.gemini/antigravity-cli/brain/<uuid>/.system_generated/logs/transcript.jsonl` (if present)
 * Zero external network calls, zero CDP, zero undocumented RPCs, zero credential access.
 */
import { execFile, spawn } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TRANSCRIPT_READ_CHUNK = 64 * 1024;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const CREATED_AT_FAST_RE = /"created_at"\s*:\s*"([^"]+)"/;
const QUOTA_SAMPLE_TTL_MS = 30 * 86400 * 1000;
const RESET_TIME_TOLERANCE_MS = 60 * 1000;
const MAX_SERIES_POINTS = 64;
const HEATMAP_DAYS = 28;
const HEATMAP_SLOTS = 6;
const SLOT_LABELS = ['00-04', '04-08', '08-12', '12-16', '16-20', '20-24'];
const SPARKLINE_BUCKETS = 24;
const FIVE_HOURS_MS = 5 * 3600 * 1000;
const SEVEN_DAYS_MS = 7 * 86400 * 1000;
const MAX_VALID_LATENCY_SEC = 600; // Exclude idle human gaps (>10m)

// Official Standard API reference prices (USD per 1M tokens, output includes thinking).
// Sources: Google AI Studio / Gemini 4 standard pricing & Google Cloud Model Garden partner pricing.
export const MODEL_PRICING_USD_PER_M = [
  {
    match: /^gemini-4-(?:carbon|argon)/i,
    family: 'gemini-4-carbon',
    pool: 'gemini',
    input: 4.00,
    cacheRead: 0.20,
    output: 20.00,
    promoUntil: '2026-12-01',
    promo: { input: 2.00, cacheRead: 0.10, output: 10.00 },
  },
  { match: /^gemini-4-neon/i, family: 'gemini-4-neon', pool: 'gemini', input: 3.00, cacheRead: 0.15, output: 15.00 },
  { match: /^gemini-4-(?:hydrogen|helium)/i, family: 'gemini-4-hydrogen', pool: 'gemini', input: 1.50, cacheRead: 0.075, output: 7.50 },
  { match: /^gemini-.*flash/i, family: 'gemini-flash', pool: 'gemini', input: 0.30, cacheRead: 0.03, output: 2.50 },
  { match: /^gemini-.*pro/i, family: 'gemini-pro', pool: 'gemini', input: 1.25, cacheRead: 0.125, output: 10.00 },
  { match: /^gemini/i, family: 'gemini-other', pool: 'gemini', input: 3.00, cacheRead: 0.15, output: 15.00 },
  { match: /^claude-opus-5/i, family: 'claude-opus-5-5', pool: '3p', input: 4.00, cacheRead: 0.20, output: 20.00 },
  { match: /^claude-sonnet-5/i, family: 'claude-sonnet-5-5', pool: '3p', input: 2.00, cacheRead: 0.10, output: 10.00 },
  { match: /^claude-opus/i, family: 'claude-opus', pool: '3p', input: 5.00, cacheRead: 0.50, output: 25.00 },
  { match: /^claude-sonnet/i, family: 'claude-sonnet', pool: '3p', input: 3.00, cacheRead: 0.30, output: 15.00 },
  { match: /^claude-haiku/i, family: 'claude-haiku', pool: '3p', input: 0.80, cacheRead: 0.08, output: 4.00 },
  { match: /^(?:gpt|o[134])/i, family: 'openai-gpt', pool: '3p', input: 2.50, cacheRead: 0.25, output: 10.00 },
];
const FALLBACK_PRICING = { family: 'other', pool: 'gemini', input: 3.00, cacheRead: 0.15, output: 15.00 };

export function resolveModelPricing(modelName) {
  const clean = typeof modelName === 'string' ? modelName.trim() : '';
  if (!clean) return FALLBACK_PRICING;
  for (const rule of MODEL_PRICING_USD_PER_M) {
    if (rule.match.test(clean)) return rule;
  }
  const stripped = clean.replace(/-(?:xhigh|high|medium|low|minimal)$/i, '');
  const pool = /^(?:claude|gpt|o[134])/i.test(clean) ? '3p' : 'gemini';
  return { ...FALLBACK_PRICING, family: stripped || clean, pool };
}

export function estimateCostUsd(modelName, inputTokens, cacheReadTokens, outputTokens, isoDate = '') {
  const rate = resolveModelPricing(modelName);
  const safeDate = typeof isoDate === 'string' && ISO_DATE_RE.test(isoDate) ? isoDate : '';
  const active = (rate.promoUntil && rate.promo && safeDate && safeDate < rate.promoUntil)
    ? rate.promo
    : rate;
  const inTok = toSafeInt(inputTokens);
  const cacheTok = toSafeInt(cacheReadTokens);
  const outTok = toSafeInt(outputTokens);
  return (inTok * active.input + cacheTok * active.cacheRead + outTok * active.output) / 1_000_000;
}

export function resolveAppDataDir(env = process.env, home = homedir()) {
  const fromEnv = typeof env.ANTIGRAVITY_APP_DATA_DIR === 'string'
    ? env.ANTIGRAVITY_APP_DATA_DIR.trim()
    : '';
  if (fromEnv) return fromEnv;
  return join(home, '.gemini', 'antigravity');
}

export function resolveDataRoots(appDataDir = resolveAppDataDir(), home = homedir()) {
  const seen = new Set();
  const roots = [];
  const add = (dir, surface) => {
    const abs = resolve(dir);
    if (seen.has(abs)) return;
    seen.add(abs);
    roots.push({ dir: abs, surface });
  };
  add(appDataDir, 'app');
  add(join(home, '.gemini', 'antigravity-cli'), 'cli');
  add(join(home, '.gemini', 'antigravity-ide'), 'ide');
  return roots;
}

export function localDateKey(ms) {
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '';
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function utcDateKey(ms) {
  const d = new Date(ms);
  return Number.isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 10);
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
  let plainStart = 0;
  const flushPlain = (end) => {
    if (end > plainStart) {
      for (const b of Buffer.from(raw.slice(plainStart, end), 'utf8')) bytes.push(b);
    }
  };
  for (let i = 0; i < raw.length; i += 1) {
    if (raw[i] !== '\\' || i + 1 >= raw.length) continue;
    flushPlain(i);
    const next = raw[i + 1];
    if (next >= '0' && next <= '7') {
      const oct = raw.slice(i + 1, i + 4).match(/^[0-7]{1,3}/)[0];
      bytes.push(parseInt(oct, 8) & 0xff);
      i += oct.length;
      plainStart = i + 1;
      continue;
    }
    if (next === 'x' && /^[0-9a-fA-F]{2}/.test(raw.slice(i + 2, i + 4))) {
      bytes.push(parseInt(raw.slice(i + 2, i + 4), 16));
      i += 3;
      plainStart = i + 1;
      continue;
    }
    const map = { n: 0x0a, r: 0x0d, t: 0x09, '"': 0x22, "'": 0x27, '\\': 0x5c };
    if (next in map) {
      bytes.push(map[next]);
      i += 1;
    } else {
      const cp = raw.codePointAt(i + 1);
      const ch = String.fromCodePoint(cp);
      for (const b of Buffer.from(ch, 'utf8')) bytes.push(b);
      i += ch.length;
    }
    plainStart = i + 1;
  }
  flushPlain(raw.length);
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

function createTranscriptAccumulator(conversationId, fileMtimeMs = 0) {
  let title = '';
  let userPrompts = 0;
  let turns = 0;
  let successTurns = 0;
  let errorTurns = 0;
  let canceledTurns = 0;
  let retryErrors = 0;
  let checkpoints = 0;
  let compactionCalls = 0;
  let compactionTokens = 0;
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
  let prevPlannerRef = null; // { ts, event, seriesPoint } waiting for next non-user entry timestamp

  const events = [];
  const errorEvents = [];
  const contextSeries = [];

  function backfillPrevPlanner(nextType, nextValidTs) {
    if (!prevPlannerRef) return;
    if (nextType !== 'USER_INPUT' && nextValidTs >= prevPlannerRef.ts) {
      const deltaSec = (nextValidTs - prevPlannerRef.ts) / 1000;
      if (deltaSec <= MAX_VALID_LATENCY_SEC) {
        prevPlannerRef.event.durationSec = deltaSec;
        if (prevPlannerRef.seriesPoint) prevPlannerRef.seriesPoint.durationSec = deltaSec;
      }
    }
    prevPlannerRef = null;
  }

  function feedLine(rawLine) {
    const line = String(rawLine || '').trim();
    if (!line) return;
    const isRelevant = line.includes('"USER_INPUT"')
      || line.includes('"CHECKPOINT"')
      || line.includes('"ERROR_MESSAGE"')
      || line.includes('"PLANNER_RESPONSE"');
    if (!isRelevant) {
      if (prevPlannerRef) {
        const m = CREATED_AT_FAST_RE.exec(line);
        const ts = m ? Date.parse(m[1]) : NaN;
        if (Number.isFinite(ts) && ts > 0) {
          backfillPrevPlanner('OTHER', ts);
        } else {
          prevPlannerRef = null;
        }
      }
      return;
    }

    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      return;
    }
    if (!entry || typeof entry !== 'object') return;

    const ts = entry.created_at ? Date.parse(entry.created_at) : NaN;
    const validTs = Number.isFinite(ts) && ts > 0 ? ts : 0;
    const type = entry.type;
    if (prevPlannerRef && validTs > 0) {
      backfillPrevPlanner(type, validTs);
    } else if (prevPlannerRef && type !== 'PLANNER_RESPONSE') {
      prevPlannerRef = null;
    }

    if (validTs > 0) {
      if (firstActivityMs === 0 || validTs < firstActivityMs) firstActivityMs = validTs;
      if (validTs > lastActivityMs) lastActivityMs = validTs;
    }

    if (type === 'USER_INPUT') {
      userPrompts += 1;
      if (!title && typeof entry.content === 'string') {
        title = extractPreviewTitle(entry.content, conversationId);
      }
      return;
    }

    if (type === 'CHECKPOINT') {
      checkpoints += 1;
      pendingCheckpointFlag = true;
      const inputTokens = toSafeInt(entry.input_tokens);
      const cacheReadTokens = toSafeInt(entry.cache_read_tokens);
      const outputTokens = toSafeInt(entry.output_tokens);
      const totalTokens = inputTokens + cacheReadTokens + outputTokens;
      if (totalTokens > 0) {
        const model = (typeof entry.model === 'string' && entry.model.trim())
          ? entry.model.trim()
          : (latestModel || 'gemini-4-neon');
        const pricing = resolveModelPricing(model);
        const evTs = validTs || fileMtimeMs;
        const isoDate = evTs > 0 ? utcDateKey(evTs) : '';
        const estCostUsd = estimateCostUsd(model, inputTokens, cacheReadTokens, outputTokens, isoDate);

        compactionCalls += 1;
        compactionTokens += totalTokens;
        totalInputTokens += inputTokens;
        totalCacheReadTokens += cacheReadTokens;
        totalOutputTokens += outputTokens;
        totalEstCostUsd += estCostUsd;

        events.push({
          kind: 'checkpoint',
          ts: evTs,
          date: evTs > 0 ? localDateKey(evTs) : '',
          hour: evTs > 0 ? localHour(evTs) : -1,
          slot: evTs > 0 ? localSlotIndex(evTs) : 0,
          model,
          family: pricing.family,
          pool: pricing.pool,
          status: 'DONE',
          durationSec: null,
          inputTokens,
          cacheReadTokens,
          outputTokens,
          totalTokens,
          estCostUsd,
        });
      }
      return;
    }

    if (type === 'ERROR_MESSAGE') {
      retryErrors += 1;
      const errTs = validTs || fileMtimeMs;
      const info = classifyError(entry.error || entry.content || '');
      errorEvents.push({
        ts: errTs,
        date: errTs > 0 ? localDateKey(errTs) : '',
        hour: errTs > 0 ? localHour(errTs) : -1,
        kind: 'retry',
        category: info.category,
        label: info.label,
        summary: info.summary,
        model: latestModel || '未知模型',
        family: latestModel ? resolveModelPricing(latestModel).family : 'other',
      });
      return;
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
      const pool = pricing.pool;
      const status = typeof entry.status === 'string' ? entry.status.toUpperCase() : 'DONE';
      const evTs = validTs || fileMtimeMs;
      const isoDate = evTs > 0 ? utcDateKey(evTs) : '';
      const estCostUsd = estimateCostUsd(model, inputTokens, cacheReadTokens, outputTokens, isoDate);

      turns += 1;
      if (status === 'ERROR') {
        errorTurns += 1;
        const info = classifyError(entry.error || '', status);
        errorEvents.push({
          ts: evTs,
          date: evTs > 0 ? localDateKey(evTs) : '',
          hour: evTs > 0 ? localHour(evTs) : -1,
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

      const ev = {
        kind: 'planner',
        ts: evTs,
        date: evTs > 0 ? localDateKey(evTs) : '',
        hour: evTs > 0 ? localHour(evTs) : -1,
        slot: evTs > 0 ? localSlotIndex(evTs) : 0,
        model,
        family,
        pool,
        status,
        durationSec: null,
        inputTokens,
        cacheReadTokens,
        outputTokens,
        totalTokens,
        estCostUsd,
      };
      events.push(ev);

      const sp = {
        turn: turns,
        contextTokens: promptTokens,
        inputTokens,
        cacheReadTokens,
        outputTokens,
        estCostUsd,
        durationSec: null,
        model,
        status,
        ts: evTs,
        afterCheckpoint: pendingCheckpointFlag,
      };
      contextSeries.push(sp);
      if (contextSeries.length > MAX_SERIES_POINTS * 2) {
        contextSeries.splice(0, contextSeries.length - MAX_SERIES_POINTS);
      }
      pendingCheckpointFlag = false;
      prevPlannerRef = validTs > 0 ? { ts: validTs, event: ev, seriesPoint: sp } : null;
    }
  }

  function snapshot(fallbackMtimeMs = fileMtimeMs) {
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
      compactionCalls,
      compactionTokens,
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
      firstActivityMs: firstActivityMs || fallbackMtimeMs,
      lastActivityMs: lastActivityMs || fallbackMtimeMs,
      contextSeries: contextSeries.slice(-MAX_SERIES_POINTS),
      events,
      errorEvents,
    };
  }

  return { feedLine, snapshot };
}

export function parseTranscriptText(text, conversationId, fileMtimeMs = 0) {
  const acc = createTranscriptAccumulator(conversationId, fileMtimeMs);
  const clean = String(text || '').replace(/^\uFEFF/, '');
  let start = 0;
  while (start <= clean.length) {
    const idx = clean.indexOf('\n', start);
    if (idx === -1) {
      if (start < clean.length) acc.feedLine(clean.slice(start));
      break;
    }
    acc.feedLine(clean.slice(start, idx));
    start = idx + 1;
  }
  return acc.snapshot(fileMtimeMs);
}

function readTranscriptIncremental(transcriptPath, convId, st, prevEntry) {
  const canReuse = prevEntry
    && prevEntry.ino === st.ino
    && st.size >= prevEntry.byteOffset;
  const entry = canReuse
    ? prevEntry
    : {
      ino: st.ino,
      byteOffset: 0,
      mtimeMs: st.mtimeMs,
      size: st.size,
      acc: createTranscriptAccumulator(convId, Math.round(st.mtimeMs)),
      parsed: null,
    };

  if (canReuse && entry.byteOffset === st.size && entry.mtimeMs === st.mtimeMs && entry.parsed) {
    return entry;
  }

  const fd = openSync(transcriptPath, 'r');
  try {
    const chunkBuf = Buffer.allocUnsafe(TRANSCRIPT_READ_CHUNK);
    let pos = entry.byteOffset;
    let carry = Buffer.alloc(0);
    while (pos < st.size) {
      const toRead = Math.min(TRANSCRIPT_READ_CHUNK, st.size - pos);
      const bytesRead = readSync(fd, chunkBuf, 0, toRead, pos);
      if (bytesRead <= 0) break;
      const slice = chunkBuf.subarray(0, bytesRead);
      const combined = carry.length ? Buffer.concat([carry, slice]) : slice;
      const lastNl = combined.lastIndexOf(0x0a);
      if (lastNl >= 0) {
        let text = combined.subarray(0, lastNl).toString('utf8');
        if (pos === 0 && carry.length === 0 && text.charCodeAt(0) === 0xfeff) {
          text = text.slice(1);
        }
        let s = 0;
        while (s <= text.length) {
          const idx = text.indexOf('\n', s);
          if (idx === -1) {
            entry.acc.feedLine(text.slice(s));
            break;
          }
          entry.acc.feedLine(text.slice(s, idx));
          s = idx + 1;
        }
        carry = Buffer.from(combined.subarray(lastNl + 1));
        entry.byteOffset = pos + bytesRead - carry.length;
      } else {
        carry = Buffer.from(combined);
      }
      pos += bytesRead;
    }
    entry.mtimeMs = st.mtimeMs;
    entry.size = st.size;
    // Snapshot without advancing byteOffset over a trailing incomplete line so it retries next append.
    // If trailing bytes look like a complete JSON line (no trailing newline at EOF), parse onto a copy.
    entry.parsed = entry.acc.snapshot(Math.round(st.mtimeMs));
    if (carry.length > 0) {
      let tail = carry.toString('utf8').trim();
      if (entry.byteOffset === 0 && tail.charCodeAt(0) === 0xfeff) tail = tail.slice(1);
      if (tail.startsWith('{') && tail.endsWith('}')) {
        try {
          JSON.parse(tail);
          entry.acc.feedLine(tail);
          entry.byteOffset = st.size;
          entry.parsed = entry.acc.snapshot(Math.round(st.mtimeMs));
        } catch {
          // Incomplete line; wait for next write.
        }
      }
    }
  } finally {
    closeSync(fd);
  }
  return entry;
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
        pool: m.pool,
        turns: m.turns,
        compactionCalls: m.compactionCalls,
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

function addEventToModelMap(map, key, family, pool, ev) {
  let row = map.get(key);
  if (!row) {
    row = {
      name: key,
      family,
      pool,
      turns: 0,
      compactionCalls: 0,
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
  if (ev.kind === 'checkpoint') {
    row.compactionCalls += 1;
  } else {
    row.turns += 1;
    if (ev.status === 'ERROR') row.errorTurns += 1;
    else if (ev.status !== 'CANCELED') row.successTurns += 1;
  }
  row.inputTokens += ev.inputTokens;
  row.cacheReadTokens += ev.cacheReadTokens;
  row.outputTokens += ev.outputTokens;
  row.totalTokens += ev.totalTokens;
  row.estCostUsd += ev.estCostUsd;
  if (ev.durationSec !== null && ev.durationSec >= 0) row.durations.push(ev.durationSec);
}

function buildRangeStats(parsedList, startMs, endMs, { poolFilter = null, includeAll = false, includeConversations = false } = {}) {
  let turns = 0;
  let compactionCalls = 0;
  let compactionTokens = 0;
  let successTurns = 0;
  let errorTurns = 0;
  let canceledTurns = 0;
  let retryErrors = 0;
  let inputTokens = 0;
  let cacheReadTokens = 0;
  let outputTokens = 0;
  let estCostUsd = 0;
  let conversations = 0;

  // Determine exact sparkline time span (crucial for includeAll!)
  let sparkStart = startMs;
  let sparkEnd = endMs;
  if (includeAll) {
    let minTs = Infinity;
    let maxTs = 0;
    for (const conv of parsedList) {
      for (const ev of conv.events) {
        if (poolFilter && ev.pool !== poolFilter) continue;
        if (ev.ts > 0) {
          if (ev.ts < minTs) minTs = ev.ts;
          if (ev.ts > maxTs) maxTs = ev.ts;
        }
      }
    }
    sparkStart = Number.isFinite(minTs) ? minTs : 0;
    sparkEnd = maxTs > sparkStart ? maxTs : sparkStart + 1;
  }

  const spanMs = Math.max(1, sparkEnd - sparkStart);
  const sparkRequests = new Array(SPARKLINE_BUCKETS).fill(0);
  const sparkTokens = new Array(SPARKLINE_BUCKETS).fill(0);
  const sparkCost = new Array(SPARKLINE_BUCKETS).fill(0);
  const familyMap = new Map();
  const exactModelMap = new Map();
  const rangeConvEntries = includeConversations ? [] : null;

  for (const conv of parsedList) {
    let convTouched = false;
    let cTurns = 0;
    let cCompactionCalls = 0;
    let cInputTokens = 0;
    let cCacheReadTokens = 0;
    let cOutputTokens = 0;
    let cEstCostUsd = 0;
    let cLastActivityMs = 0;
    let cLatestModel = '';
    let cLatestFamily = '';
    let cLatestContextTokens = 0;
    let cLatestContextTs = -1;

    for (const ev of conv.events) {
      if (poolFilter && ev.pool !== poolFilter) continue;
      if (!includeAll && (ev.ts < startMs || ev.ts > endMs)) continue;
      convTouched = true;
      if (ev.kind === 'checkpoint') {
        compactionCalls += 1;
        compactionTokens += ev.totalTokens;
        cCompactionCalls += 1;
      } else {
        turns += 1;
        cTurns += 1;
        if (ev.status === 'ERROR') errorTurns += 1;
        else if (ev.status === 'CANCELED') canceledTurns += 1;
        else successTurns += 1;
      }

      inputTokens += ev.inputTokens;
      cacheReadTokens += ev.cacheReadTokens;
      outputTokens += ev.outputTokens;
      estCostUsd += ev.estCostUsd;

      if (includeConversations) {
        cInputTokens += ev.inputTokens;
        cCacheReadTokens += ev.cacheReadTokens;
        cOutputTokens += ev.outputTokens;
        cEstCostUsd += ev.estCostUsd;
        if (ev.ts >= cLastActivityMs) {
          cLastActivityMs = ev.ts;
          if (ev.model && ev.model !== 'unknown') {
            cLatestModel = ev.model;
            cLatestFamily = ev.family;
          }
        }
        if (ev.kind !== 'checkpoint') {
          const evPrompt = ev.inputTokens + ev.cacheReadTokens;
          if (evPrompt > 0 && ev.ts >= cLatestContextTs) {
            cLatestContextTs = ev.ts;
            cLatestContextTokens = evPrompt;
          }
        }
      }

      const idx = Math.min(
        SPARKLINE_BUCKETS - 1,
        Math.max(0, Math.floor(((ev.ts - sparkStart) / spanMs) * SPARKLINE_BUCKETS))
      );
      if (ev.kind !== 'checkpoint') sparkRequests[idx] += 1;
      sparkTokens[idx] += ev.totalTokens;
      sparkCost[idx] += ev.estCostUsd;

      addEventToModelMap(familyMap, ev.family, ev.family, ev.pool, ev);
      addEventToModelMap(exactModelMap, ev.model, ev.family, ev.pool, ev);
    }

    if (!poolFilter) {
      for (const errEv of conv.errorEvents) {
        if (errEv.kind === 'retry' && (includeAll || (errEv.ts >= startMs && errEv.ts <= endMs))) {
          retryErrors += 1;
        }
      }
    }

    if (convTouched) {
      conversations += 1;
      if (rangeConvEntries) {
        const cPromptTokens = cInputTokens + cCacheReadTokens;
        const cTotalTokens = cPromptTokens + cOutputTokens;
        rangeConvEntries.push({
          conversationId: conv.conversationId,
          title: conv.title,
          isSubagent: Boolean(conv.isSubagent),
          latestModel: cLatestModel || conv.latestModel,
          latestFamily: cLatestFamily || conv.latestFamily,
          turns: cTurns,
          compactionCalls: cCompactionCalls,
          currentContextTokens: includeAll
            ? conv.currentContextTokens
            : (cLatestContextTokens || conv.currentContextTokens),
          totalInputTokens: cInputTokens,
          totalCacheReadTokens: cCacheReadTokens,
          totalPromptTokens: cPromptTokens,
          totalOutputTokens: cOutputTokens,
          totalTokens: cTotalTokens,
          estCostUsd: cEstCostUsd,
          cacheHitRate: cPromptTokens > 0 ? cCacheReadTokens / cPromptTokens : 0,
          lastActivityMs: cLastActivityMs || conv.lastActivityMs,
        });
      }
    }
  }

  const promptTokens = inputTokens + cacheReadTokens;
  const totalTokens = promptTokens + outputTokens;
  const cacheHitRate = promptTokens > 0 ? cacheReadTokens / promptTokens : 0;
  const avgCostUsd = turns > 0 ? estCostUsd / turns : 0;

  let conversationRanks;
  if (rangeConvEntries) {
    const denomTok = Math.max(1, totalTokens);
    const denomCost = Math.max(1e-9, estCostUsd);
    conversationRanks = rangeConvEntries
      .map((item) => ({
        ...item,
        tokenShareAll: item.totalTokens / denomTok,
        costShareAll: item.estCostUsd / denomCost,
      }))
      .sort((a, b) => b.totalTokens - a.totalTokens || b.lastActivityMs - a.lastActivityMs);
  }

  return {
    turns,
    compactionCalls,
    compactionTokens,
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
    ...(conversationRanks ? { conversationRanks } : {}),
  };
}

function computeHistoricalWindowPeak(allEventsSorted, windowMs, poolFilter = null) {
  const filtered = poolFilter ? allEventsSorted.filter((e) => e.pool === poolFilter) : allEventsSorted;
  let left = 0;
  let curTokens = 0;
  let curCost = 0;
  let peakTokens = 0;
  let peakCost = 0;
  for (let right = 0; right < filtered.length; right += 1) {
    curTokens += filtered[right].totalTokens;
    curCost += filtered[right].estCostUsd;
    while (filtered[right].ts - filtered[left].ts > windowMs) {
      curTokens -= filtered[left].totalTokens;
      curCost -= filtered[left].estCostUsd;
      left += 1;
    }
    if (curTokens > peakTokens) peakTokens = curTokens;
    if (curCost > peakCost) peakCost = curCost;
  }
  return { peakTokens, peakCost };
}

function buildCycleSlices(events, startMs, endMs, count, mode) {
  const span = Math.max(1, endMs - startMs);
  const step = span / count;
  const slices = [];
  for (let i = 0; i < count; i += 1) {
    const s = startMs + i * step;
    const d = new Date(s);
    const label = mode === '5h'
      ? `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
      : `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}`;
    slices.push({ startMs: s, endMs: s + step, label, tokens: 0, turns: 0, estCostUsd: 0 });
  }
  for (const ev of events) {
    if (ev.ts < startMs || ev.ts > endMs) continue;
    const idx = Math.min(count - 1, Math.max(0, Math.floor((ev.ts - startMs) / step)));
    slices[idx].tokens += ev.totalTokens;
    if (ev.kind !== 'checkpoint') slices[idx].turns += 1;
    slices[idx].estCostUsd += ev.estCostUsd;
  }
  return slices;
}

function buildOfficialPools(parsedList, allEvents, currentNow, officialQuota) {
  if (!officialQuota || officialQuota.status !== 'ok' || !Array.isArray(officialQuota.groups) || !officialQuota.groups.length) {
    return null;
  }

  const calByBucket = officialQuota.calibration?.byBucket || {};
  const ratiosByGroup = officialQuota.calibration?.weeklyTo5hRatio || {};
  const pools = [];

  for (const group of officialQuota.groups) {
    const poolEvents = allEvents.filter((e) => e.pool === group.id);
    const peak5h = computeHistoricalWindowPeak(poolEvents, FIVE_HOURS_MS);
    const peak7d = computeHistoricalWindowPeak(poolEvents, SEVEN_DAYS_MS);

    const builtBuckets = {};
    for (const b of group.buckets) {
      const winMs = b.windowMs || (b.window === '5h' ? FIVE_HOURS_MS : SEVEN_DAYS_MS);
      const hasCycle = b.resetTimeMs > 0 && b.cycleStartMs > 0;
      const cycleStartMs = hasCycle ? b.cycleStartMs : (currentNow - winMs);
      const cycleEndMs = hasCycle ? b.resetTimeMs : currentNow;

      const local = buildRangeStats(parsedList, cycleStartMs, cycleEndMs, { poolFilter: group.id });
      const slices = b.window === '5h'
        ? buildCycleSlices(poolEvents, cycleStartMs, cycleEndMs, 20, '5h')
        : buildCycleSlices(poolEvents, cycleStartMs, cycleEndMs, 7, 'weekly');

      const cal = calByBucket[b.id] || null;
      const usedFrac = b.usedFraction;
      const directEstTokens = usedFrac >= 0.005 && local.totalTokens > 0
        ? Math.round(local.totalTokens / usedFrac)
        : 0;
      const directEstCostUsd = usedFrac >= 0.005 && local.estCostUsd > 0
        ? local.estCostUsd / usedFrac
        : 0;

      let estFullTokens = 0;
      let estFullCostUsd = 0;
      let estMethod = 'unused';
      let estNote = '';
      let multiDeviceSuspected = false;

      if (cal && (cal.sampleCount >= 2 || cal.observedUsedFrac >= 0.001)) {
        estFullCostUsd = cal.medianFullCostUsd;
        // Quota is strictly cost-proportional; derive smooth Token estimate via actual pool blended tokens/$
        const blendedTokPerUsd = local.estCostUsd >= 0.05
          ? (local.totalTokens / local.estCostUsd)
          : (cal.medianFullCostUsd > 0 ? cal.medianFullTokens / cal.medianFullCostUsd : 0);
        estFullTokens = blendedTokPerUsd > 0
          ? Math.round(estFullCostUsd * blendedTokPerUsd)
          : cal.medianFullTokens;
        estMethod = 'live_delta';
        estNote = `官方实时扣减斜率校准（${cal.sampleCount} 次实测样本，按本池真实均价折算 Token）`;
        // Also flag multi-device if direct cycle is substantially below live delta
        if (directEstCostUsd > 0 && directEstCostUsd < estFullCostUsd * 0.65) {
          multiDeviceSuspected = true;
        }
      } else if (usedFrac < 0.002) {
        estMethod = 'unused';
        estNote = '本周期尚未消耗，开始使用后自动反推满额';
      } else if (local.totalTokens === 0) {
        estMethod = 'remote_only';
        multiDeviceSuspected = true;
        estNote = `官方已用 ${(usedFrac * 100).toFixed(1)}%，但本机本周期无日志（来自其他设备）`;
      } else if (directEstTokens > 0) {
        estFullTokens = directEstTokens;
        estFullCostUsd = directEstCostUsd;
        estMethod = 'direct_cycle';
        estNote = `按官方实时已用 ${(usedFrac * 100).toFixed(1)}% 与本机本周期消耗反推`;
      } else {
        estMethod = 'low_signal';
        estNote = `官方已用 ${(usedFrac * 100).toFixed(2)}%（样本过小，继续使用后自动校准）`;
      }

      builtBuckets[b.window] = {
        id: b.id,
        window: b.window,
        name: b.name,
        description: b.description,
        remainingFraction: b.remainingFraction,
        usedFraction: usedFrac,
        resetTime: b.resetTime,
        resetTimeMs: b.resetTimeMs,
        cycleStartMs,
        cycleEndMs,
        hasOfficialCycle: hasCycle,
        local,
        slices,
        directEstTokens,
        directEstCostUsd,
        estFullTokens,
        estFullCostUsd,
        estMethod,
        estNote,
        multiDeviceSuspected,
        calibrationSamples: cal ? cal.sampleCount : 0,
        historicalPeakTokens: b.window === '5h' ? peak5h.peakTokens : peak7d.peakTokens,
        historicalPeakCostUsd: b.window === '5h' ? peak5h.peakCost : peak7d.peakCost,
      };
    }

    // Cross-validate weekly vs 5h within the same pool:
    // Weekly full quota cannot physically be smaller than 5-hour full quota!
    const b5 = builtBuckets['5h'];
    const bW = builtBuckets.weekly;
    const ratioInfo = ratiosByGroup[group.id] || null;

    if (bW && b5 && b5.estFullCostUsd > 0) {
      if (bW.estMethod === 'direct_cycle' && bW.estFullCostUsd < b5.estFullCostUsd * 1.05) {
        bW.multiDeviceSuspected = true;
        if (ratioInfo && ratioInfo.ratio >= 1.2) {
          bW.estFullCostUsd = b5.estFullCostUsd * ratioInfo.ratio;
          bW.estFullTokens = Math.round(b5.estFullTokens * ratioInfo.ratio);
          bW.estMethod = 'ratio_from_5h';
          bW.estNote = `检测到多端共用周额度；按实测周/5h倍比 (${ratioInfo.ratio.toFixed(2)}×) 与 5h 基准推算`;
        } else {
          bW.estNote = `检测到多端共用周额度：本机仅录得部分消耗，直除值仅作下限参考`;
        }
      }
    }

    // Also detect extreme multi-device mismatch on pools with empty 5h (e.g. Claude/GPT 3P)
    if (bW && bW.estMethod === 'direct_cycle' && bW.usedFraction >= 0.25 && bW.directEstCostUsd < 5) {
      bW.multiDeviceSuspected = true;
      bW.estNote = `官方已用 ${(bW.usedFraction * 100).toFixed(1)}%，本机仅录得极少记录（大部分消耗在其他设备），直除值仅作本机占比参考`;
    }

    pools.push({
      id: group.id,
      name: group.name,
      rawName: group.rawName,
      description: group.description,
      weeklyTo5hRatio: ratioInfo ? ratioInfo.ratio : null,
      bucket5h: b5 || null,
      bucketWeekly: bW || null,
    });
  }

  return {
    source: officialQuota.source,
    fetchedAtMs: officialQuota.fetchedAtMs,
    description: officialQuota.description,
    pools,
  };
}

function buildQuotaWindows(parsedList, currentNow, officialQuota = null) {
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
  const todayStart = startOfLocalDay(currentNow);

  const stats5h = buildRangeStats(parsedList, win5hStart, currentNow);
  const stats7d = buildRangeStats(parsedList, win7dStart, currentNow);
  const statsCalWeek = buildRangeStats(parsedList, calWeekStart, currentNow);

  const slices5h = buildCycleSlices(allEvents, win5hStart, currentNow, 20, '5h');
  let oldest5hTs = 0;
  for (const ev of allEvents) {
    if (ev.ts >= win5hStart && ev.ts <= currentNow) { oldest5hTs = ev.ts; break; }
  }
  let oldest7dTs = 0;
  for (const ev of allEvents) {
    if (ev.ts >= win7dStart && ev.ts <= currentNow) { oldest7dTs = ev.ts; break; }
  }

  // Exact 7 x 24h rolling slices matching [win7dStart, currentNow] so sum(daily) === window7d.totalTokens
  const daily7dRolling = buildCycleSlices(allEvents, win7dStart, currentNow, 7, 'weekly');

  // Natural pace projection fallback (only used when official agy CLI is unavailable)
  const elapsed5hHours = oldest5hTs ? Math.max(0.25, (currentNow - oldest5hTs) / 3600000) : 0;
  const pace5hTokens = elapsed5hHours > 0 ? (stats5h.totalTokens / elapsed5hHours) * 5 : 0;
  const pace5hCost = elapsed5hHours > 0 ? (stats5h.estCostUsd / elapsed5hHours) * 5 : 0;

  const elapsedWeekDays = Math.max(0.5, (currentNow - calWeekStart) / 86400000);
  const paceWeekTokens = (statsCalWeek.totalTokens / elapsedWeekDays) * 7;
  const paceWeekCost = (statsCalWeek.estCostUsd / elapsedWeekDays) * 7;

  const officialPools = buildOfficialPools(parsedList, allEvents, currentNow, officialQuota);

  return {
    officialStatus: officialQuota ? {
      status: officialQuota.status,
      fetchedAtMs: officialQuota.fetchedAtMs || 0,
      refreshing: Boolean(officialQuota.refreshing),
      error: officialQuota.error || '',
      source: officialQuota.source || 'agy usage --json',
      cliInstalled: officialQuota.cliInstalled ?? null,
      authState: officialQuota.authState || 'unknown',
      platform: officialQuota.platform || process.platform,
      commands: officialQuota.commands || getOfficialAgyCommands(),
      loginFlow: officialQuota.loginFlow || { active: false, mode: '', startedAtMs: 0, message: '', authUrl: '', error: '' },
    } : {
      status: 'unavailable',
      fetchedAtMs: 0,
      refreshing: false,
      error: '官方额度模块未启用',
      source: 'agy usage --json',
      cliInstalled: null,
      authState: 'unknown',
      platform: process.platform,
      commands: getOfficialAgyCommands(),
      loginFlow: { active: false, mode: '', startedAtMs: 0, message: '', authUrl: '', error: '' },
    },
    officialPools,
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
      daily: daily7dRolling,
    },
    calendarWeek: {
      ...statsCalWeek,
      weekStartMs: calWeekStart,
      todayStartMs: todayStart,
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
      if (ev.kind === 'checkpoint') continue;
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

      addEventToModelMap(exactModelMap, ev.model, ev.family, ev.pool, ev);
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

function localDaysBefore(todayStartMs, daysAgo) {
  const d = new Date(todayStartMs);
  d.setDate(d.getDate() - daysAgo);
  return d.getTime();
}

function buildHeatmapAndTimeline(parsedList, currentNow) {
  const todayStart = startOfLocalDay(currentNow);
  const days = [];
  const dayIndex = new Map();
  for (let i = HEATMAP_DAYS - 1; i >= 0; i -= 1) {
    const ms = localDaysBefore(todayStart, i);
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
        if (ev.kind !== 'checkpoint') cell.requests += 1;
        cell.estCostUsd += ev.estCostUsd;

        if (ev.kind !== 'checkpoint') {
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
      }

      const d14 = daily14Index.get(ev.date);
      if (d14 !== undefined) {
        const bar = daily14[d14];
        if (ev.kind !== 'checkpoint') bar.turns += 1;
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

export function createUsageScanner({ appDataDir = resolveAppDataDir(), extraRoots = null, now = () => Date.now() } = {}) {
  const fileCache = new Map();
  const titleCache = new Map();
  const scanCache = { sig: '', payload: null };
  const dataRoots = Array.isArray(extraRoots) ? extraRoots : resolveDataRoots(appDataDir);

  function readOfficialTitle(annotationsDir, convId) {
    const annPath = join(annotationsDir, `${convId}.pbtxt`);
    const cacheKey = `${annotationsDir}|${convId}`;
    let st;
    try {
      st = statSync(annPath);
    } catch {
      titleCache.delete(cacheKey);
      return '';
    }
    if (!st.isFile() || st.size === 0 || st.size > 65536) return '';
    const cached = titleCache.get(cacheKey);
    if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
      return cached.title;
    }
    try {
      const raw = readFileSync(annPath, 'utf8');
      const parsedTitle = parseAnnotationTitle(raw);
      titleCache.set(cacheKey, { mtimeMs: st.mtimeMs, size: st.size, title: parsedTitle });
      return parsedTitle;
    } catch {
      return '';
    }
  }

  function loadAllParsedConversations() {
    const byId = new Map();
    const seenPaths = new Set();
    const seenTitleKeys = new Set();

    for (const root of dataRoots) {
      const brainDir = join(root.dir, 'brain');
      const annotationsDir = join(root.dir, 'annotations');
      if (!existsSync(brainDir)) continue;

      let entries = [];
      try {
        entries = readdirSync(brainDir, { withFileTypes: true });
      } catch {
        continue;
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
        if (!st.isFile() || st.size === 0) continue;

        seenPaths.add(transcriptPath);
        seenTitleKeys.add(`${annotationsDir}|${convId}`);
        let entry;
        try {
          entry = readTranscriptIncremental(transcriptPath, convId, st, fileCache.get(transcriptPath));
          fileCache.set(transcriptPath, entry);
        } catch {
          continue;
        }
        const parsed = entry.parsed;

        const existing = byId.get(convId);
        if (existing && existing._mtimeMs >= st.mtimeMs) continue;

        const officialTitle = readOfficialTitle(annotationsDir, convId);
        const isSubagent = parsed.userPrompts === 0 && !officialTitle && root.surface === 'app';
        const displayTitle = officialTitle
          || parsed.promptPreview
          || (isSubagent ? `子代理 ${convId.slice(0, 8)}` : `${root.surface === 'cli' ? '[CLI] ' : ''}会话 ${convId.slice(0, 8)}`);

        byId.set(convId, {
          ...parsed,
          title: root.surface === 'cli' && !displayTitle.startsWith('[CLI]') ? `[CLI] ${displayTitle}` : displayTitle,
          hasOfficialTitle: Boolean(officialTitle),
          isSubagent,
          surface: root.surface,
          _mtimeMs: st.mtimeMs,
        });
      }
    }

    for (const key of fileCache.keys()) {
      if (!seenPaths.has(key)) fileCache.delete(key);
    }
    for (const key of titleCache.keys()) {
      if (!seenTitleKeys.has(key)) titleCache.delete(key);
    }

    const parsedList = Array.from(byId.values());
    parsedList.sort((a, b) => b.lastActivityMs - a.lastActivityMs);
    return parsedList;
  }

  function getLocalBucketUsage(poolId, startMs, endMs, cachedConversations = null) {
    const parsedList = Array.isArray(cachedConversations) ? cachedConversations : loadAllParsedConversations();
    const s = buildRangeStats(parsedList, startMs, endMs, { poolFilter: poolId });
    return {
      totalTokens: s.totalTokens,
      estCostUsd: s.estCostUsd,
      turns: s.turns,
      compactionCalls: s.compactionCalls,
    };
  }

  function scan(requestedConversationId = '', officialQuota = null) {
    const currentNow = now();
    const todayStart = startOfLocalDay(currentNow);
    const todayKey = localDateKey(currentNow);
    const normalizedReqId = typeof requestedConversationId === 'string' && UUID_RE.test(requestedConversationId.trim())
      ? requestedConversationId.trim()
      : '';
    const quotaSig = `${officialQuota?.status || ''}:${officialQuota?.fetchedAtMs || 0}:${officialQuota?.authState || ''}`;
    const cacheSig = `${getLocalActivitySig()}|${todayKey}|${quotaSig}|${normalizedReqId}`;
    if (scanCache.sig === cacheSig && scanCache.payload) {
      return { ...scanCache.payload, generatedAt: currentNow };
    }

    const parsedList = loadAllParsedConversations();

    const summary = {
      '5h': buildRangeStats(parsedList, currentNow - FIVE_HOURS_MS, currentNow, { includeConversations: true }),
      today: buildRangeStats(parsedList, todayStart, currentNow, { includeConversations: true }),
      last7d: buildRangeStats(parsedList, localDaysBefore(todayStart, 6), currentNow, { includeConversations: true }),
      last30d: buildRangeStats(parsedList, localDaysBefore(todayStart, 29), currentNow, { includeConversations: true }),
      allTime: buildRangeStats(parsedList, 0, Number.POSITIVE_INFINITY, { includeAll: true, includeConversations: true }),
    };

    const { heatmap, modelTimeline, daily14 } = buildHeatmapAndTimeline(parsedList, currentNow);
    const quotaWindows = buildQuotaWindows(parsedList, currentNow, officialQuota);
    const timingAndErrors = buildTimingAndErrors(parsedList, currentNow, daily14);

    const allTotalTokens = Math.max(1, summary.allTime.totalTokens);
    const allTotalCost = Math.max(1e-9, summary.allTime.estCostUsd);

    const firstPrimary = parsedList.find((c) => !c.isSubagent) || parsedList[0] || null;
    const activeConv = (normalizedReqId && parsedList.find((c) => c.conversationId === normalizedReqId))
      || firstPrimary;

    const conversations = parsedList.map((c) => ({
      conversationId: c.conversationId,
      title: c.title,
      promptPreview: c.promptPreview || '',
      hasOfficialTitle: Boolean(c.hasOfficialTitle),
      isSubagent: Boolean(c.isSubagent),
      surface: c.surface || 'app',
      userPrompts: c.userPrompts,
      turns: c.turns,
      compactionCalls: c.compactionCalls,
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

    const payload = {
      generatedAt: currentNow,
      todayKey,
      currentConversationId: activeConv ? activeConv.conversationId : '',
      current: activeConv ? {
        conversationId: activeConv.conversationId,
        title: activeConv.title,
        promptPreview: activeConv.promptPreview || '',
        hasOfficialTitle: Boolean(activeConv.hasOfficialTitle),
        isSubagent: Boolean(activeConv.isSubagent),
        surface: activeConv.surface || 'app',
        userPrompts: activeConv.userPrompts,
        turns: activeConv.turns,
        compactionCalls: activeConv.compactionCalls,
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
    scanCache.sig = cacheSig;
    scanCache.payload = payload;
    return payload;
  }

  function getLocalActivitySig() {
    let fileCount = 0;
    let totalBytes = 0;
    let maxMtimeMs = 0;
    for (const root of dataRoots) {
      const brainDir = join(root.dir, 'brain');
      if (!existsSync(brainDir)) continue;
      let entries = [];
      try {
        entries = readdirSync(brainDir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const dirent of entries) {
        if (!dirent.isDirectory() || !UUID_RE.test(dirent.name)) continue;
        const transcriptPath = join(brainDir, dirent.name, '.system_generated', 'logs', 'transcript.jsonl');
        try {
          const st = statSync(transcriptPath);
          if (!st.isFile() || st.size === 0) continue;
          fileCount += 1;
          totalBytes += st.size;
          if (st.mtimeMs > maxMtimeMs) maxMtimeMs = st.mtimeMs;
        } catch {}
      }
    }
    return `${fileCount}:${totalBytes}:${Math.round(maxMtimeMs)}`;
  }

  return { scan, getLocalBucketUsage, getLocalActivitySig, loadAllParsedConversations };
}

// ==================== OFFICIAL ANTIGRAVITY QUOTA READER (`agy usage --json`) ====================
const QUOTA_TICK_MS = 30 * 1000;
const UI_ACTIVE_WINDOW_MS = 35 * 1000;
const POLL_PANEL_ACTIVE_MS = 60 * 1000;
const POLL_PANEL_IDLE_MS = 3 * 60 * 1000;
const POLL_BG_ACTIVE_MS = 3 * 60 * 1000;
const POLL_BG_IDLE_MS = 15 * 60 * 1000;
const QUOTA_CLI_TIMEOUT_MS = 18 * 1000;
const MAX_QUOTA_SAMPLES = 40;

export function buildAgySubprocessEnv(baseEnv = process.env) {
  return { ...baseEnv, AGY_CLI_DISABLE_AUTO_UPDATE: 'true' };
}

export function resolveQuietAgyLogPath(dataDir, platform = process.platform) {
  if (platform !== 'win32') return '/dev/null';
  void dataDir;
  return 'NUL';
}

export function shouldRunScheduledQuotaPoll({
  nowMs,
  lastFetchMs,
  lastUiHitMs,
  status,
  hasNewLocalActivity,
} = {}) {
  if (!lastFetchMs) return true;
  const uiOpen = lastUiHitMs > 0 && (nowMs - lastUiHitMs) <= UI_ACTIVE_WINDOW_MS;
  if (status === 'unavailable' || status === 'needs_login') {
    return uiOpen && (nowMs - lastFetchMs) >= POLL_PANEL_ACTIVE_MS;
  }
  const intervalMs = uiOpen
    ? (hasNewLocalActivity ? POLL_PANEL_ACTIVE_MS : POLL_PANEL_IDLE_MS)
    : (hasNewLocalActivity ? POLL_BG_ACTIVE_MS : POLL_BG_IDLE_MS);
  return (nowMs - lastFetchMs) >= intervalMs;
}

function agyCandidates() {
  const list = [];
  if (typeof process.env.AGY_BIN === 'string' && process.env.AGY_BIN.trim()) {
    list.push(process.env.AGY_BIN.trim());
  }
  const home = homedir();
  if (process.platform === 'win32') {
    const localApp = process.env.LOCALAPPDATA || join(home, 'AppData', 'Local');
    list.push(
      join(localApp, 'agy', 'bin', 'agy.exe'),
      join(home, '.local', 'bin', 'agy.exe'),
      join(localApp, 'Programs', 'agy', 'agy.exe'),
      join(localApp, 'Antigravity', 'bin', 'agy.exe'),
      join(home, '.antigravity', 'bin', 'agy.exe'),
      'agy.exe',
      'agy',
    );
  } else {
    list.push(
      join(home, '.local', 'bin', 'agy'),
      '/opt/homebrew/bin/agy',
      '/usr/local/bin/agy',
      join(home, '.antigravity', 'bin', 'agy'),
      '/usr/bin/agy',
      'agy',
    );
  }
  return list;
}

export function resolveAgyBinary() {
  for (const candidate of agyCandidates()) {
    if (candidate.includes('/') || candidate.includes('\\')) {
      if (existsSync(candidate)) return candidate;
    } else {
      return candidate;
    }
  }
  return process.platform === 'win32' ? 'agy.exe' : 'agy';
}

export function getOfficialAgyCommands(platform = process.platform) {
  if (platform === 'win32') {
    return {
      platform: 'win32',
      installCmd: 'irm https://antigravity.google/cli/install.ps1 | iex',
      loginCmd: 'agy login',
      installAndLoginCmd: 'irm https://antigravity.google/cli/install.ps1 | iex; $env:Path = "$env:LOCALAPPDATA\\agy\\bin;$env:USERPROFILE\\.local\\bin;$env:Path"; agy login',
    };
  }
  return {
    platform,
    installCmd: 'curl -fsSL https://antigravity.google/cli/install.sh | bash',
    loginCmd: 'agy login',
    installAndLoginCmd: 'curl -fsSL https://antigravity.google/cli/install.sh | bash && export PATH="$HOME/.local/bin:$PATH" && agy login',
  };
}

export function buildWindowsEncodedCommand(psScript) {
  return Buffer.from(String(psScript || ''), 'utf16le').toString('base64');
}

const NOT_LOGGED_IN_RE = /not\s+(logged|signed)\s+in|sign\s+in|agy\s+login|unauthenticated|no\s+credentials|login\s+required/i;

function isNotFoundResult(res) {
  if (!res) return false;
  return res.code === 'ENOENT' || /ENOENT|not found|not recognized/i.test(String(res.error || ''));
}

export function classifyAgyAuthFailure({ notFound = false, statusRes = null, usageRes = null } = {}) {
  if (notFound || isNotFoundResult(statusRes)) {
    return {
      cliInstalled: false,
      authState: 'not_installed',
      status: 'unavailable',
      error: '未检测到官方 agy CLI（安装并登录后可自动同步官方实时额度）',
    };
  }
  const usageText = `${usageRes?.stderr || ''}\n${usageRes?.stdout || ''}\n${usageRes?.error || ''}`;
  const statusNotLoggedIn = Boolean(statusRes && !statusRes.ok && !isNotFoundResult(statusRes));
  if (statusNotLoggedIn || NOT_LOGGED_IN_RE.test(usageText)) {
    return {
      cliInstalled: true,
      authState: 'not_logged_in',
      status: 'needs_login',
      error: '已检测到 agy CLI，但尚未登录（点击「登录 agy CLI」打开浏览器授权）',
    };
  }
  const detail = (usageRes?.stderr || usageRes?.error || '返回格式异常').trim().slice(0, 140);
  return {
    cliInstalled: true,
    authState: statusRes?.ok ? 'logged_in' : 'unknown',
    status: 'error',
    error: `官方额度读取失败：${detail}`,
  };
}

function defaultQuotaDataDir() {
  if (typeof process.env.ANTIGRAVITY_EXECUTABLE_DATA_DIR === 'string' && process.env.ANTIGRAVITY_EXECUTABLE_DATA_DIR.trim()) {
    return process.env.ANTIGRAVITY_EXECUTABLE_DATA_DIR.trim();
  }
  return join(homedir(), '.gemini', 'antigravity', 'sidecar_data', 'local-usage-monitor', 'monitor', 'data');
}

function execSubprocessAsync(cmd, args, { timeoutMs = QUOTA_CLI_TIMEOUT_MS, env = process.env } = {}) {
  return new Promise((resolvePromise) => {
    try {
      execFile(cmd, args, {
        encoding: 'utf8',
        timeout: timeoutMs,
        maxBuffer: 2 * 1024 * 1024,
        windowsHide: true,
        env,
      }, (err, stdout, stderr) => {
        resolvePromise({
          ok: !err,
          code: err?.code || null,
          stdout: String(stdout || ''),
          stderr: String(stderr || ''),
          error: err ? err.message : '',
        });
      });
    } catch (syncErr) {
      resolvePromise({
        ok: false,
        code: syncErr?.code || 'SYNC_ERR',
        stdout: '',
        stderr: '',
        error: syncErr?.message || String(syncErr),
      });
    }
  });
}

async function execAgyCliAsync(bin, subArgs, { timeoutMs = QUOTA_CLI_TIMEOUT_MS, dataDir = null } = {}) {
  const env = buildAgySubprocessEnv();
  const logPath = resolveQuietAgyLogPath(dataDir);
  const res = await execSubprocessAsync(bin, ['--log-file', logPath, ...subArgs], { timeoutMs, env });
  if (!res.ok && /(?:flag provided but not defined|unknown flag).*log-file/i.test(`${res.stderr}\n${res.error}`)) {
    return execSubprocessAsync(bin, subArgs, { timeoutMs, env });
  }
  return res;
}

function inferQuotaGroupId(groupName, bucketId) {
  const g = String(groupName || '').toLowerCase();
  const b = String(bucketId || '').toLowerCase();
  if (b.startsWith('gemini') || g.includes('gemini')) return 'gemini';
  if (b.startsWith('3p') || g.includes('claude') || g.includes('gpt') || g.includes('third')) return '3p';
  return 'other';
}

function localizedQuotaGroupName(groupId, rawName) {
  if (groupId === 'gemini') return 'Gemini 模型组';
  if (groupId === '3p') return 'Claude & GPT 模型组';
  return rawName || '其他模型组';
}

export function parseAgyUsageJson(rawStdout) {
  const text = String(rawStdout || '').trim();
  if (!text) return null;
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    const anchor = text.indexOf('{"command"');
    const candidates = [];
    if (anchor >= 0) candidates.push(text.slice(anchor));
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (trimmed.startsWith('{') && trimmed.includes('"command"')) candidates.push(trimmed);
    }
    for (const cand of candidates) {
      try {
        const j = JSON.parse(cand);
        if (j?.command?.data) { parsed = j; break; }
      } catch {}
    }
    if (!parsed) return null;
  }
  const data = parsed?.command?.data;
  if (!data || !Array.isArray(data.groups)) return null;

  const groups = [];
  const buckets = [];
  for (const rawGroup of data.groups) {
    const rawBuckets = Array.isArray(rawGroup.buckets) ? rawGroup.buckets : [];
    const groupId = inferQuotaGroupId(rawGroup.name, rawBuckets[0]?.id || '');
    const groupTitle = localizedQuotaGroupName(groupId, rawGroup.name);
    const groupBuckets = [];
    for (const rawB of rawBuckets) {
      const id = String(rawB.id || `${groupId}-${rawB.window || 'unknown'}`);
      const window = rawB.window === '5h' ? '5h' : (rawB.window === 'weekly' ? 'weekly' : String(rawB.window || ''));
      const windowMs = window === '5h' ? FIVE_HOURS_MS : (window === 'weekly' ? SEVEN_DAYS_MS : 0);
      const rawRem = Number(rawB.remaining_fraction);
      const remainingFraction = Number.isFinite(rawRem) ? Math.max(0, Math.min(1, rawRem)) : 1;
      const usedFraction = Math.max(0, Math.min(1, 1 - remainingFraction));
      const resetTime = typeof rawB.reset_time === 'string' ? rawB.reset_time : '';
      const resetTimeMs = resetTime ? Date.parse(resetTime) : 0;
      const validResetMs = Number.isFinite(resetTimeMs) && resetTimeMs > 0 ? resetTimeMs : 0;
      const cycleStartMs = validResetMs > 0 && windowMs > 0 ? validResetMs - windowMs : 0;
      const bucket = {
        id,
        groupId,
        groupName: groupTitle,
        rawGroupName: String(rawGroup.name || ''),
        name: String(rawB.name || ''),
        description: String(rawB.description || ''),
        window,
        windowMs,
        remainingFraction,
        usedFraction,
        resetTime,
        resetTimeMs: validResetMs,
        cycleStartMs,
      };
      groupBuckets.push(bucket);
      buckets.push(bucket);
    }
    groups.push({
      id: groupId,
      name: groupTitle,
      rawName: String(rawGroup.name || ''),
      description: String(rawGroup.description || ''),
      buckets: groupBuckets,
    });
  }
  return { description: String(data.description || ''), groups, buckets };
}

function medianNum(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function loadQuotaStore(filePath) {
  try {
    if (!existsSync(filePath)) return { prev: {}, samples: {}, ratios: {} };
    const j = JSON.parse(readFileSync(filePath, 'utf8'));
    return {
      prev: j && typeof j.prev === 'object' ? j.prev : {},
      samples: j && typeof j.samples === 'object' ? j.samples : {},
      ratios: j && typeof j.ratios === 'object' ? j.ratios : {},
    };
  } catch {
    return { prev: {}, samples: {}, ratios: {} };
  }
}

function saveQuotaStore(filePath, store) {
  const payload = JSON.stringify(store, null, 2) + '\n';
  const tmp = `${filePath}.${process.pid}.tmp`;
  try {
    mkdirSync(dirname(filePath), { recursive: true });
    writeFileSync(tmp, payload, 'utf8');
    renameSync(tmp, filePath);
  } catch {
    try {
      writeFileSync(filePath, payload, 'utf8');
    } catch {}
  } finally {
    try { rmSync(tmp, { force: true }); } catch {}
  }
}

export function createOfficialQuotaMonitor({
  dataDir = defaultQuotaDataDir(),
  pollIntervalMs = QUOTA_TICK_MS,
  getLocalBucketUsage = null,
  getLocalActivitySig = null,
} = {}) {
  const storePath = join(dataDir, 'quota-samples.json');
  const store = loadQuotaStore(storePath);

  let state = {
    status: 'loading',
    source: 'agy usage --json',
    cliPath: '',
    cliInstalled: null,
    authState: 'unknown',
    platform: process.platform,
    loginFlow: { active: false, mode: '', startedAtMs: 0, message: '', authUrl: '', error: '' },
    fetchedAtMs: 0,
    refreshing: false,
    error: '',
    description: '',
    groups: [],
    buckets: [],
  };
  let inFlight = null;
  let timer = null;
  let activeLoginProc = null;
  let activeLoginTimer = null;
  let lastAttemptMs = 0;
  let lastUiHitMs = 0;
  let lastActivitySigAtFetch = '';

  function safeGetActivitySig() {
    if (typeof getLocalActivitySig !== 'function') return '';
    try { return String(getLocalActivitySig() || ''); } catch { return ''; }
  }

  function emptyLoginFlow(overrides = {}) {
    return { active: false, mode: '', startedAtMs: 0, message: '', authUrl: '', error: '', ...overrides };
  }

  function recordObservations(parsed, nowMs) {
    if (typeof getLocalBucketUsage !== 'function' || !parsed?.buckets?.length) return;
    let changed = false;
    const deltasByGroup = {};
    const cachedConvs = typeof getLocalBucketUsage.loadAll === 'function'
      ? getLocalBucketUsage.loadAll()
      : null;
    const minSampleTs = nowMs - QUOTA_SAMPLE_TTL_MS;
    for (const b of parsed.buckets) {
      if (!b.cycleStartMs || !b.resetTimeMs) continue;
      let local;
      try { local = getLocalBucketUsage(b.groupId, b.cycleStartMs, b.resetTimeMs, cachedConvs); } catch { continue; }
      if (!local) continue;

      if (Array.isArray(store.samples[b.id])) {
        const fresh = store.samples[b.id].filter((s) => Number(s?.ts) >= minSampleTs);
        if (fresh.length !== store.samples[b.id].length) {
          store.samples[b.id] = fresh;
          changed = true;
        }
      }

      const prev = store.prev[b.id];
      const minDeltaUsed = b.window === 'weekly' ? 0.00002 : 0.00008;
      const sameCycle = prev && Math.abs(prev.resetTimeMs - b.resetTimeMs) <= RESET_TIME_TOLERANCE_MS;
      if (sameCycle) {
        const dUsed = b.usedFraction - prev.usedFraction;
        const dTokens = local.totalTokens - prev.localTokens;
        const dCost = local.estCostUsd - prev.localCostUsd;
        if (dUsed >= minDeltaUsed) {
          if (!deltasByGroup[b.groupId]) deltasByGroup[b.groupId] = {};
          deltasByGroup[b.groupId][b.window] = dUsed;
        }
        if (dUsed >= minDeltaUsed && dCost >= 0.005 && dTokens >= 2000) {
          const impliedFullCostUsd = dCost / dUsed;
          const impliedFullTokens = dTokens / dUsed;
          if (impliedFullCostUsd >= 1 && impliedFullCostUsd <= 50000 && impliedFullTokens >= 50000) {
            if (!Array.isArray(store.samples[b.id])) store.samples[b.id] = [];
            store.samples[b.id].push({
              ts: nowMs, dUsed, dTokens, dCost,
              impliedFullTokens: Math.round(impliedFullTokens),
              impliedFullCostUsd,
            });
            if (store.samples[b.id].length > MAX_QUOTA_SAMPLES) {
              store.samples[b.id] = store.samples[b.id].slice(-MAX_QUOTA_SAMPLES);
            }
            changed = true;
          }
        }
      }
      if (!sameCycle || Math.abs(b.usedFraction - prev.usedFraction) >= 1e-6 || local.totalTokens !== prev.localTokens) {
        store.prev[b.id] = {
          ts: nowMs, resetTimeMs: b.resetTimeMs, usedFraction: b.usedFraction,
          localTokens: local.totalTokens, localCostUsd: local.estCostUsd,
        };
        changed = true;
      }
    }

    for (const [groupId, d] of Object.entries(deltasByGroup)) {
      if (d['5h'] >= 0.00008 && d.weekly >= 0.00002) {
        const ratio = d['5h'] / d.weekly;
        if (ratio >= 1.2 && ratio <= 40) {
          if (!Array.isArray(store.ratios[groupId])) store.ratios[groupId] = [];
          store.ratios[groupId].push({ ts: nowMs, ratio });
          if (store.ratios[groupId].length > 25) store.ratios[groupId] = store.ratios[groupId].slice(-25);
          changed = true;
        }
      }
    }
    if (changed) saveQuotaStore(storePath, store);
  }

  function buildCalibrationSummary() {
    const byBucket = {};
    for (const [id, list] of Object.entries(store.samples)) {
      if (!Array.isArray(list) || !list.length) continue;
      byBucket[id] = {
        sampleCount: list.length,
        observedUsedFrac: list.reduce((s, x) => s + x.dUsed, 0),
        medianFullTokens: Math.round(medianNum(list.map((s) => s.impliedFullTokens))),
        medianFullCostUsd: medianNum(list.map((s) => s.impliedFullCostUsd)),
        lastSampleTs: list[list.length - 1].ts,
      };
    }
    const weeklyTo5hRatio = {};
    for (const [groupId, list] of Object.entries(store.ratios)) {
      if (!Array.isArray(list) || !list.length) continue;
      weeklyTo5hRatio[groupId] = { ratio: medianNum(list.map((x) => x.ratio)), sampleCount: list.length };
    }
    return { byBucket, weeklyTo5hRatio };
  }

  async function refresh({ force = false } = {}) {
    if (inFlight) return inFlight;
    const nowMs = Date.now();
    if (!force && state.status === 'ok' && nowMs - state.fetchedAtMs < 8000) return getSnapshot();
    const sigBefore = safeGetActivitySig();
    lastAttemptMs = nowMs;
    state.refreshing = true;
    inFlight = (async () => {
      try {
        const bin = resolveAgyBinary();
        state.cliPath = bin;
        const res = await execAgyCliAsync(bin, ['usage', '--json'], { timeoutMs: QUOTA_CLI_TIMEOUT_MS, dataDir });
        const doneMs = Date.now();
        if (!res.ok) {
          const notFound = isNotFoundResult(res);
          const statusRes = notFound ? null : await execAgyCliAsync(bin, ['login', '--status'], { timeoutMs: 6000, dataDir });
          const cls = classifyAgyAuthFailure({ notFound, statusRes, usageRes: res });
          const preserveOk = state.buckets.length > 0 && cls.authState !== 'not_logged_in' && !notFound;
          state = {
            ...state,
            cliInstalled: cls.cliInstalled,
            authState: cls.authState,
            status: preserveOk ? 'ok' : cls.status,
            refreshing: false,
            error: cls.error,
          };
          return getSnapshot();
        }
        const parsed = parseAgyUsageJson(res.stdout);
        if (!parsed) {
          const statusRes = await execAgyCliAsync(bin, ['login', '--status'], { timeoutMs: 6000, dataDir });
          const cls = classifyAgyAuthFailure({ notFound: false, statusRes, usageRes: res });
          const fallbackErr = cls.authState === 'not_logged_in'
            ? cls.error
            : 'agy usage --json 返回格式异常（请确认已执行 agy login）';
          const preserveOk = state.buckets.length > 0 && cls.authState !== 'not_logged_in';
          state = {
            ...state,
            cliInstalled: cls.cliInstalled,
            authState: cls.authState,
            status: preserveOk ? 'ok' : (cls.authState === 'not_logged_in' ? 'needs_login' : 'error'),
            refreshing: false,
            error: fallbackErr,
          };
          return getSnapshot();
        }
        recordObservations(parsed, doneMs);
        const hadFlow = state.loginFlow.active || Boolean(state.loginFlow.mode);
        state = {
          status: 'ok',
          source: 'agy usage --json',
          cliPath: bin,
          cliInstalled: true,
          authState: 'logged_in',
          platform: process.platform,
          loginFlow: hadFlow ? emptyLoginFlow({ message: '已登录并同步官方额度' }) : emptyLoginFlow(),
          fetchedAtMs: doneMs,
          refreshing: false,
          error: '',
          description: parsed.description,
          groups: parsed.groups,
          buckets: parsed.buckets,
        };
        return getSnapshot();
      } catch (err) {
        state = {
          ...state,
          status: state.buckets.length ? 'ok' : 'error',
          refreshing: false,
          error: `官方额度同步异常：${err?.message || String(err)}`.slice(0, 140),
        };
        return getSnapshot();
      } finally {
        lastActivitySigAtFetch = sigBefore;
        state.refreshing = false;
        inFlight = null;
      }
    })();
    return inFlight;
  }

  function getSnapshot() {
    return {
      ...state,
      commands: getOfficialAgyCommands(),
      loginFlow: { ...state.loginFlow },
      calibration: buildCalibrationSummary(),
    };
  }

  function clearLoginChild() {
    if (activeLoginTimer) { clearTimeout(activeLoginTimer); activeLoginTimer = null; }
    if (activeLoginProc) {
      try { activeLoginProc.kill(); } catch {}
      activeLoginProc = null;
    }
  }

  async function getAuthStatus() {
    if (state.status !== 'ok' && !state.loginFlow.active) {
      const bin = resolveAgyBinary();
      state.cliPath = bin;
      const statusRes = await execAgyCliAsync(bin, ['login', '--status'], { timeoutMs: 5000, dataDir });
      if (statusRes.ok) {
        state.cliInstalled = true;
        state.authState = 'logged_in';
        await refresh({ force: true });
      } else if (isNotFoundResult(statusRes)) {
        state.cliInstalled = false;
        state.authState = 'not_installed';
        state.status = 'unavailable';
        state.error = '未检测到官方 agy CLI（安装并登录后可自动同步官方实时额度）';
      } else {
        state.cliInstalled = true;
        state.authState = 'not_logged_in';
        state.status = 'needs_login';
        state.error = '已检测到 agy CLI，但尚未登录（点击「登录 agy CLI」打开浏览器授权）';
      }
    }
    return {
      ok: state.status === 'ok',
      status: state.status,
      cliInstalled: state.cliInstalled,
      authState: state.authState,
      platform: process.platform,
      commands: getOfficialAgyCommands(),
      loginFlow: { ...state.loginFlow },
      error: state.error,
    };
  }

  async function startLogin() {
    const bin = resolveAgyBinary();
    state.cliPath = bin;
    const statusRes = await execAgyCliAsync(bin, ['login', '--status'], { timeoutMs: 5000, dataDir });
    if (statusRes.ok) {
      state.cliInstalled = true;
      state.authState = 'logged_in';
      await refresh({ force: true });
      return {
        ok: true,
        alreadyLoggedIn: true,
        message: '检测到 agy CLI 已登录，已自动刷新官方实时额度',
        quota: getSnapshot(),
      };
    }
    if (isNotFoundResult(statusRes)) {
      state.cliInstalled = false;
      state.authState = 'not_installed';
      state.status = 'unavailable';
      state.error = '未检测到官方 agy CLI（安装并登录后可自动同步官方实时额度）';
      return {
        ok: false,
        code: 'NOT_INSTALLED',
        commands: getOfficialAgyCommands(),
        error: '本机尚未安装官方 agy CLI，请先安装后再登录。',
      };
    }
    state.cliInstalled = true;
    state.authState = 'not_logged_in';
    state.status = 'needs_login';

    if (activeLoginProc) {
      return {
        ok: true,
        pending: true,
        loginFlow: { ...state.loginFlow },
        commands: getOfficialAgyCommands(),
      };
    }

    let outputBuf = '';
    let earlyExitCode = null;
    let settledEarly = false;
    let resolveEarly;
    const earlyPromise = new Promise((r) => { resolveEarly = r; });
    const doneEarly = () => { if (!settledEarly) { settledEarly = true; resolveEarly(); } };
    const earlyTimer = setTimeout(doneEarly, 900);
    earlyTimer.unref?.();

    const extractUrl = () => {
      const m = outputBuf.match(/(https:\/\/[^\s"'<>]+)(?=[\s"'<>])/);
      if (m && m[1] && !state.loginFlow.authUrl) {
        state.loginFlow.authUrl = m[1];
        doneEarly();
      }
    };

    try {
      const child = spawn(bin, ['login'], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, env: buildAgySubprocessEnv() });
      activeLoginProc = child;
      state.loginFlow = emptyLoginFlow({
        active: true,
        mode: 'login',
        startedAtMs: Date.now(),
        message: '已启动官方登录，请在弹出的浏览器中完成 Google 账号授权…',
      });

      const onData = (buf) => {
        const txt = String(buf || '');
        if (outputBuf.length < 4096) outputBuf = (outputBuf + txt).slice(0, 4096);
        extractUrl();
      };
      child.stdout?.on('data', onData);
      child.stderr?.on('data', onData);

      activeLoginTimer = setTimeout(() => {
        if (activeLoginProc === child) {
          clearLoginChild();
          state.loginFlow = emptyLoginFlow({
            error: '登录等待超时，请重试或点击「在终端中登录」完成授权。',
          });
        }
      }, 180 * 1000);
      activeLoginTimer.unref?.();

      child.on('error', (err) => {
        if (activeLoginTimer) { clearTimeout(activeLoginTimer); activeLoginTimer = null; }
        if (activeLoginProc === child) activeLoginProc = null;
        earlyExitCode = -1;
        state.loginFlow = emptyLoginFlow({
          error: `启动 agy login 失败：${err?.message || String(err)}`.slice(0, 140),
        });
        doneEarly();
      });

      child.on('close', (code) => {
        if (activeLoginTimer) { clearTimeout(activeLoginTimer); activeLoginTimer = null; }
        if (activeLoginProc === child) activeLoginProc = null;
        earlyExitCode = code;
        if (code === 0) {
          state.loginFlow = emptyLoginFlow({
            mode: 'login',
            message: '授权完成，正在同步官方实时额度…',
          });
          void refresh({ force: true });
        } else {
          const concise = outputBuf.trim().split(/\r?\n/).filter(Boolean).pop() || '';
          state.loginFlow = emptyLoginFlow({
            error: concise
              ? `登录未完成：${concise.slice(0, 120)}`
              : '登录流程已中断或需要交互终端，可点击「在终端中登录」完成授权。',
          });
        }
        doneEarly();
      });
    } catch (err) {
      clearLoginChild();
      earlyExitCode = -1;
      state.loginFlow = emptyLoginFlow({
        error: `无法启动 agy login：${err?.message || String(err)}`.slice(0, 140),
      });
      doneEarly();
    }

    await earlyPromise;
    clearTimeout(earlyTimer);
    const earlyFailed = !activeLoginProc && earlyExitCode !== null && earlyExitCode !== 0;
    return {
      ok: !earlyFailed,
      pending: Boolean(activeLoginProc),
      earlyExitCode,
      loginFlow: { ...state.loginFlow },
      commands: getOfficialAgyCommands(),
      error: earlyFailed ? state.loginFlow.error : '',
    };
  }

  async function openTerminalHelper(rawAction) {
    const action = rawAction === 'install' ? 'install' : (rawAction === 'login' ? 'login' : '');
    if (!action) return { ok: false, error: '不支持的操作类型' };

    const cmds = getOfficialAgyCommands();
    let launchRes = { ok: false, error: '' };

    if (process.platform === 'darwin') {
      const cmd = action === 'install'
        ? 'curl -fsSL https://antigravity.google/cli/install.sh | bash && export PATH="$HOME/.local/bin:$PATH" && agy login'
        : 'export PATH="$HOME/.local/bin:$PATH"; agy login && agy usage';
      const escaped = cmd.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
      launchRes = await execSubprocessAsync('osascript', [
        '-e', 'tell application "Terminal" to activate',
        '-e', `tell application "Terminal" to do script "${escaped}"`,
      ], { timeoutMs: 6000 });
    } else if (process.platform === 'win32') {
      const psScript = action === 'install'
        ? 'Write-Host "[Agy-Board] 正在安装官方 agy CLI..." -ForegroundColor Cyan; irm https://antigravity.google/cli/install.ps1 | iex; $env:Path = "$env:LOCALAPPDATA\\agy\\bin;$env:USERPROFILE\\.local\\bin;$env:Path"; Write-Host "[Agy-Board] 正在启动官方 agy login..." -ForegroundColor Cyan; agy login; agy usage'
        : '$env:Path = "$env:LOCALAPPDATA\\agy\\bin;$env:USERPROFILE\\.local\\bin;$env:Path"; Write-Host "[Agy-Board] 正在启动官方 agy login..." -ForegroundColor Cyan; agy login; agy usage';
      const encoded = buildWindowsEncodedCommand(psScript);
      launchRes = await execSubprocessAsync('powershell.exe', [
        '-NoProfile',
        '-Command',
        `Start-Process powershell.exe -ArgumentList '-NoExit','-EncodedCommand','${encoded}'`,
      ], { timeoutMs: 6000 });
    } else {
      const bashCmd = action === 'install'
        ? 'curl -fsSL https://antigravity.google/cli/install.sh | bash && export PATH="$HOME/.local/bin:$PATH" && agy login; exec bash'
        : 'export PATH="$HOME/.local/bin:$PATH"; agy login && agy usage; exec bash';
      const terms = [
        ['x-terminal-emulator', ['-e', 'bash', '-lc', bashCmd]],
        ['gnome-terminal', ['--', 'bash', '-lc', bashCmd]],
        ['konsole', ['-e', 'bash', '-lc', bashCmd]],
        ['xfce4-terminal', ['-x', 'bash', '-lc', bashCmd]],
      ];
      let foundTerm = false;
      const pathDirs = String(process.env.PATH || '').split(delimiter).filter(Boolean);
      const findInPath = (name) => pathDirs.some((d) => existsSync(join(d, name)));
      for (const [term, args] of terms) {
        if (findInPath(term)) {
          foundTerm = true;
          try {
            const child = spawn(term, args, { detached: true, stdio: 'ignore' });
            child.on('error', (err) => {
              console.error('[quota] terminal spawn error:', err?.message || err);
            });
            child.unref();
            launchRes = { ok: true, error: '' };
          } catch (err) {
            launchRes = { ok: false, error: err?.message || String(err) };
          }
          break;
        }
      }
      if (!foundTerm) {
        return {
          ok: false,
          manualOnly: true,
          commands: cmds,
          error: '未检测到图形终端，请复制下方命令在终端中执行。',
        };
      }
    }

    if (!launchRes.ok) {
      return {
        ok: false,
        commands: cmds,
        error: `打开系统终端失败（${(launchRes.stderr || launchRes.error || '权限不足').trim().slice(0, 100)}），请点击「复制命令」手动执行。`,
      };
    }

    const msg = action === 'install'
      ? '已打开系统终端执行官方安装与登录，完成后将自动同步…'
      : '已打开系统终端执行 agy login，完成后将自动同步…';
    state.loginFlow = emptyLoginFlow({
      mode: action,
      startedAtMs: Date.now(),
      message: msg,
    });
    return {
      ok: true,
      launched: true,
      action,
      platform: process.platform,
      commands: cmds,
      message: msg,
    };
  }

  function noteUiActivity() {
    const nowMs = Date.now();
    lastUiHitMs = nowMs;
    if (!inFlight && state.status !== 'loading' && (nowMs - lastAttemptMs) >= POLL_PANEL_ACTIVE_MS) {
      if (state.status === 'ok' || state.status === 'error') {
        const curSig = safeGetActivitySig();
        const hasNewLocalActivity = Boolean(curSig && curSig !== lastActivitySigAtFetch);
        if (hasNewLocalActivity || (nowMs - lastAttemptMs) >= POLL_PANEL_IDLE_MS) {
          void refresh({ force: true });
        }
      }
    }
  }

  function start() {
    void refresh({ force: true });
    if (timer) clearInterval(timer);
    const tickMs = Math.max(15000, Math.min(pollIntervalMs || QUOTA_TICK_MS, QUOTA_TICK_MS));
    timer = setInterval(() => {
      if (inFlight) return;
      const curSig = safeGetActivitySig();
      const hasNewLocalActivity = Boolean(curSig && curSig !== lastActivitySigAtFetch);
      if (shouldRunScheduledQuotaPoll({
        nowMs: Date.now(),
        lastFetchMs: lastAttemptMs,
        lastUiHitMs,
        status: state.status,
        hasNewLocalActivity,
      })) {
        void refresh({ force: true });
      }
    }, tickMs);
    timer.unref?.();
  }

  function stop() {
    if (timer) { clearInterval(timer); timer = null; }
    clearLoginChild();
  }

  return { start, stop, refresh, getSnapshot, getAuthStatus, startLogin, openTerminalHelper, noteUiActivity };
}
