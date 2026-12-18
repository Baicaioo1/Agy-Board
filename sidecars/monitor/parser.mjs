/**
 * Read-only local transcript parser for Antigravity local usage monitoring.
 * Reads ONLY `<appDataDir>/brain/<uuid>/.system_generated/logs/transcript.jsonl`.
 * Zero external network calls, zero CDP, zero undocumented RPCs, zero credential access.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_TRANSCRIPT_BYTES = 64 * 1024 * 1024;
const MAX_SERIES_POINTS = 64;
const HEATMAP_DAYS = 28;
const HEATMAP_SLOTS = 6; // 6 x 4-hour blocks per day
const SLOT_LABELS = ['00-04', '04-08', '08-12', '12-16', '16-20', '20-24'];
const SPARKLINE_BUCKETS = 24;

// Public API reference rates (USD per 1M tokens) used strictly for local estimation.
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

function localSlotIndex(ms) {
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return 0;
  return Math.min(HEATMAP_SLOTS - 1, Math.floor(d.getHours() / 4));
}

function startOfLocalDay(ms) {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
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

function toSafeInt(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
}

export function parseTranscriptText(text, conversationId, fileMtimeMs = 0) {
  const lines = String(text || '').split('\n');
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
  const errorTimestamps = [];
  const contextSeries = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (!entry || typeof entry !== 'object') continue;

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
      errorTimestamps.push(validTs || fileMtimeMs);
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

      turns += 1;
      if (status === 'ERROR') errorTurns += 1;
      else if (status === 'CANCELED') canceledTurns += 1;
      else successTurns += 1;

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
        slot: localSlotIndex(evTs),
        model,
        family,
        status,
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
        model,
        status,
        ts: evTs,
        afterCheckpoint: pendingCheckpointFlag,
      });
      pendingCheckpointFlag = false;
    }
  }

  const totalPromptTokens = totalInputTokens + totalCacheReadTokens;
  const cacheHitRate = totalPromptTokens > 0
    ? totalCacheReadTokens / totalPromptTokens
    : 0;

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
    errorTimestamps,
  };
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
  const familyTotals = new Map();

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

      let fam = familyTotals.get(ev.family);
      if (!fam) {
        fam = {
          family: ev.family,
          turns: 0,
          successTurns: 0,
          errorTurns: 0,
          inputTokens: 0,
          cacheReadTokens: 0,
          outputTokens: 0,
          totalTokens: 0,
          estCostUsd: 0,
        };
        familyTotals.set(ev.family, fam);
      }
      fam.turns += 1;
      if (ev.status === 'ERROR') fam.errorTurns += 1;
      else if (ev.status !== 'CANCELED') fam.successTurns += 1;
      fam.inputTokens += ev.inputTokens;
      fam.cacheReadTokens += ev.cacheReadTokens;
      fam.outputTokens += ev.outputTokens;
      fam.totalTokens += ev.totalTokens;
      fam.estCostUsd += ev.estCostUsd;
    }

    for (const errTs of conv.errorTimestamps) {
      if (errTs >= startMs && errTs <= endMs) retryErrors += 1;
    }

    if (convTouched) conversations += 1;
  }

  const promptTokens = inputTokens + cacheReadTokens;
  const totalTokens = promptTokens + outputTokens;
  const cacheHitRate = promptTokens > 0 ? cacheReadTokens / promptTokens : 0;
  const avgCostUsd = turns > 0 ? estCostUsd / turns : 0;

  const models = Array.from(familyTotals.values())
    .map((m) => {
      const pTok = m.inputTokens + m.cacheReadTokens;
      return {
        ...m,
        promptTokens: pTok,
        cacheHitRate: pTok > 0 ? m.cacheReadTokens / pTok : 0,
        tokenShare: totalTokens > 0 ? m.totalTokens / totalTokens : 0,
        costShare: estCostUsd > 0 ? m.estCostUsd / estCostUsd : 0,
        successRate: m.turns > 0 ? (m.turns - m.errorTurns) / m.turns : 1,
      };
    })
    .sort((a, b) => b.totalTokens - a.totalTokens);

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
    models,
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

  // 28 days x 6 four-hour slots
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

  // Daily stacked bar chart (last 14 days from the 28-day list)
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

  // Model health timeline across the same 28 day columns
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

    let earliestMs = currentNow - 7 * 86400 * 1000;
    for (const conv of parsedList) {
      if (conv.firstActivityMs > 0 && conv.firstActivityMs < earliestMs) {
        earliestMs = conv.firstActivityMs;
      }
    }

    const summary = {
      '5h': buildRangeStats(parsedList, currentNow - 5 * 3600 * 1000, currentNow),
      today: buildRangeStats(parsedList, todayStart, currentNow),
      last7d: buildRangeStats(parsedList, todayStart - 6 * 86400 * 1000, currentNow),
      last30d: buildRangeStats(parsedList, todayStart - 29 * 86400 * 1000, currentNow),
      allTime: buildRangeStats(parsedList, earliestMs, currentNow),
    };

    const { heatmap, modelTimeline, daily14 } = buildHeatmapAndTimeline(parsedList, currentNow);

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
      conversations,
      totalTrackedConversations: parsedList.length,
    };
  }

  return { scan };
}
