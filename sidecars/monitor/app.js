(function () {
  'use strict';

  const SVG_NS = 'http://www.w3.org/2000/svg';
  const POLL_MS = 5000;
  const CNY_RATE = 7.20;
  const STORAGE_KEYS = {
    theme: 'lum-obsidian-theme',
    currency: 'lum-currency',
    pool: 'lum-quota-pool',
    alerts: 'lum-quota-alerts-v1',
  };

  // Theme-aware cohesive 8-color instrument palette (cobalt lead, zero violet/red slop)
  const PALETTE = [
    'var(--series-0)', 'var(--series-1)', 'var(--series-2)', 'var(--series-3)',
    'var(--series-4)', 'var(--series-5)', 'var(--series-6)', 'var(--series-7)',
  ];
  const modelColorRegistry = new Map();

  function colorForModel(name) {
    const key = String(name || 'other');
    if (modelColorRegistry.has(key)) return modelColorRegistry.get(key);
    const color = PALETTE[modelColorRegistry.size % PALETTE.length];
    modelColorRegistry.set(key, color);
    return color;
  }
  const ALERT_TIERS = [0, 5, 10, 15, 20, 25];
  const RANGE_LABELS = { '5h': '近 5 小时', today: '今日', last7d: '近 7 天', last30d: '近 30 天', allTime: '累计' };
  const OVERVIEW_MODELS_LIMIT = 4;
  const OVERVIEW_SESSIONS_LIMIT = 5;
  const DONUT_MAX_SLICES = 5;

  let activeTab = 'overview';
  let activeRange = 'allTime';
  let activeSessionsRange = 'allTime';
  let activeModelView = 'exact';
  let modelsExpanded = false;
  let activeHeatMetric = 'tokens';
  let activeBarDays = 14;
  let activePool = 'gemini';
  let activeSort = 'totalTokens';
  let showSubagents = false;
  let searchQuery = '';
  let currency = 'USD';
  let selectedConvId = (window.sidecar && window.sidecar.conversationId) || '';
  let autoRefresh = true;
  let lastData = null;
  let lastSelectSig = '';
  let pollTimer = null;
  let updateHideTimer = null;
  let updating = false;
  let syncingQuota = false;
  let authBusy = false;
  let authPollInFlight = false;
  let authPollTimer = null;
  let authPollDeadline = 0;
  let fetchSeq = 0;
  let inFlightUsage = false;
  let authDismissed = false;
  let alertModalOpen = false;
  let alertCloseTimer = null;
  let alertFocusPool = 'gemini';
  let latestLowItems = [];
  let urlShowAlert = false;
  let urlHideAlert = false;
  let urlAlertApplied = false;

  const $ = (id) => document.getElementById(id);

  function fmtTokens(n) {
    const num = Number(n) || 0;
    if (num >= 1e9) return `${(num / 1e9).toFixed(2)}B`;
    if (num >= 1e6) return `${(num / 1e6).toFixed(2)}M`;
    if (num >= 1e3) return `${(num / 1e3).toFixed(2)}K`;
    return String(Math.round(num));
  }

  function fmtCount(n) {
    const num = Number(n) || 0;
    if (num >= 1e6) return `${(num / 1e6).toFixed(2)}M`;
    if (num >= 1e3) return `${(num / 1e3).toFixed(2)}K`;
    return String(Math.round(num));
  }

  function fmtMoney(usd) {
    const raw = Number(usd) || 0;
    const isCny = currency === 'CNY';
    const val = isCny ? raw * CNY_RATE : raw;
    const sym = isCny ? '¥' : '$';
    if (val >= 0.01) return `${sym}${val.toFixed(2)}`;
    if (val > 0) return `${sym}${val.toFixed(4)}`;
    return `${sym}0.00`;
  }

  function fmtPct(rate) {
    const r = Number(rate) || 0;
    return `${(Math.max(0, Math.min(1, r)) * 100).toFixed(1)}%`;
  }

  function fmtDuration(sec) {
    const s = Number(sec) || 0;
    if (s <= 0) return '0s';
    if (s < 60) return `${s.toFixed(1)}s`;
    const m = Math.floor(s / 60);
    const rem = Math.round(s % 60);
    return `${m}m${String(rem).padStart(2, '0')}s`;
  }

  function fmtCountdown(msLeft, verb = '后重置') {
    if (!msLeft || msLeft <= 0) return '即将重置';
    const totalMin = Math.ceil(msLeft / 60000);
    const d = Math.floor(totalMin / 1440);
    const h = Math.floor((totalMin % 1440) / 60);
    const m = totalMin % 60;
    if (d > 0) return `${d}d ${h}h ${verb}`;
    return h > 0 ? `${h}h ${m}m ${verb}` : `${m}m ${verb}`;
  }

  function fmtShortCycle(startMs, endMs, is5h) {
    if (!startMs || !endMs) return '滚动窗口';
    const a = new Date(startMs);
    const b = new Date(endMs);
    const hm = (d) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    const md = (d) => `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}`;
    return is5h ? `${hm(a)} – ${hm(b)}` : `${md(a)} ${hm(a)} – ${md(b)} ${hm(b)}`;
  }

  function fmtTimeAgo(ms) {
    if (!ms) return '-';
    const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
    if (diffSec < 60) return `${diffSec} 秒前`;
    if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
    if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
    return `${Math.floor(diffSec / 86400)} 天前`;
  }

  function fmtClock(ms) {
    const d = new Date(ms);
    if (Number.isNaN(d.getTime())) return '-';
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
  }

  function fmtDateTimeSec(ms) {
    const d = new Date(ms);
    if (Number.isNaN(d.getTime())) return '-';
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${mm}-${dd} ${fmtClock(ms)}`;
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function svgEl(tag, attrs = {}) {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) {
      node.setAttribute(k, String(v));
    }
    return node;
  }

  function clearNode(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  // Tooltip
  function showTooltip(ev, title, lines) {
    const tt = $('tooltip');
    clearNode(tt);
    tt.appendChild(el('div', 'tt-title', title));
    for (const line of lines) tt.appendChild(el('div', 'tt-line', line));
    tt.classList.remove('hidden');
    positionTooltip(ev);
  }

  function positionTooltip(ev) {
    const tt = $('tooltip');
    if (tt.classList.contains('hidden')) return;
    const pad = 10;
    const rect = tt.getBoundingClientRect();
    let x = ev.clientX + 12;
    let y = ev.clientY - rect.height - 8;
    if (x + rect.width + pad > window.innerWidth) x = Math.max(pad, ev.clientX - rect.width - 12);
    if (y < pad) y = Math.min(window.innerHeight - rect.height - pad, ev.clientY + 14);
    tt.style.left = `${Math.round(x)}px`;
    tt.style.top = `${Math.round(y)}px`;
  }

  function hideTooltip() {
    $('tooltip').classList.add('hidden');
  }

  function bindTooltip(node, title, lines) {
    node.addEventListener('mouseenter', (ev) => showTooltip(ev, title, lines));
    node.addEventListener('mousemove', positionTooltip);
    node.addEventListener('mouseleave', hideTooltip);
  }

  function readSavedNumber(key) {
    try {
      const raw = localStorage.getItem(key);
      if (raw === null || raw === '') return null;
      const n = Number(raw);
      return Number.isFinite(n) && n >= 0 && n < 100 ? n : null;
    } catch {
      return null;
    }
  }

  function saveVal(key, val) {
    try {
      if (val === null || val === '') localStorage.removeItem(key);
      else localStorage.setItem(key, String(val));
    } catch {}
  }

  // Theme toggle
  function applyTheme(theme) {
    const mode = theme === 'light' ? 'light' : 'dark';
    const root = document.documentElement;
    root.classList.add('theme-switching');
    root.setAttribute('data-theme', mode);
    void root.offsetHeight;
    requestAnimationFrame(() => root.classList.remove('theme-switching'));
    saveVal(STORAGE_KEYS.theme, mode);
    const btn = $('btn-theme');
    if (btn) {
      clearNode(btn);
      const svg = svgEl('svg', {
        width: 16, height: 16, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', 'stroke-width': 1.5, 'stroke-linecap': 'round', 'stroke-linejoin': 'round',
      });
      if (mode === 'dark') {
        svg.appendChild(svgEl('circle', { cx: 12, cy: 12, r: 4 }));
        for (const d of ['M12 2v2', 'M12 20v2', 'm4.93 4.93 1.41 1.41', 'm17.66 17.66 1.41 1.41', 'M2 12h2', 'M20 12h2', 'm6.34 17.66-1.41 1.41', 'm19.07 4.93-1.41 1.41']) {
          svg.appendChild(svgEl('path', { d }));
        }
        btn.title = '切换为浅色主题';
      } else {
        svg.appendChild(svgEl('path', { d: 'M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z' }));
        btn.title = '切换为暗色主题';
      }
      btn.appendChild(svg);
    }
  }

  function switchTab(tab) {
    activeTab = tab;
    for (const btn of document.querySelectorAll('.nav-tab')) {
      const on = btn.dataset.tab === tab;
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-selected', String(on));
    }
    for (const name of ['overview', 'quota', 'sessions', 'timing']) {
      $(`panel-${name}`).classList.toggle('hidden', name !== tab);
    }
    hideTooltip();
    if (lastData) {
      if (tab === 'overview') renderOverview(lastData);
      else if (tab === 'quota') renderQuotaTab(lastData);
      else if (tab === 'sessions') renderSessionsTab(lastData);
      else if (tab === 'timing') renderTimingTab(lastData);
    }
  }

  // Crisp hairline sparkline with restrained tonal wash
  function renderSparkline(id, values, strokeColor) {
    const box = $(id);
    clearNode(box);
    const arr = Array.isArray(values) && values.length ? values : [0, 0];
    const W = 240;
    const H = 28;
    const maxV = Math.max(1e-9, ...arr);
    const hasData = arr.some((v) => v > 0);
    const gradId = `sg-${id}`;
    const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none', 'aria-hidden': 'true' });

    const defs = svgEl('defs');
    const grad = svgEl('linearGradient', { id: gradId, x1: '0%', y1: '0%', x2: '0%', y2: '100%' });
    grad.appendChild(svgEl('stop', { offset: '0%', style: `stop-color: ${strokeColor}; stop-opacity: 0.14` }));
    grad.appendChild(svgEl('stop', { offset: '100%', style: `stop-color: ${strokeColor}; stop-opacity: 0` }));
    defs.appendChild(grad);
    svg.appendChild(defs);

    // Subtle baseline hairline
    svg.appendChild(svgEl('line', {
      x1: 0, y1: H - 2, x2: W, y2: H - 2,
      stroke: 'var(--chart-grid)', 'stroke-width': 1,
    }));

    const coords = arr.map((v, i) => ({
      x: 1 + ((W - 2) * i) / Math.max(1, arr.length - 1),
      y: hasData ? H - 3 - ((H - 8) * v) / maxV : H - 3,
    }));

    let lineD = `M${coords[0].x.toFixed(1)},${coords[0].y.toFixed(1)}`;
    for (let i = 1; i < coords.length; i += 1) {
      const prev = coords[i - 1];
      const cur = coords[i];
      const cx = (prev.x + cur.x) / 2;
      lineD += ` C${cx.toFixed(1)},${prev.y.toFixed(1)} ${cx.toFixed(1)},${cur.y.toFixed(1)} ${cur.x.toFixed(1)},${cur.y.toFixed(1)}`;
    }

    if (hasData && coords.length >= 2) {
      const areaD = `${lineD} L${coords[coords.length - 1].x.toFixed(1)},${H - 2} L${coords[0].x.toFixed(1)},${H - 2} Z`;
      svg.appendChild(svgEl('path', { d: areaD, fill: `url(#${gradId})` }));
    }

    svg.appendChild(svgEl('path', {
      d: lineD, fill: 'none', stroke: strokeColor, 'stroke-width': 1.5,
      'stroke-linecap': 'round', 'stroke-linejoin': 'round',
    }));
    box.appendChild(svg);
  }

  // ==================== TAB 1: OVERVIEW ====================
  function renderOverview(data) {
    const s = (data.summary && data.summary[activeRange]) || {
      turns: 0, successTurns: 0, errorTurns: 0, retryErrors: 0, conversations: 0,
      inputTokens: 0, cacheReadTokens: 0, promptTokens: 0, outputTokens: 0,
      totalTokens: 0, cacheHitRate: 0, estCostUsd: 0, avgCostUsd: 0,
      sparkline: { requests: [], tokens: [], cost: [] }, models: [], exactModels: [],
    };
    const rLabel = RANGE_LABELS[activeRange] || '累计';
    $('donut-token-range').textContent = rLabel;
    $('donut-cost-range').textContent = rLabel;

    $('kpi-requests').textContent = fmtCount(s.turns);
    $('kpi-success').textContent = `${s.successTurns} 成功`;
    $('kpi-errors').textContent = `${s.errorTurns} 错误`;
    $('kpi-retries').textContent = s.compactionCalls > 0
      ? `${s.retryErrors} 重试异常 · 含 ${s.compactionCalls} 次压缩`
      : `${s.retryErrors} 重试异常`;

    $('kpi-tokens').textContent = fmtTokens(s.totalTokens);
    $('kpi-io').textContent = `${fmtTokens(s.promptTokens)} 输入 / ${fmtTokens(s.outputTokens)} 输出`;
    $('kpi-cache-pct').textContent = fmtPct(s.cacheHitRate);
    $('kpi-cache-raw').textContent = `(${fmtTokens(s.cacheReadTokens)})`;

    $('kpi-cost').textContent = fmtMoney(s.estCostUsd);
    $('kpi-avg-cost').textContent = `单次均价 ${fmtMoney(s.avgCostUsd)}`;
    $('kpi-cost-sub').textContent = `标准 API 费率 · ${s.conversations} 会话`;

    renderSparkline('spark-requests', s.sparkline.requests, 'var(--accent)');
    renderSparkline('spark-tokens', s.sparkline.tokens, 'var(--jade)');
    renderSparkline('spark-cost', s.sparkline.cost, 'var(--gold)');

    // Per-Model Data Table (collapsible) & Compact Top Sessions Preview
    const modelList = activeModelView === 'family' ? (s.models || []) : (s.exactModels || []);
    renderOverviewModelsTable(modelList);
    const rangeConvs = Array.isArray(s.conversationRanks) ? s.conversationRanks : (data.conversations || []);
    renderOverviewSessionsPreview(rangeConvs, rLabel);

    // Dual Donuts (top 4 + aggregated tail when >5 models)
    renderDonut('donut-tokens', modelList, 'tokens');
    renderDonut('donut-cost', modelList, 'cost');

    // 28d Heatmap & Daily Stacked Bars
    renderHeatmap(data.heatmap);
    renderDailyBars(data.daily14 || []);
  }

  function renderOverviewModelsTable(list) {
    const wrap = $('ov-models-table');
    clearNode(wrap);
    const totalCount = list.length;
    const isCollapsible = totalCount > OVERVIEW_MODELS_LIMIT;
    const visible = (isCollapsible && !modelsExpanded) ? list.slice(0, OVERVIEW_MODELS_LIMIT) : list;
    $('ov-model-count').textContent = isCollapsible && !modelsExpanded
      ? `显示前 ${visible.length} / 共 ${totalCount} 个模型`
      : `${totalCount} 个模型`;
    if (!totalCount) {
      wrap.appendChild(el('div', 'empty-note', '当前时间范围内暂无模型消耗'));
      return;
    }
    const maxTok = Math.max(1, list[0].totalTokens || 1);
    visible.forEach((m) => {
      const color = colorForModel(m.name);
      const row = el('div', 'm-row');

      const left = el('div', 'm-name-wrap');
      const nameLine = el('div', 'm-name-line');
      const dot = el('span', 'dot');
      dot.style.background = color;
      nameLine.appendChild(dot);
      nameLine.appendChild(el('span', 'm-name', m.name));
      left.appendChild(nameLine);
      left.appendChild(el('span', 'm-sub tabular', `${m.turns} 轮 · 成功 ${(m.successRate * 100).toFixed(1)}% · 命中 ${fmtPct(m.cacheHitRate)}`));
      row.appendChild(left);

      const mid = el('div', 'm-mid');
      const bar = el('div', 'thin-bar');
      const fill = el('div', 'thin-bar-fill');
      fill.style.width = `${Math.max(2, (m.totalTokens / maxTok) * 100).toFixed(1)}%`;
      fill.style.background = color;
      bar.appendChild(fill);
      mid.appendChild(bar);
      mid.appendChild(el('span', 'm-sub tabular', `入 ${fmtTokens(m.inputTokens)} · 缓 ${fmtTokens(m.cacheReadTokens)} · 出 ${fmtTokens(m.outputTokens)}`));
      row.appendChild(mid);

      const right = el('div', 'm-right tabular');
      right.appendChild(el('span', 'm-tok', fmtTokens(m.totalTokens)));
      right.appendChild(el('span', 'muted', `${fmtMoney(m.estCostUsd)} · ${(m.tokenShare * 100).toFixed(1)}%`));
      row.appendChild(right);

      wrap.appendChild(row);
    });

    if (isCollapsible) {
      const hiddenCount = totalCount - OVERVIEW_MODELS_LIMIT;
      const toggle = el('button', 'collapse-toggle');
      toggle.type = 'button';
      toggle.setAttribute('aria-expanded', String(modelsExpanded));
      toggle.appendChild(el('span', '', modelsExpanded ? '收起其余模型' : `展开其余 ${hiddenCount} 个模型`));
      const ico = svgEl('svg', {
        width: 14, height: 14, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', 'stroke-width': 1.5, 'stroke-linecap': 'round', 'stroke-linejoin': 'round',
        'aria-hidden': 'true',
      });
      ico.appendChild(svgEl('path', { d: modelsExpanded ? 'm18 15-6-6-6 6' : 'm6 9 6 6 6-6' }));
      toggle.appendChild(ico);
      toggle.addEventListener('click', () => {
        modelsExpanded = !modelsExpanded;
        if (lastData) renderOverview(lastData);
      });
      wrap.appendChild(toggle);
    }
  }

  function renderOverviewSessionsPreview(convs, rangeLabel) {
    const wrap = $('ov-rank-list');
    clearNode(wrap);
    const primaries = (convs || []).filter((c) => !c.isSubagent);
    const source = primaries.length ? primaries : (convs || []);
    const sorted = [...source].sort((a, b) => (b.totalTokens || 0) - (a.totalTokens || 0));
    const top = sorted.slice(0, OVERVIEW_SESSIONS_LIMIT);
    $('ov-rank-count').textContent = sorted.length
      ? `${rangeLabel} · 前 ${top.length} / 共 ${sorted.length} 个会话`
      : `${rangeLabel} · 0 个会话`;

    if (!top.length) {
      wrap.appendChild(el('div', 'empty-note', '当前统计周期内暂无会话消耗'));
      return;
    }

    const hostConvId = (window.sidecar && window.sidecar.conversationId) || '';
    const maxTok = Math.max(1, top[0].totalTokens || 1);
    top.forEach((c, idx) => {
      const rank = idx + 1;
      const row = el('button', 'ov-rank-row');
      row.type = 'button';
      row.addEventListener('click', () => {
        selectedConvId = c.conversationId;
        setSessionsRange(activeRange, { render: false });
        switchTab('sessions');
        void fetchAndRender();
      });

      row.appendChild(el('span', rank <= 3 ? `rank-medal m-${rank}` : 'rank-medal', `${rank}`));

      const main = el('div', 'ov-rank-main');
      const topLine = el('div', 'rank-top');
      if (c.conversationId === hostConvId) topLine.appendChild(el('span', 'tag tag-ok', '当前'));
      const titleEl = el('span', 'rank-title', c.title);
      titleEl.title = c.title;
      topLine.appendChild(titleEl);
      main.appendChild(topLine);

      const bar = el('div', 'thin-bar');
      const fill = el('div', 'thin-bar-fill');
      fill.style.width = `${Math.max(2, ((c.totalTokens || 0) / maxTok) * 100).toFixed(1)}%`;
      fill.style.background = 'var(--accent)';
      bar.appendChild(fill);
      main.appendChild(bar);

      main.appendChild(el('div', 'ov-rank-sub tabular', `${c.latestModel} · ${c.turns} 轮 · 命中 ${fmtPct(c.cacheHitRate)}`));
      row.appendChild(main);

      const right = el('div', 'm-right tabular');
      right.appendChild(el('span', 'm-tok', fmtTokens(c.totalTokens)));
      right.appendChild(el('span', 'muted', `${fmtMoney(c.estCostUsd)} · ${fmtPct(c.tokenShareAll)}`));
      row.appendChild(right);

      wrap.appendChild(row);
    });
  }

  function renderDonut(containerId, models, metric) {
    const wrap = $(containerId);
    clearNode(wrap);
    if (!Array.isArray(models) || !models.length) {
      wrap.appendChild(el('div', 'empty-note', '暂无数据'));
      return;
    }
    const total = models.reduce((sum, m) => sum + (metric === 'cost' ? m.estCostUsd : m.totalTokens), 0);
    if (total <= 0) {
      wrap.appendChild(el('div', 'empty-note', '暂无数据'));
      return;
    }
    const rawSorted = [...models].sort((a, b) => (metric === 'cost' ? b.estCostUsd - a.estCostUsd : b.totalTokens - a.totalTokens));
    let sorted = rawSorted;
    if (rawSorted.length > DONUT_MAX_SLICES) {
      const head = rawSorted.slice(0, DONUT_MAX_SLICES - 1);
      const tail = rawSorted.slice(DONUT_MAX_SLICES - 1);
      const tailTok = tail.reduce((s, m) => s + (m.totalTokens || 0), 0);
      const tailCost = tail.reduce((s, m) => s + (m.estCostUsd || 0), 0);
      const tailTurns = tail.reduce((s, m) => s + (m.turns || 0), 0);
      const tailPrompt = tail.reduce((s, m) => s + (m.inputTokens || 0) + (m.cacheReadTokens || 0), 0);
      const tailCache = tail.reduce((s, m) => s + (m.cacheReadTokens || 0), 0);
      const allTok = Math.max(1, rawSorted.reduce((s, m) => s + (m.totalTokens || 0), 0));
      const allCost = Math.max(1e-9, rawSorted.reduce((s, m) => s + (m.estCostUsd || 0), 0));
      sorted = [
        ...head,
        {
          name: `其他 (${tail.length} 个模型)`,
          isOtherBucket: true,
          totalTokens: tailTok,
          estCostUsd: tailCost,
          turns: tailTurns,
          tokenShare: tailTok / allTok,
          costShare: tailCost / allCost,
          cacheHitRate: tailPrompt > 0 ? tailCache / tailPrompt : 0,
        },
      ];
    }
    const size = 116;
    const cx = size / 2;
    const cy = size / 2;
    const r = 45;
    const strokeW = 9;
    const circ = 2 * Math.PI * r;

    const svgWrap = el('div', 'donut-svg-wrap');
    const svg = svgEl('svg', { viewBox: `0 0 ${size} ${size}`, role: 'img' });
    svg.appendChild(svgEl('circle', { cx, cy, r, fill: 'none', stroke: 'var(--heat-0)', 'stroke-width': strokeW }));

    let offset = 0;
    const gapLen = sorted.length > 1 ? 2.4 : 0;
    const legend = el('div', 'donut-legend');

    sorted.forEach((m) => {
      const val = metric === 'cost' ? m.estCostUsd : m.totalTokens;
      const frac = val / total;
      const color = m.isOtherBucket ? 'var(--fg-muted)' : colorForModel(m.name);
      const segLen = Math.max(0, frac * circ - gapLen);

      if (segLen > 0) {
        const seg = svgEl('circle', {
          cx, cy, r, fill: 'none', stroke: color, 'stroke-width': strokeW,
          'stroke-dasharray': `${segLen.toFixed(2)} ${(circ - segLen).toFixed(2)}`,
          'stroke-dashoffset': (-offset).toFixed(2),
          transform: `rotate(-90 ${cx} ${cy})`,
          class: 'svg-hit',
        });
        bindTooltip(seg, m.name, [
          `Token：${fmtTokens(m.totalTokens)} (${(m.tokenShare * 100).toFixed(1)}%)`,
          `预估费用：${fmtMoney(m.estCostUsd)} (${(m.costShare * 100).toFixed(1)}%)`,
          `调用 ${m.turns} 轮 · 缓存命中 ${fmtPct(m.cacheHitRate)}`,
        ]);
        svg.appendChild(seg);
      }
      offset += frac * circ;

      const row = el('div', 'legend-row');
      const dot = el('span', 'dot');
      dot.style.background = color;
      row.appendChild(dot);
      row.appendChild(el('span', 'legend-name', m.name));
      row.appendChild(el('span', 'legend-val tabular', metric === 'cost' ? fmtMoney(m.estCostUsd) : fmtTokens(m.totalTokens)));
      row.appendChild(el('span', 'legend-pct tabular', `${(frac * 100).toFixed(1)}%`));
      legend.appendChild(row);
    });

    const cVal = svgEl('text', {
      x: cx, y: cy + 1, 'text-anchor': 'middle', 'font-size': 14, 'font-weight': 600,
      'font-family': 'var(--font-mono)', fill: 'var(--fg)',
    });
    cVal.textContent = metric === 'cost' ? fmtMoney(total) : fmtTokens(total);
    svg.appendChild(cVal);

    const cLbl = svgEl('text', { x: cx, y: cy + 16, 'text-anchor': 'middle', 'font-size': 11, fill: 'var(--fg-muted)' });
    cLbl.textContent = metric === 'cost' ? `预估 (${currency})` : 'Token';
    svg.appendChild(cLbl);

    svgWrap.appendChild(svg);
    wrap.appendChild(svgWrap);
    wrap.appendChild(legend);
  }

  function heatLevel(val, maxVal) {
    if (!val || val <= 0 || !maxVal) return 0;
    const ratio = val / maxVal;
    if (ratio >= 0.72) return 4;
    if (ratio >= 0.42) return 3;
    if (ratio >= 0.18) return 2;
    return 1;
  }

  function renderHeatmap(heatmap) {
    const box = $('heatmap-box');
    clearNode(box);
    if (!heatmap || !heatmap.cells?.length) {
      box.appendChild(el('div', 'empty-note', '暂无热力图数据'));
      return;
    }
    const rows = heatmap.cells.length;
    const cols = heatmap.days.length;
    const maxVal = activeHeatMetric === 'requests'
      ? heatmap.maxRequests
      : (activeHeatMetric === 'cost' ? heatmap.maxCost : heatmap.maxTokens);
    const colors = ['var(--heat-0)', 'var(--heat-1)', 'var(--heat-2)', 'var(--heat-3)', 'var(--heat-4)'];
    const timeLabels = ['00–04时', '04–08时', '08–12时', '12–16时', '16–20时', '20–24时'];

    const gridWrap = el('div', 'hm-grid-wrap');
    for (let r = 0; r < rows; r += 1) {
      gridWrap.appendChild(el('span', 'hm-time-lbl tabular', timeLabels[r] || `${heatmap.slotLabels[r]}时`));
      const rowEl = el('div', 'hm-cells-row');
      for (let c = 0; c < cols; c += 1) {
        const cell = heatmap.cells[r][c];
        const val = activeHeatMetric === 'requests' ? cell.requests : (activeHeatMetric === 'cost' ? cell.estCostUsd : cell.tokens);
        const sq = el('div', 'hm-cell');
        sq.style.background = colors[heatLevel(val, maxVal)];
        bindTooltip(sq, `${cell.date} · ${timeLabels[r] || `${cell.slotLabel}时`}`, [
          `Token: ${fmtTokens(cell.tokens)}`,
          `请求: ${cell.requests} 轮 · 预估 ${fmtMoney(cell.estCostUsd)}`,
        ]);
        rowEl.appendChild(sq);
      }
      gridWrap.appendChild(rowEl);
    }
    box.appendChild(gridWrap);

    // Crisp fixed-size date axis underneath
    const datesRow = el('div', 'hm-dates-row');
    datesRow.appendChild(el('span', 'hm-axis-tag', '时段'));
    const datesAxis = el('div', 'hm-dates-axis tabular');
    for (const idx of [0, 6, 13, 20, cols - 1]) {
      const label = idx === cols - 1 ? '今日' : heatmap.days[idx].short;
      datesAxis.appendChild(el('span', '', label));
    }
    datesRow.appendChild(datesAxis);
    box.appendChild(datesRow);
  }

  function renderDailyBars(daily14) {
    const box = $('daily-bar-box');
    clearNode(box);
    const slice = daily14.slice(-activeBarDays);
    if (!slice.length) {
      box.appendChild(el('div', 'empty-note', '暂无每日数据'));
      return;
    }
    const W = 680;
    const H = 128;
    const padL = 56;
    const padR = 10;
    const padT = 14;
    const padB = 24;
    const innerW = W - padL - padR;
    const innerH = H - padT - padB;
    const maxTok = Math.max(1000, ...slice.map((d) => d.totalTokens || 0));
    const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img' });

    for (const frac of [0, 0.5, 1]) {
      const y = padT + innerH * (1 - frac);
      svg.appendChild(svgEl('line', { x1: padL, y1: y, x2: W - padR, y2: y, stroke: 'var(--chart-grid)', 'stroke-width': 1 }));
      const lbl = svgEl('text', {
        x: padL - 8, y: y + 4, 'text-anchor': 'end', 'font-size': 11,
        'font-family': 'var(--font-mono)', fill: 'var(--fg-muted)',
      });
      lbl.textContent = fmtTokens(maxTok * frac);
      svg.appendChild(lbl);
    }

    const slotW = innerW / slice.length;
    const barW = Math.min(22, slotW * 0.50);

    slice.forEach((d, idx) => {
      const cx = padL + slotW * idx + slotW / 2;
      const x = cx - barW / 2;
      const total = d.totalTokens || 0;
      const g = svgEl('g', { class: 'svg-hit' });

      if (total > 0) {
        const totalH = Math.max(3, (total / maxTok) * innerH);
        const hOut = (d.outputTokens / total) * totalH;
        const hCache = (d.cacheReadTokens / total) * totalH;
        const hIn = Math.max(0, totalH - hOut - hCache);
        let curY = padT + innerH;
        if (hCache > 0.4) { curY -= hCache; g.appendChild(svgEl('rect', { x, y: curY, width: barW, height: hCache, rx: 1.5, fill: 'var(--jade)', opacity: 0.88 })); }
        if (hIn > 0.4) { curY -= hIn; g.appendChild(svgEl('rect', { x, y: curY, width: barW, height: hIn, rx: 1.5, fill: 'var(--accent)', opacity: 0.94 })); }
        if (hOut > 0.4) { curY -= hOut; g.appendChild(svgEl('rect', { x, y: curY, width: barW, height: hOut, rx: 1.5, fill: 'var(--gold)', opacity: 0.96 })); }
      } else {
        g.appendChild(svgEl('rect', { x, y: padT + innerH - 2, width: barW, height: 2, rx: 1, fill: 'var(--heat-0)' }));
      }
      g.appendChild(svgEl('rect', { x: padL + slotW * idx, y: padT, width: slotW, height: innerH, fill: 'transparent' }));
      bindTooltip(g, `${d.date} 每日用量`, [
        `总计：${fmtTokens(total)} (${d.turns} 轮)`,
        `新入 ${fmtTokens(d.inputTokens)} · 缓存 ${fmtTokens(d.cacheReadTokens)} · 输出 ${fmtTokens(d.outputTokens)}`,
        `预估费用：${fmtMoney(d.estCostUsd)}`,
      ]);
      svg.appendChild(g);

      const isToday = idx === slice.length - 1;
      const lbl = svgEl('text', {
        x: cx, y: H - 6, 'text-anchor': 'middle', 'font-size': 11,
        'font-family': isToday ? 'var(--font-ui)' : 'var(--font-mono)',
        fill: isToday ? 'var(--fg)' : 'var(--fg-muted)',
      });
      lbl.textContent = isToday ? '今日' : d.short;
      svg.appendChild(lbl);
    });
    box.appendChild(svg);
  }

  // ==================== TAB 2: QUOTA WINDOWS (5h & Weekly) ====================
  function renderQuotaRing(containerId, usedPct, caption, color) {
    const wrap = $(containerId);
    clearNode(wrap);
    const pct = Math.max(0, Math.min(100, Number(usedPct) || 0));
    const size = 100;
    const cx = size / 2;
    const cy = size / 2;
    const r = 40;
    const strokeW = 8;
    const circ = 2 * Math.PI * r;
    const dash = (pct / 100) * circ;

    const svg = svgEl('svg', { viewBox: `0 0 ${size} ${size}`, role: 'img' });
    svg.appendChild(svgEl('circle', { cx, cy, r, fill: 'none', stroke: 'var(--heat-0)', 'stroke-width': strokeW }));
    if (dash > 0) {
      svg.appendChild(svgEl('circle', {
        cx, cy, r, fill: 'none', stroke: color, 'stroke-width': strokeW,
        'stroke-linecap': 'round',
        'stroke-dasharray': `${dash.toFixed(1)} ${(circ - dash).toFixed(1)}`,
        transform: `rotate(-90 ${cx} ${cy})`,
      }));
    }
    const tVal = svgEl('text', {
      x: cx, y: cy + 2, 'text-anchor': 'middle', 'font-size': 16, 'font-weight': 600,
      'font-family': 'var(--font-mono)', fill: 'var(--fg)',
    });
    tVal.textContent = `${pct.toFixed(0)}%`;
    svg.appendChild(tVal);
    const tCap = svgEl('text', { x: cx, y: cy + 17, 'text-anchor': 'middle', 'font-size': 11, fill: 'var(--fg-muted)' });
    tCap.textContent = caption;
    svg.appendChild(tCap);
    wrap.appendChild(svg);
  }

  function renderSimpleDarkBars(containerId, items, labelKey, valueKey, color, tooltipFn) {
    const box = $(containerId);
    clearNode(box);
    if (!items.length) {
      box.appendChild(el('div', 'empty-note', '窗口内暂无数据'));
      return;
    }
    const W = 400;
    const H = 92;
    const padL = 8;
    const padR = 8;
    const padT = 8;
    const padB = 22;
    const innerW = W - padL - padR;
    const innerH = H - padT - padB;
    const maxV = Math.max(1, ...items.map((x) => x[valueKey] || 0));
    const slotW = innerW / items.length;
    const barW = Math.min(20, Math.max(6, slotW * 0.62));
    const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img' });

    svg.appendChild(svgEl('line', { x1: padL, y1: padT + innerH, x2: W - padR, y2: padT + innerH, stroke: 'var(--chart-grid)', 'stroke-width': 1 }));

    const labelStep = items.length > 10 ? 5 : 1;
    items.forEach((item, i) => {
      const cx = padL + slotW * i + slotW / 2;
      const val = item[valueKey] || 0;
      const h = val > 0 ? Math.max(3, (val / maxV) * innerH) : 2;
      const g = svgEl('g', { class: 'svg-hit' });
      g.appendChild(svgEl('rect', {
        x: cx - barW / 2, y: padT + innerH - h, width: barW, height: h, rx: 2,
        fill: val > 0 ? color : 'var(--heat-0)',
        opacity: val > 0 ? 0.88 : 1,
      }));
      g.appendChild(svgEl('rect', { x: padL + slotW * i, y: padT, width: slotW, height: innerH, fill: 'transparent' }));
      const tip = tooltipFn(item);
      bindTooltip(g, tip.title, tip.lines);
      svg.appendChild(g);

      if (i % labelStep === 0 || i === items.length - 1) {
        const t = svgEl('text', {
          x: cx, y: H - 5, 'text-anchor': 'middle', 'font-size': 11,
          'font-family': 'var(--font-mono)', fill: 'var(--fg-muted)',
        });
        t.textContent = item[labelKey];
        svg.appendChild(t);
      }
    });
    box.appendChild(svg);
  }

  function renderCompactModelList(containerId, models) {
    const wrap = $(containerId);
    clearNode(wrap);
    if (!models || !models.length) {
      wrap.appendChild(el('div', 'empty-note', '该窗口内暂无模型调用'));
      return;
    }
    models.slice(0, 6).forEach((m) => {
      const row = el('div', 'c-row');
      const left = el('div', 'c-row-left');
      const dot = el('span', 'dot');
      dot.style.background = colorForModel(m.name);
      left.appendChild(dot);
      left.appendChild(el('span', 'c-row-name', m.name));
      row.appendChild(left);

      const right = el('div', 'c-row-right tabular');
      right.appendChild(el('span', '', fmtTokens(m.totalTokens)));
      right.appendChild(el('span', 'muted', fmtMoney(m.estCostUsd)));
      row.appendChild(right);
      wrap.appendChild(row);
    });
  }

  function quotaToneColor(remPct, fallbackColor) {
    if (remPct <= 10) return 'var(--err-strong)';
    if (remPct <= 25) return 'var(--gold)';
    return fallbackColor;
  }

  function setActivePool(poolId) {
    activePool = poolId === '3p' ? '3p' : 'gemini';
    saveVal(STORAGE_KEYS.pool, activePool);
    for (const btn of document.querySelectorAll('[data-pool]')) {
      const on = btn.getAttribute('data-pool') === activePool;
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-selected', String(on));
    }
    if (lastData) renderQuotaTab(lastData);
  }

  function renderQuotaBucketCard(prefix, bucket, generatedAt, baseColor, is5h) {
    const remPct = bucket.remainingFraction * 100;
    const usedPct = bucket.usedFraction * 100;
    const ringColor = quotaToneColor(remPct, baseColor);
    const local = bucket.local;

    $(`${prefix}-countdown`).textContent = bucket.resetTimeMs
      ? fmtCountdown(bucket.resetTimeMs - generatedAt, '后重置')
      : (usedPct <= 0.05 ? '满额待用' : '暂无重置时间');
    $(`${prefix}-countdown`).className = `tag ${remPct <= 15 ? 'tag-err' : (remPct <= 35 ? 'tag-warn' : 'tag-subtle')} tabular`;
    $(`${prefix}-cycle-span`).textContent = bucket.hasOfficialCycle
      ? fmtShortCycle(bucket.cycleStartMs, bucket.cycleEndMs, is5h)
      : (is5h ? '近 5 小时' : '近 7 天');

    $(`${prefix}-official`).textContent = `剩 ${remPct.toFixed(1)}% / 用 ${usedPct.toFixed(1)}%`;
    $(`${prefix}-used-tok`).textContent = `${fmtTokens(local.totalTokens)} (${fmtMoney(local.estCostUsd)})`;
    $(`${prefix}-in`).textContent = fmtTokens(local.inputTokens);
    $(`${prefix}-cache`).textContent = fmtTokens(local.cacheReadTokens);
    $(`${prefix}-out`).textContent = fmtTokens(local.outputTokens);
    $(`${prefix}-turns`).textContent = String(local.turns);
    $(`${prefix}-peak`).textContent = `历史${is5h ? ' 5h ' : ' 7 天'}峰值 ${fmtTokens(bucket.historicalPeakTokens)} (${fmtMoney(bucket.historicalPeakCostUsd)})`;

    if (bucket.estFullTokens > 0) {
      const isBound = bucket.multiDeviceSuspected && bucket.estMethod === 'direct_cycle';
      $(`${prefix}-est-tok`).textContent = isBound
        ? `≥ ${fmtTokens(bucket.estFullTokens)}`
        : fmtTokens(bucket.estFullTokens);
      $(`${prefix}-est-cost`).textContent = isBound
        ? `≥ ${fmtMoney(bucket.estFullCostUsd)}`
        : fmtMoney(bucket.estFullCostUsd);
      $(`${prefix}-est-tok`).className = `tabular ${isBound ? 'tone-gold' : 'tone-accent'}`;
    } else {
      $(`${prefix}-est-tok`).textContent = bucket.estMethod === 'unused' ? '尚未使用' : '等待校准';
      $(`${prefix}-est-cost`).textContent = '-';
      $(`${prefix}-est-tok`).className = 'tabular muted';
    }
    $(`${prefix}-basis`).textContent = bucket.estNote || '-';

    renderQuotaRing(`${prefix}-ring`, remPct, '官方剩余', ringColor);

    if (is5h) {
      renderSimpleDarkBars(`${prefix}-chart`, bucket.slices || [], 'label', 'tokens', baseColor, (it) => ({
        title: `${it.label}（15 分钟）`,
        lines: [`Token：${fmtTokens(it.tokens)} (${it.turns} 轮)`, `预估：${fmtMoney(it.estCostUsd)}`],
      }));
    } else {
      renderSimpleDarkBars(`${prefix}-chart`, bucket.slices || [], 'label', 'tokens', baseColor, (it) => ({
        title: `${it.label}（周期内日切片）`,
        lines: [`Token：${fmtTokens(it.tokens)} (${it.turns} 轮)`, `预估：${fmtMoney(it.estCostUsd)}`],
      }));
    }
    renderCompactModelList(`${prefix}-models`, local.exactModels || []);
  }

  function renderQuotaTab(data) {
    const q = data.quotaWindows;
    if (!q) return;

    const st = q.officialStatus || { status: 'unavailable' };
    const dot = $('q-sync-dot');
    const titleEl = $('q-sync-title');
    const metaEl = $('q-sync-meta');
    const syncBtn = $('btn-sync-quota');

    if (st.status === 'ok') {
      dot.className = 'dot dot-ok';
      titleEl.textContent = '官方实时额度已自动同步';
      metaEl.textContent = `agy usage · ${st.fetchedAtMs ? fmtClock(st.fetchedAtMs) : '-'}`;
    } else if (st.status === 'loading') {
      dot.className = 'dot dot-blue';
      titleEl.textContent = '正在读取官方实时额度…';
      metaEl.textContent = '首次同步约需 3–5 秒';
    } else if (st.status === 'needs_login' || st.authState === 'not_logged_in') {
      dot.className = 'dot dot-gold';
      titleEl.textContent = 'agy CLI 未登录（已回退本地窗口）';
      metaEl.textContent = st.error || '点击登录 agy CLI 后自动开启官方实时额度';
    } else if (st.status === 'unavailable' || st.authState === 'not_installed') {
      dot.className = 'dot dot-gold';
      titleEl.textContent = '未安装 agy CLI（已回退本地窗口）';
      metaEl.textContent = st.error || '安装并登录官方 agy CLI 后自动同步实时额度';
    } else {
      dot.className = 'dot dot-gold';
      titleEl.textContent = '未连接官方 CLI（已回退本地窗口）';
      metaEl.textContent = st.error || '安装并登录 agy 后自动开启官方实时额度';
    }
    if (syncBtn && !syncingQuota) {
      syncBtn.disabled = Boolean(st.refreshing);
      syncBtn.textContent = st.refreshing ? '同步中…' : '同步官方额度';
    }

    const pools = q.officialPools?.pools || [];
    renderAuthAssistCard(st, pools.length);
    const overviewGrid = $('q-overview-grid');
    clearNode(overviewGrid);

    if (pools.length) {
      $('q-pool-tabs').classList.remove('hidden');
      overviewGrid.classList.remove('hidden');

      const tileItems = [];
      for (const p of pools) {
        const shortName = p.id === 'gemini' ? 'Gemini' : 'Claude / GPT';
        if (p.bucket5h) tileItems.push({ poolId: p.id, title: `${shortName} · 5小时`, bucket: p.bucket5h, color: 'var(--accent)' });
        if (p.bucketWeekly) tileItems.push({ poolId: p.id, title: `${shortName} · 周额度`, bucket: p.bucketWeekly, color: 'var(--jade)' });
      }

      for (const item of tileItems) {
        const remPct = item.bucket.remainingFraction * 100;
        const barColor = quotaToneColor(remPct, item.color);
        const tile = el('button', `surface q-tile${item.poolId === activePool ? ' active' : ''}`);
        tile.type = 'button';
        tile.addEventListener('click', () => setActivePool(item.poolId));

        const top = el('div', 'q-tile-top');
        top.appendChild(el('span', '', item.title));
        top.appendChild(el('span', 'muted tabular', `用 ${(item.bucket.usedFraction * 100).toFixed(1)}%`));
        tile.appendChild(top);

        const val = el('div', 'q-tile-val tabular');
        val.appendChild(el('span', 'q-tile-pct', `${remPct.toFixed(1)}%`));
        val.appendChild(el('span', 'muted', item.bucket.local.totalTokens > 0 ? `本机 ${fmtMoney(item.bucket.local.estCostUsd)}` : '本机 0'));
        tile.appendChild(val);

        const bar = el('div', 'q-tile-bar');
        const fill = el('div', 'q-tile-fill');
        fill.style.width = `${Math.max(2, Math.min(100, remPct)).toFixed(1)}%`;
        fill.style.background = barColor;
        bar.appendChild(fill);
        tile.appendChild(bar);

        const footText = item.bucket.resetTimeMs
          ? fmtCountdown(item.bucket.resetTimeMs - data.generatedAt, '后重置')
          : '满额待用';
        tile.appendChild(el('div', 'q-tile-foot tabular', footText));
        overviewGrid.appendChild(tile);
      }

      const pool = pools.find((p) => p.id === activePool) || pools[0];
      $('q5-title').textContent = `${pool.name} · 5 小时`;
      $('q7-title').textContent = `${pool.name} · 周额度`;
      if (pool.bucket5h) renderQuotaBucketCard('q5', pool.bucket5h, data.generatedAt, 'var(--accent)', true);
      if (pool.bucketWeekly) renderQuotaBucketCard('q7', pool.bucketWeekly, data.generatedAt, 'var(--jade)', false);
      return;
    }

    // Fallback when official agy CLI is unavailable or still initializing
    $('q-pool-tabs').classList.add('hidden');
    overviewGrid.classList.add('hidden');
    const w5 = q.window5h;
    const w7 = q.window7d;
    $('q5-title').textContent = '5 小时本地窗口';
    $('q7-title').textContent = '7 天本地窗口';
    $('q5-countdown').textContent = w5.nextRollOffMs ? fmtCountdown(w5.nextRollOffMs - data.generatedAt, '后回落') : '无活跃消耗';
    $('q7-countdown').textContent = w7.nextRollOffMs ? fmtCountdown(w7.nextRollOffMs - data.generatedAt, '后回落') : '无活跃消耗';
    $('q5-cycle-span').textContent = '近 5 小时滚动';
    $('q7-cycle-span').textContent = '近 7 天滚动';
    $('q5-official').textContent = st.status === 'loading' ? '正在读取官方额度…' : '未连接官方 CLI';
    $('q7-official').textContent = st.status === 'loading' ? '正在读取官方额度…' : '未连接官方 CLI';
    $('q5-used-tok').textContent = `${fmtTokens(w5.totalTokens)} (${fmtMoney(w5.estCostUsd)})`;
    $('q7-used-tok').textContent = `${fmtTokens(w7.totalTokens)} (${fmtMoney(w7.estCostUsd)})`;
    const est5Tok = Math.max(w5.projectedTokens, w5.historicalPeakTokens);
    const est5Cost = Math.max(w5.projectedCostUsd, w5.historicalPeakCostUsd);
    const est7Tok = Math.max(w7.totalTokens, w7.historicalPeakTokens);
    const est7Cost = Math.max(w7.estCostUsd, w7.historicalPeakCostUsd);
    $('q5-est-tok').textContent = est5Tok > 0 ? fmtTokens(est5Tok) : '-';
    $('q5-est-cost').textContent = est5Cost > 0 ? fmtMoney(est5Cost) : '-';
    $('q7-est-tok').textContent = est7Tok > 0 ? fmtTokens(est7Tok) : '-';
    $('q7-est-cost').textContent = est7Cost > 0 ? fmtMoney(est7Cost) : '-';
    $('q5-basis').textContent = '本地滚动窗口速率 / 历史峰值参考';
    $('q7-basis').textContent = '本地 7 天累计 / 历史峰值参考';
    $('q5-in').textContent = fmtTokens(w5.inputTokens);
    $('q5-cache').textContent = fmtTokens(w5.cacheReadTokens);
    $('q5-out').textContent = fmtTokens(w5.outputTokens);
    $('q5-turns').textContent = String(w5.turns);
    $('q7-in').textContent = fmtTokens(w7.inputTokens);
    $('q7-cache').textContent = fmtTokens(w7.cacheReadTokens);
    $('q7-out').textContent = fmtTokens(w7.outputTokens);
    $('q7-turns').textContent = String(w7.turns);
    $('q5-peak').textContent = `历史 5h 峰值 ${fmtTokens(w5.historicalPeakTokens)} (${fmtMoney(w5.historicalPeakCostUsd)})`;
    $('q7-peak').textContent = `历史 7 天峰值 ${fmtTokens(w7.historicalPeakTokens)} (${fmtMoney(w7.historicalPeakCostUsd)})`;
    renderQuotaRing('q5-ring', est5Tok > 0 ? (w5.totalTokens / est5Tok) * 100 : 0, '较峰值', 'var(--accent)');
    renderQuotaRing('q7-ring', est7Tok > 0 ? (w7.totalTokens / est7Tok) * 100 : 0, '较峰值', 'var(--jade)');
    renderSimpleDarkBars('q5-chart', w5.slices || [], 'label', 'tokens', 'var(--accent)', (it) => ({
      title: `${it.label}（15 分钟）`,
      lines: [`Token：${fmtTokens(it.tokens)} (${it.turns} 轮)`, `预估：${fmtMoney(it.estCostUsd)}`],
    }));
    renderSimpleDarkBars('q7-chart', w7.daily || [], 'label', 'tokens', 'var(--jade)', (it) => ({
      title: `${it.label}`,
      lines: [`Token：${fmtTokens(it.tokens)} (${it.turns} 轮)`, `预估：${fmtMoney(it.estCostUsd)}`],
    }));
    renderCompactModelList('q5-models', w5.exactModels || []);
    renderCompactModelList('q7-models', w7.exactModels || []);
  }

  // ==================== TAB 3: SESSIONS & CONTEXT ====================
  function setSessionsRange(rangeKey, { render = true } = {}) {
    activeSessionsRange = RANGE_LABELS[rangeKey] ? rangeKey : 'allTime';
    for (const btn of document.querySelectorAll('[data-sessions-range]')) {
      const on = btn.getAttribute('data-sessions-range') === activeSessionsRange;
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-selected', String(on));
    }
    if (render && lastData) renderSessionsTab(lastData);
  }

  function visibleConversations(data) {
    const all = data.conversations || [];
    if (showSubagents) return all;
    const primaries = all.filter((c) => !c.isSubagent || c.conversationId === data.currentConversationId);
    return primaries.length ? primaries : all;
  }

  function contextHealth(cur) {
    if (!cur) return { label: '无数据', cls: 'tag-subtle' };
    if (cur.currentContextTokens >= 300000 || cur.checkpoints >= 4) return { label: '建议 /compact', cls: 'tag-err' };
    if (cur.currentContextTokens >= 150000 || cur.checkpoints >= 2) return { label: '上下文较高', cls: 'tag-warn' };
    return { label: '上下文健康', cls: 'tag-ok' };
  }

  function renderContextCurve(series) {
    const box = $('ctx-chart');
    clearNode(box);
    if (!Array.isArray(series) || !series.length) {
      box.appendChild(el('div', 'empty-note', '该会话暂无模型调用记录'));
      return;
    }
    const W = 680;
    const H = 114;
    const padL = 60;
    const padR = 12;
    const padT = 10;
    const padB = 22;
    const innerW = W - padL - padR;
    const innerH = H - padT - padB;
    const maxVal = Math.max(1000, ...series.map((p) => p.contextTokens || 0));
    const niceMax = Math.ceil(maxVal / 10000) * 10000;
    const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img' });

    for (const frac of [0, 0.5, 1]) {
      const y = padT + innerH * (1 - frac);
      svg.appendChild(svgEl('line', { x1: padL, y1: y, x2: W - padR, y2: y, stroke: 'var(--chart-grid)', 'stroke-width': 1 }));
      const lbl = svgEl('text', {
        x: padL - 8, y: y + 4, 'text-anchor': 'end', 'font-size': 11,
        'font-family': 'var(--font-mono)', fill: 'var(--fg-muted)',
      });
      lbl.textContent = fmtTokens(niceMax * frac);
      svg.appendChild(lbl);
    }

    const pts = series.map((p, i) => ({
      x: series.length === 1 ? padL + innerW / 2 : padL + (innerW * i) / (series.length - 1),
      y: padT + innerH * (1 - (p.contextTokens || 0) / niceMax),
      p,
    }));

    if (pts.length >= 2) {
      const lineD = pts.map((pt, i) => `${i === 0 ? 'M' : 'L'}${pt.x.toFixed(1)},${pt.y.toFixed(1)}`).join(' ');
      svg.appendChild(svgEl('path', {
        d: lineD, fill: 'none', stroke: 'var(--accent)', 'stroke-width': 1.8,
        'stroke-linejoin': 'round', 'stroke-linecap': 'round',
      }));
    }

    for (const { x, y, p } of pts) {
      const isCp = Boolean(p.afterCheckpoint);
      const dot = svgEl('circle', {
        cx: x.toFixed(1), cy: y.toFixed(1),
        r: isCp ? 4 : (pts.length <= 24 ? 2.6 : 1.9),
        fill: isCp ? 'var(--gold)' : 'var(--accent-ink)',
        class: 'svg-hit',
      });
      bindTooltip(dot, `第 ${p.turn} 轮${isCp ? ' · 压缩后' : ''}`, [
        `模型：${p.model || '-'}`,
        `上下文：${fmtTokens(p.contextTokens)} (新入 ${fmtTokens(p.inputTokens)} / 缓 ${fmtTokens(p.cacheReadTokens)})`,
        `输出：${fmtTokens(p.outputTokens)} · ${fmtMoney(p.estCostUsd)}${p.durationSec ? ` · ${fmtDuration(p.durationSec)}` : ''}`,
      ]);
      svg.appendChild(dot);
    }

    const x1 = svgEl('text', { x: padL, y: H - 5, 'font-size': 11, fill: 'var(--fg-muted)' });
    x1.textContent = `第 ${series[0].turn} 轮`;
    svg.appendChild(x1);
    const x2 = svgEl('text', { x: W - padR, y: H - 5, 'text-anchor': 'end', 'font-size': 11, fill: 'var(--fg-muted)' });
    x2.textContent = `第 ${series[series.length - 1].turn} 轮`;
    svg.appendChild(x2);

    box.appendChild(svg);
  }

  function renderSessionsTab(data) {
    const sel = $('conv-selector');
    const hostConvId = (window.sidecar && window.sidecar.conversationId) || '';
    const list = visibleConversations(data);
    const ordered = [...list].sort((a, b) => {
      if (a.conversationId === hostConvId) return -1;
      if (b.conversationId === hostConvId) return 1;
      return b.totalTokens - a.totalTokens;
    });
    const nextSig = `${showSubagents ? 1 : 0}|` + ordered.map((c) => `${c.conversationId}:${c.title}:${Math.round(c.totalTokens / 1000)}`).join('|');
    if (document.activeElement !== sel && nextSig !== lastSelectSig) {
      lastSelectSig = nextSig;
      clearNode(sel);
      if (!ordered.length) {
        const opt = el('option', '', '暂无可选会话');
        opt.value = '';
        sel.appendChild(opt);
      } else {
        for (const c of ordered) {
          const opt = document.createElement('option');
          opt.value = c.conversationId;
          const prefix = c.conversationId === hostConvId ? '★ ' : (c.isSubagent ? '[子代理] ' : '');
          const shortTitle = c.title.length > 22 ? `${c.title.slice(0, 21)}…` : c.title;
          opt.textContent = `${prefix}${shortTitle} · ${fmtTokens(c.totalTokens)}`;
          sel.appendChild(opt);
        }
      }
    }
    if (document.activeElement !== sel && data.currentConversationId) sel.value = data.currentConversationId;

    $('btn-host-conv').classList.toggle('hidden', !(hostConvId && hostConvId !== data.currentConversationId));
    const canJump = Boolean(data.currentConversationId && window.sidecar?.ui?.toggleConversation);
    $('btn-open-conv').classList.toggle('hidden', !canJump);

    const cur = data.current;
    if (cur) {
      $('conv-heading').textContent = (hostConvId && cur.conversationId === hostConvId) ? '当前窗口会话上下文' : '选中会话上下文';
      $('conv-title-text').textContent = cur.title;
      $('conv-title-text').title = cur.title;
      $('conv-subtitle').textContent = `${cur.latestModel} · ${cur.userPrompts} 次提问 · 最近活跃 ${fmtTimeAgo(cur.lastActivityMs)}`;
      const h = contextHealth(cur);
      $('conv-health-badge').textContent = h.label;
      $('conv-health-badge').className = `tag ${h.cls}`;
      $('c-ctx').textContent = fmtTokens(cur.currentContextTokens);
      $('c-peak').textContent = `峰值 ${fmtTokens(cur.peakContextTokens)}`;
      $('c-total').textContent = fmtTokens(cur.totalTokens);
      $('c-share').textContent = `占累计 ${fmtPct(cur.tokenShareAll)}`;
      $('c-cache-rate').textContent = fmtPct(cur.cacheHitRate);
      $('c-cache-tok').textContent = `缓存 ${fmtTokens(cur.totalCacheReadTokens)}`;
      $('c-cost').textContent = fmtMoney(cur.estCostUsd);
      $('c-cp').textContent = `${cur.checkpoints} 压缩 · ${cur.turns} 轮`;
      renderContextCurve(cur.contextSeries || []);
    } else {
      $('conv-title-text').textContent = '暂无本地会话记录';
      renderContextCurve([]);
    }

    // Ranking list (range-aware)
    const wrap = $('rank-list');
    clearNode(wrap);
    const rangeStats = data.summary && data.summary[activeSessionsRange];
    const rLabel = RANGE_LABELS[activeSessionsRange] || '累计';
    const allTotal = (rangeStats && Array.isArray(rangeStats.conversationRanks))
      ? rangeStats.conversationRanks
      : (data.conversations || []);
    const baseList = showSubagents ? allTotal : allTotal.filter((c) => !c.isSubagent);
    const subCount = allTotal.length - allTotal.filter((c) => !c.isSubagent).length;
    const q = searchQuery.trim().toLowerCase();
    const filtered = q
      ? baseList.filter((c) => c.title.toLowerCase().includes(q) || c.latestModel.toLowerCase().includes(q))
      : baseList;

    const subSuffix = subCount > 0
      ? (showSubagents ? `（含 ${subCount} 子代理）` : `（已隐藏 ${subCount} 子代理）`)
      : '';
    $('rank-count').textContent = q
      ? `${rLabel} · 匹配 ${filtered.length} / ${baseList.length}`
      : `${rLabel} · ${baseList.length} 个${showSubagents ? '会话' : '主会话'}${subSuffix}`;

    if (!filtered.length) {
      wrap.appendChild(el('div', 'empty-note', q ? '没有匹配的会话' : `${rLabel}内暂无会话记录`));
      return;
    }

    const sorted = [...filtered].sort((a, b) => (b[activeSort] || 0) - (a[activeSort] || 0));
    const maxMetric = Math.max(1e-9, sorted[0][activeSort] || 1);

    sorted.slice(0, 35).forEach((c, idx) => {
      const rank = idx + 1;
      const row = el('div', `rank-row${c.conversationId === data.currentConversationId ? ' selected' : ''}`);
      row.addEventListener('click', () => {
        selectedConvId = c.conversationId;
        void fetchAndRender();
      });

      row.appendChild(el('span', rank <= 3 ? `rank-medal m-${rank}` : 'rank-medal', `${rank}`));

      const main = el('div', 'rank-main');
      const top = el('div', 'rank-top');
      if (c.conversationId === hostConvId) top.appendChild(el('span', 'tag tag-ok', '当前'));
      else if (c.isSubagent) top.appendChild(el('span', 'tag tag-subtle', '子代理'));
      const titleEl = el('span', 'rank-title', c.title);
      titleEl.title = c.title;
      top.appendChild(titleEl);
      main.appendChild(top);

      const bar = el('div', 'thin-bar');
      const fill = el('div', 'thin-bar-fill');
      const pct = activeSort === 'lastActivityMs' ? c.tokenShareAll * 100 : ((c[activeSort] || 0) / maxMetric) * 100;
      fill.style.width = `${Math.max(2, Math.min(100, pct)).toFixed(1)}%`;
      fill.style.background = 'var(--accent)';
      bar.appendChild(fill);
      main.appendChild(bar);

      const meta = el('div', 'rank-meta tabular');
      meta.appendChild(el('span', '', c.latestModel));
      meta.appendChild(el('span', '', `上下文 ${fmtTokens(c.currentContextTokens)}`));
      meta.appendChild(el('span', '', `${c.turns} 轮 · 命中 ${fmtPct(c.cacheHitRate)}`));
      meta.appendChild(el('span', '', `${fmtMoney(c.estCostUsd)} · ${fmtTimeAgo(c.lastActivityMs)}`));
      main.appendChild(meta);
      row.appendChild(main);

      const right = el('div', 'rank-right tabular');
      const primary = activeSort === 'currentContextTokens'
        ? fmtTokens(c.currentContextTokens)
        : (activeSort === 'totalOutputTokens'
          ? fmtTokens(c.totalOutputTokens)
          : (activeSort === 'estCostUsd' ? fmtMoney(c.estCostUsd) : fmtTokens(c.totalTokens)));
      right.appendChild(el('span', 'rank-val', primary));
      right.appendChild(el('span', 'muted', fmtPct(c.tokenShareAll)));
      if (canJump) {
        const openBtn = el('button', 'btn btn-xs', '打开');
        openBtn.type = 'button';
        openBtn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          window.sidecar.ui.toggleConversation(c.conversationId);
        });
        right.appendChild(openBtn);
      }
      row.appendChild(right);
      wrap.appendChild(row);
    });
  }

  // ==================== TAB 4: TIMING & ERRORS ====================
  function renderHourlyChart(hourly) {
    const box = $('hourly-chart');
    clearNode(box);
    if (!Array.isArray(hourly) || !hourly.length) {
      box.appendChild(el('div', 'empty-note', '暂无 24 小时请求分布数据'));
      return;
    }
    const W = 680;
    const H = 132;
    const padL = 40;
    const padR = 10;
    const padT = 12;
    const padB = 22;
    const innerW = W - padL - padR;
    const innerH = H - padT - padB;
    const maxReq = Math.max(1, ...hourly.map((h) => Math.max(h.requests, h.totalErrors)));
    const slotW = innerW / 24;
    const barW = Math.max(6, slotW * 0.56);
    const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img' });

    for (const frac of [0, 0.5, 1]) {
      const y = padT + innerH * (1 - frac);
      svg.appendChild(svgEl('line', { x1: padL, y1: y, x2: W - padR, y2: y, stroke: 'var(--chart-grid)', 'stroke-width': 1 }));
      const lbl = svgEl('text', {
        x: padL - 8, y: y + 4, 'text-anchor': 'end', 'font-size': 11,
        'font-family': 'var(--font-mono)', fill: 'var(--fg-muted)',
      });
      lbl.textContent = String(Math.round(maxReq * frac));
      svg.appendChild(lbl);
    }

    hourly.forEach((h, i) => {
      const cx = padL + slotW * i + slotW / 2;
      const g = svgEl('g', { class: 'svg-hit' });
      const reqH = h.requests > 0 ? Math.max(2.5, (h.requests / maxReq) * innerH) : 1.5;
      g.appendChild(svgEl('rect', {
        x: cx - barW / 2, y: padT + innerH - reqH, width: barW, height: reqH, rx: 1.8,
        fill: h.requests > 0 ? 'var(--accent)' : 'var(--heat-0)',
        opacity: h.requests > 0 ? 0.88 : 1,
      }));
      if (h.totalErrors > 0) {
        const errH = Math.max(3, (h.totalErrors / maxReq) * innerH);
        g.appendChild(svgEl('rect', {
          x: cx - barW / 2, y: padT + innerH - errH, width: barW, height: errH, rx: 1.8,
          fill: 'var(--err)', opacity: 0.96,
        }));
      }
      g.appendChild(svgEl('rect', { x: padL + slotW * i, y: padT, width: slotW, height: innerH, fill: 'transparent' }));
      bindTooltip(g, `${h.label} – ${String((h.hour + 1) % 24).padStart(2, '0')}:00`, [
        `请求次数：${h.requests} 轮 · 平均耗时 ${fmtDuration(h.avgDurationSec)}`,
        `错误 / 重试：${h.errors} 失败 + ${h.retries} 重试`,
        `Token 消耗：${fmtTokens(h.tokens)}`,
      ]);
      svg.appendChild(g);

      if (i % 3 === 0 || i === 23) {
        const t = svgEl('text', {
          x: cx, y: H - 5, 'text-anchor': 'middle', 'font-size': 11,
          'font-family': 'var(--font-mono)', fill: 'var(--fg-muted)',
        });
        t.textContent = String(h.hour).padStart(2, '0');
        svg.appendChild(t);
      }
    });
    box.appendChild(svg);
  }

  function renderModelTimeline(timeline) {
    const box = $('timeline-box');
    clearNode(box);
    if (!timeline || !timeline.rows?.length) {
      $('timeline-overall').textContent = '暂无数据';
      box.appendChild(el('div', 'empty-note', '近 28 天暂无调用记录'));
      return;
    }
    $('timeline-overall').textContent = `${(timeline.overallSuccessRate * 100).toFixed(1)}% 成功`;
    for (const row of timeline.rows) {
      const rEl = el('div', 'tl-row');
      rEl.appendChild(el('span', 'tl-name', row.family));
      const cells = el('div', 'tl-cells');
      for (const b of row.buckets) {
        const cell = el('span', b.turns === 0 ? 'tl-cell' : (b.errors > 0 ? 'tl-cell err' : 'tl-cell ok'));
        bindTooltip(cell, `${row.family} · ${b.date}`, [
          b.turns === 0 ? '当日无调用' : `调用 ${b.turns} 次 · 错误 ${b.errors} 次`,
          ...(b.turns > 0 ? [`Token：${fmtTokens(b.tokens)}`] : []),
        ]);
        cells.appendChild(cell);
      }
      rEl.appendChild(cells);
      rEl.appendChild(el('span', 'tl-rate tabular', `${Math.round(row.successRate * 100)}%`));
      box.appendChild(rEl);
    }
  }

  function renderTimingTab(data) {
    const te = data.timingAndErrors;
    if (!te) return;

    $('t-avg-sec').textContent = fmtDuration(te.latency.avgSec);
    $('t-p50-p95').textContent = `P50 ${fmtDuration(te.latency.p50Sec)} · P95 ${fmtDuration(te.latency.p95Sec)}`;
    $('t-latency-max').textContent = `最长单次 ${fmtDuration(te.latency.maxSec)} (${te.latency.samples} 样本)`;

    $('t-err-total').textContent = `${te.totalErrorEvents} 次`;
    $('t-err-rate').textContent = `${te.totalResponseErrors} 失败 + ${te.totalRetries} 重试 · 成功 ${(te.successRate * 100).toFixed(1)}%`;

    if (te.peakRequestHour) {
      $('t-peak-req').textContent = te.peakRequestHour.label;
      $('t-peak-req-sub').textContent = `${te.peakRequestHour.requests} 轮 · 均耗 ${fmtDuration(te.peakRequestHour.avgDurationSec)}`;
    } else {
      $('t-peak-req').textContent = '-';
      $('t-peak-req-sub').textContent = '暂无请求';
    }

    if (te.peakErrorHour) {
      $('t-peak-err').textContent = te.peakErrorHour.label;
      const topCat = te.categories[0] ? te.categories[0].label : '无';
      $('t-peak-err-sub').textContent = `${te.peakErrorHour.totalErrors} 次 · 主因 ${topCat}`;
    } else {
      $('t-peak-err').textContent = '0 次';
      $('t-peak-err-sub').textContent = '无错误记录';
    }

    renderHourlyChart(te.hourly || []);
    renderModelTimeline(data.modelTimeline);

    // Model Latencies
    const latWrap = $('t-model-latency');
    clearNode(latWrap);
    if (!te.modelLatencies?.length) {
      latWrap.appendChild(el('div', 'empty-note', '暂无耗时样本'));
    } else {
      const maxAvg = Math.max(1, ...te.modelLatencies.map((m) => m.avgDurationSec || 0));
      te.modelLatencies.forEach((m, i) => {
        const row = el('div', 'c-row');
        const left = el('div', 'c-row-left');
        const dot = el('span', 'dot');
        dot.style.background = colorForModel(m.name);
        left.appendChild(dot);
        left.appendChild(el('span', 'c-row-name', m.name));
        row.appendChild(left);

        const right = el('div', 'c-row-right tabular');
        right.appendChild(el('span', '', fmtDuration(m.avgDurationSec)));
        right.appendChild(el('span', 'muted', `P50 ${fmtDuration(m.p50DurationSec)} / P95 ${fmtDuration(m.p95DurationSec)}`));
        row.appendChild(right);
        latWrap.appendChild(row);

        const bar = el('div', 'thin-bar');
        const fill = el('div', 'thin-bar-fill');
        fill.style.width = `${Math.max(4, (m.avgDurationSec / maxAvg) * 100).toFixed(1)}%`;
        fill.style.background = colorForModel(m.name);
        bar.appendChild(fill);
        latWrap.appendChild(bar);
      });
    }

    // Error Categories
    const catWrap = $('t-err-categories');
    clearNode(catWrap);
    $('t-err-cat-total').textContent = `${te.totalErrorEvents} 次`;
    if (!te.categories?.length) {
      catWrap.appendChild(el('div', 'empty-note', '暂未记录到错误或重试'));
    } else {
      for (const c of te.categories) {
        const row = el('div', 'c-row');
        const left = el('div', 'c-row-left');
        left.appendChild(el('span', 'dot dot-err'));
        left.appendChild(el('span', 'c-row-name', c.label));
        row.appendChild(left);
        const right = el('div', 'c-row-right tabular');
        right.appendChild(el('span', '', `${c.count} 次`));
        right.appendChild(el('span', 'muted', fmtPct(c.share)));
        row.appendChild(right);
        catWrap.appendChild(row);
      }
    }

    // Daily Error Bars
    renderSimpleDarkBars('daily-err-chart', te.dailyErrors || [], 'short', 'total', 'var(--err)', (it) => ({
      title: `${it.date} 错误统计`,
      lines: [`总计：${it.total} 次`, `响应失败 ${it.responseErrors} · 重试异常 ${it.retries}`],
    }));

    // Exact-Second Recent Error Log
    const logWrap = $('t-err-log');
    clearNode(logWrap);
    const list = te.recentErrors || [];
    $('t-err-log-count').textContent = `最近 ${list.length} 条`;
    if (!list.length) {
      logWrap.appendChild(el('div', 'empty-note', '所有本地会话记录均无错误'));
    } else {
      for (const e of list.slice(0, 40)) {
        const row = el('div', 'err-row');
        row.appendChild(el('span', 'err-time tabular', fmtDateTimeSec(e.ts)));
        row.appendChild(el('span', e.kind === 'retry' ? 'tag tag-warn' : 'tag tag-err', e.label));

        const body = el('div', 'err-body');
        const msg = el('span', 'err-msg', e.summary);
        msg.title = e.summary;
        body.appendChild(msg);

        const meta = el('div', 'err-meta');
        const link = el('button', 'err-link', e.conversationTitle);
        link.type = 'button';
        link.addEventListener('click', () => {
          selectedConvId = e.conversationId;
          switchTab('sessions');
          void fetchAndRender();
        });
        meta.appendChild(link);
        meta.appendChild(el('span', '', e.model));
        meta.appendChild(el('span', '', e.kind === 'retry' ? '重试提示' : '响应失败'));
        body.appendChild(meta);
        row.appendChild(body);
        logWrap.appendChild(row);
      }
    }
  }

  // ==================== LOW-QUOTA ALERT MODAL (25 / 20 / 15 / 10 / 5 / 0%) ====================
  function getAlertTier(remPct) {
    if (remPct <= 0.05) return 0;
    for (const t of ALERT_TIERS) {
      if (t > 0 && remPct <= t) return t;
    }
    return null;
  }

  function loadAlertState(serverPid) {
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.alerts);
      if (raw) {
        const j = JSON.parse(raw);
        // Fresh Antigravity / sidecar launch (new PID) resets acknowledged thresholds so startup warns!
        if (j && j.pid === serverPid && typeof j.notified === 'object') return j;
      }
    } catch {}
    return { pid: serverPid || 0, notified: {} };
  }

  function saveAlertState(stateObj) {
    try {
      localStorage.setItem(STORAGE_KEYS.alerts, JSON.stringify(stateObj));
    } catch {}
  }

  function openQuotaAlertModal(items, generatedAt) {
    if (!items || !items.length) return;
    if (alertCloseTimer) { clearTimeout(alertCloseTimer); alertCloseTimer = null; }

    const hasExhausted = items.some((x) => x.tier === 0);
    const hasCritical = items.some((x) => x.tier <= 10);
    alertFocusPool = items[0].poolId || 'gemini';

    const titleEl = $('alert-modal-title');
    const subEl = $('alert-modal-sub');
    const icoEl = $('alert-badge-ico');
    if (hasExhausted) {
      titleEl.textContent = '额度已耗尽';
      subEl.textContent = '已有官方模型池剩余 0%，需等待周期重置或切换模型池';
      icoEl.className = 'alert-badge-ico crit';
    } else if (hasCritical) {
      titleEl.textContent = '低额度紧急预警';
      subEl.textContent = `官方剩余额度已低于 ${Math.min(...items.map((x) => x.tier))}%，请注意分配用量`;
      icoEl.className = 'alert-badge-ico crit';
    } else {
      titleEl.textContent = '低额度提醒';
      subEl.textContent = `官方剩余额度已触发 ${Math.min(...items.map((x) => x.tier))}% 预警线`;
      icoEl.className = 'alert-badge-ico warn';
    }

    const wrap = $('alert-items');
    clearNode(wrap);
    for (const item of items) {
      const isCrit = item.tier <= 10;
      const card = el('div', `alert-item${isCrit ? ' crit' : ''}`);

      const top = el('div', 'alert-item-top');
      top.appendChild(el('span', 'alert-item-name', item.label));
      const badgeTxt = item.tier === 0 ? '已耗尽 0%' : `≤ ${item.tier}% · 剩 ${item.remPct.toFixed(1)}%`;
      top.appendChild(el('span', `tag ${isCrit ? 'tag-err' : 'tag-warn'} tabular`, badgeTxt));
      card.appendChild(top);

      const bar = el('div', 'alert-item-bar');
      const fill = el('div', 'alert-item-fill');
      const targetRatio = Math.max(item.tier === 0 ? 0 : 0.02, Math.min(1, item.remPct / 100));
      const isStatic = document.documentElement.getAttribute('data-static') === '1';
      fill.style.background = item.tier === 0 ? 'var(--err-strong)' : (isCrit ? 'var(--err)' : 'var(--gold)');
      fill.style.transform = `scaleX(${isStatic ? targetRatio.toFixed(4) : '0'})`;
      bar.appendChild(fill);
      card.appendChild(bar);

      const foot = el('div', 'alert-item-foot tabular');
      const resetTxt = item.resetTimeMs
        ? fmtCountdown(item.resetTimeMs - generatedAt, '后重置')
        : '等待重置';
      foot.appendChild(el('span', '', item.tier === 0 ? '当前窗口已用尽，请等待重置' : `官方已用 ${(100 - item.remPct).toFixed(1)}%`));
      foot.appendChild(el('span', '', resetTxt));
      card.appendChild(foot);
      wrap.appendChild(card);

      if (!isStatic) {
        requestAnimationFrame(() => {
          fill.style.transform = `scaleX(${targetRatio.toFixed(4)})`;
        });
      }
    }

    const backdrop = $('quota-alert-backdrop');
    backdrop.classList.remove('hidden');
    // Force reflow so CSS transition runs smoothly every time
    void backdrop.offsetWidth;
    backdrop.classList.add('open');
    alertModalOpen = true;
  }

  function closeQuotaAlertModal() {
    const backdrop = $('quota-alert-backdrop');
    if (!backdrop || backdrop.classList.contains('hidden')) return;
    backdrop.classList.remove('open');
    alertModalOpen = false;
    if (alertCloseTimer) clearTimeout(alertCloseTimer);
    alertCloseTimer = setTimeout(() => {
      backdrop.classList.add('hidden');
      alertCloseTimer = null;
    }, 260);
  }

  function evaluateQuotaAlerts(data) {
    const pools = data?.quotaWindows?.officialPools?.pools || [];
    const pillBtn = $('btn-quota-alert');
    const pillLbl = $('btn-quota-alert-label');
    if (!pools.length) {
      if (pillBtn) pillBtn.classList.add('hidden');
      return;
    }

    const lowList = [];
    for (const p of pools) {
      const shortPool = p.id === 'gemini' ? 'Gemini' : 'Claude & GPT';
      for (const [winLabel, b] of [['5小时', p.bucket5h], ['周额度', p.bucketWeekly]]) {
        if (!b) continue;
        const remPct = b.remainingFraction * 100;
        const tier = getAlertTier(remPct);
        if (tier !== null) {
          lowList.push({
            id: b.id,
            poolId: p.id,
            label: `${shortPool} · ${winLabel}`,
            remPct,
            tier,
            resetTimeMs: b.resetTimeMs || 0,
          });
        }
      }
    }

    lowList.sort((a, b) => a.remPct - b.remPct);
    latestLowItems = lowList;

    // Update top-bar low-quota pill indicator
    if (pillBtn && pillLbl) {
      if (!lowList.length) {
        pillBtn.classList.add('hidden');
      } else {
        const worst = lowList[0];
        pillBtn.classList.remove('hidden', 'warn');
        if (worst.tier > 10) pillBtn.classList.add('warn');
        pillLbl.textContent = worst.tier === 0 ? '已耗尽 0%' : `低额度 ${worst.remPct.toFixed(0)}%`;
      }
    }

    const alertState = loadAlertState(data.serverPid || 0);
    const newlyTriggered = [];
    let stateDirty = false;

    // Clean up recovered or reset buckets
    const activeKeys = new Set();
    for (const item of lowList) {
      const key = `${item.id}|${item.resetTimeMs}`;
      activeKeys.add(key);
      const prevTier = alertState.notified[key];
      if (prevTier === undefined || item.tier < prevTier) {
        newlyTriggered.push(item);
        alertState.notified[key] = item.tier;
        stateDirty = true;
      }
    }
    for (const k of Object.keys(alertState.notified)) {
      if (!activeKeys.has(k)) {
        delete alertState.notified[k];
        stateDirty = true;
      }
    }

    if (stateDirty) saveAlertState(alertState);
    if (urlShowAlert && !urlAlertApplied && lowList.length) {
      urlAlertApplied = true;
      openQuotaAlertModal(lowList, data.generatedAt);
      return;
    }
    if (urlHideAlert) return;
    if (newlyTriggered.length && !alertModalOpen) {
      openQuotaAlertModal(newlyTriggered, data.generatedAt);
    }
  }

  // ==================== MASTER RENDER & UPDATE ====================
  function renderAll(data) {
    lastData = data;
    hideTooltip();
    // Seed stable model colors from all-time exactModels so cross-tab dot encoding stays consistent
    const allModels = data?.summary?.allTime?.exactModels || [];
    for (const m of allModels) colorForModel(m.name);
    if (activeTab === 'overview') renderOverview(data);
    else if (activeTab === 'quota') renderQuotaTab(data);
    else if (activeTab === 'sessions') renderSessionsTab(data);
    else if (activeTab === 'timing') renderTimingTab(data);
    evaluateQuotaAlerts(data);

    if (data.pluginMeta) {
      const ver = data.pluginMeta.version ? `v${data.pluginMeta.version}` : 'v2.2.0';
      const sha = data.pluginMeta.installedShort ? ` (${data.pluginMeta.installedShort})` : '';
      $('plugin-ver').textContent = `${ver}${sha}`;
    }
    $('updated-at').textContent = `刷新 ${fmtClock(data.generatedAt)}`;
  }

  function showError(msg) {
    const banner = $('error-banner');
    if (!msg) {
      banner.classList.add('hidden');
      banner.textContent = '';
      return;
    }
    banner.textContent = msg;
    banner.classList.remove('hidden');
  }

  function showUpdateBanner(msg, tone = 'info', autoHideMs = 0) {
    const banner = $('update-banner');
    const txt = $('update-banner-text');
    if (updateHideTimer) { clearTimeout(updateHideTimer); updateHideTimer = null; }
    if (!msg) {
      banner.classList.add('hidden');
      banner.classList.remove('ok', 'err');
      txt.textContent = '';
      return;
    }
    txt.textContent = msg;
    banner.classList.remove('hidden', 'ok', 'err');
    if (tone === 'ok') banner.classList.add('ok');
    if (tone === 'err') banner.classList.add('err');
    if (autoHideMs > 0) updateHideTimer = setTimeout(() => showUpdateBanner(''), autoHideMs);
  }

  async function waitForSidecarReload(prevPid) {
    const deadline = Date.now() + 14000;
    await new Promise((r) => setTimeout(r, 450));
    while (Date.now() < deadline) {
      try {
        const fetcher = window.sidecar?.fetch || fetch;
        const res = await fetcher('/healthz', { cache: 'no-store' });
        if (res.ok) {
          const info = await res.json().catch(() => ({}));
          if (!prevPid || !info.pid || info.pid !== prevPid) return true;
        }
      } catch {}
      await new Promise((r) => setTimeout(r, 350));
    }
    return false;
  }

  async function triggerHotUpdate() {
    if (updating) return;
    updating = true;
    const btn = $('btn-update');
    const lbl = $('btn-update-label');
    btn.disabled = true;
    lbl.textContent = '更新中…';
    showUpdateBanner('正在检查 GitHub 仓库最新版本…', 'info');

    let prevPid = 0;
    try {
      const fetcher = window.sidecar?.fetch || fetch;
      const h = await fetcher('/healthz', { cache: 'no-store' });
      if (h.ok) prevPid = Number((await h.json().catch(() => ({}))).pid) || 0;
    } catch {}

    try {
      const fetcher = window.sidecar?.fetch || fetch;
      const res = await fetcher('/api/update/apply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (!data.ok) { showUpdateBanner(data.error || '更新失败', 'err'); return; }
      if (!data.updated) { showUpdateBanner(data.message || '已是最新版本', 'ok', 4500); return; }
      showUpdateBanner(data.message || '更新成功，正在热重载…', 'ok');
      if (data.needsRestart) {
        const ok = await waitForSidecarReload(prevPid);
        if (!ok) {
          showUpdateBanner('核心文件已更新完成，请关闭并重开本侧边栏即可加载新版。', 'ok');
          return;
        }
      } else {
        await new Promise((r) => setTimeout(r, 350));
      }
      window.location.reload();
    } catch (err) {
      showUpdateBanner(`一键更新失败：${err?.message || String(err)}`, 'err');
    } finally {
      updating = false;
      btn.disabled = false;
      lbl.textContent = '热更新';
    }
  }

  function copyText(text) {
    const val = String(text || '');
    if (!val) return Promise.resolve(false);
    if (navigator.clipboard?.writeText) {
      return navigator.clipboard.writeText(val).then(() => true).catch(() => fallbackCopyText(val));
    }
    return Promise.resolve(fallbackCopyText(val));
  }

  function fallbackCopyText(val) {
    try {
      const ta = document.createElement('textarea');
      ta.value = val;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    } catch {
      return false;
    }
  }

  function defaultCommandsForClient(st) {
    if (st?.commands?.installAndLoginCmd) return st.commands;
    const isWin = st?.platform === 'win32' || /Windows/i.test(navigator.userAgent || '');
    if (isWin) {
      return {
        platform: 'win32',
        installCmd: 'irm https://antigravity.google/cli/install.ps1 | iex',
        loginCmd: 'agy login',
        installAndLoginCmd: 'irm https://antigravity.google/cli/install.ps1 | iex; $env:Path = "$env:LOCALAPPDATA\\agy\\bin;$env:USERPROFILE\\.local\\bin;$env:Path"; agy login',
      };
    }
    return {
      platform: 'unix',
      installCmd: 'curl -fsSL https://antigravity.google/cli/install.sh | bash',
      loginCmd: 'agy login',
      installAndLoginCmd: 'curl -fsSL https://antigravity.google/cli/install.sh | bash && export PATH="$HOME/.local/bin:$PATH" && agy login',
    };
  }

  function stopAuthPolling() {
    if (authPollTimer) {
      clearInterval(authPollTimer);
      authPollTimer = null;
    }
    authPollDeadline = 0;
  }

  function renderAuthFeedback(msg, tone = 'info', authUrl = '') {
    const box = $('q-auth-feedback');
    if (!box) return;
    if (!msg && !authUrl) {
      box.classList.add('hidden');
      box.classList.remove('info', 'ok', 'err');
      clearNode(box);
      return;
    }
    clearNode(box);
    box.classList.remove('hidden', 'info', 'ok', 'err');
    if (tone === 'ok' || tone === 'err' || tone === 'info') box.classList.add(tone);
    if (msg) box.appendChild(el('span', '', msg));
    if (authUrl && /^https:\/\//i.test(authUrl)) {
      const a = el('a', 'auth-url-link', '打开授权链接');
      a.href = authUrl;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      box.appendChild(a);
      const copyUrlBtn = el('button', 'btn btn-xs', '复制链接');
      copyUrlBtn.type = 'button';
      copyUrlBtn.addEventListener('click', () => {
        void copyText(authUrl).then((ok) => {
          copyUrlBtn.textContent = ok ? '已复制' : '复制失败';
          setTimeout(() => { copyUrlBtn.textContent = '复制链接'; }, 1600);
        });
      });
      box.appendChild(copyUrlBtn);
    }
  }

  function renderAuthAssistCard(st, poolCount) {
    const assistBtn = $('btn-agy-assist');
    const card = $('q-auth-card');
    if (!assistBtn || !card) return;

    if (st.status === 'ok') {
      stopAuthPolling();
      assistBtn.classList.add('hidden');
      card.classList.add('hidden');
      renderAuthFeedback('');
      return;
    }
    if (st.status === 'loading') {
      assistBtn.classList.add('hidden');
      card.classList.add('hidden');
      return;
    }

    const isNotLoggedIn = st.status === 'needs_login' || st.authState === 'not_logged_in';
    const isNotInstalled = st.status === 'unavailable' || st.authState === 'not_installed';
    const isErrorNoPools = st.status === 'error' && poolCount === 0;
    if (!isNotLoggedIn && !isNotInstalled && !isErrorNoPools) {
      assistBtn.classList.add('hidden');
      card.classList.add('hidden');
      return;
    }

    const cmds = defaultCommandsForClient(st);
    const titleEl = $('q-auth-title');
    const badgeEl = $('q-auth-badge');
    const descEl = $('q-auth-desc');
    const cmdEl = $('q-auth-cmd');
    const primaryBtn = $('btn-auth-primary');
    const termBtn = $('btn-auth-terminal');

    if (isNotLoggedIn) {
      assistBtn.textContent = '登录 agy CLI';
      assistBtn.classList.remove('hidden');
      titleEl.textContent = '登录官方 agy CLI 以同步实时额度';
      badgeEl.textContent = '未登录';
      badgeEl.className = 'tag tag-warn';
      descEl.textContent = '已检测到本机 agy CLI，但尚未登录 Google 账号。完成后将自动同步 5 小时 / 周官方剩余额度与重置倒计时，并开启低额度弹窗预警。';
      cmdEl.textContent = cmds.loginCmd || 'agy login';
      if (!authBusy) {
        primaryBtn.textContent = '一键浏览器登录';
        primaryBtn.disabled = false;
      }
      termBtn.classList.remove('hidden');
    } else if (isNotInstalled) {
      assistBtn.textContent = '安装并登录 agy';
      assistBtn.classList.remove('hidden');
      titleEl.textContent = '安装并登录官方 agy CLI';
      badgeEl.textContent = '未安装';
      badgeEl.className = 'tag tag-subtle';
      descEl.textContent = '概览、会话排行与耗时统计无需 CLI。如需读取官方精确剩余额度与重置倒计时，请在可见终端运行官方安装脚本并登录（100% 合规，零内部接口）。';
      cmdEl.textContent = cmds.installAndLoginCmd;
      if (!authBusy) {
        primaryBtn.textContent = '在终端一键安装并登录';
        primaryBtn.disabled = false;
      }
      termBtn.classList.add('hidden');
    } else {
      assistBtn.textContent = '协助登录 agy';
      assistBtn.classList.remove('hidden');
      titleEl.textContent = '重新登录或检测官方 agy CLI';
      badgeEl.textContent = '待检测';
      badgeEl.className = 'tag tag-warn';
      descEl.textContent = st.error || '官方额度读取暂未成功，可尝试重新登录或检测状态。';
      cmdEl.textContent = cmds.loginCmd || 'agy login';
      if (!authBusy) {
        primaryBtn.textContent = '一键浏览器登录';
        primaryBtn.disabled = false;
      }
      termBtn.classList.remove('hidden');
    }

    if (authDismissed) {
      card.classList.add('hidden');
    } else {
      card.classList.remove('hidden');
    }

    if (!authBusy && st.loginFlow) {
      if (st.loginFlow.error) renderAuthFeedback(st.loginFlow.error, 'err', st.loginFlow.authUrl || '');
      else if (st.loginFlow.message) renderAuthFeedback(st.loginFlow.message, 'info', st.loginFlow.authUrl || '');
    }
  }

  function startAuthPolling() {
    stopAuthPolling();
    authPollDeadline = Date.now() + 180 * 1000;
    authPollTimer = setInterval(async () => {
      if (Date.now() > authPollDeadline) {
        stopAuthPolling();
        renderAuthFeedback('等待登录超时；完成授权后请点击「检测登录状态」。', 'info');
        return;
      }
      if (authPollInFlight) return;
      authPollInFlight = true;
      try {
        const fetcher = window.sidecar?.fetch || fetch;
        const res = await fetcher('/api/quota/auth-status', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{}',
        });
        if (!res.ok) return;
        const info = await res.json();
        if (info.ok) {
          stopAuthPolling();
          renderAuthFeedback('登录成功，已自动同步官方实时额度！', 'ok');
          await fetchAndRender();
        } else if (info.loginFlow?.error) {
          stopAuthPolling();
          renderAuthFeedback(info.loginFlow.error, 'err', info.loginFlow.authUrl || '');
        } else if (info.loginFlow?.authUrl) {
          renderAuthFeedback(info.loginFlow.message || '请在浏览器完成 Google 账号授权…', 'info', info.loginFlow.authUrl);
        }
      } catch {} finally {
        authPollInFlight = false;
      }
    }, 2500);
  }

  async function triggerAgyLogin() {
    if (authBusy) return;
    authBusy = true;
    const primaryBtn = $('btn-auth-primary');
    if (primaryBtn) { primaryBtn.disabled = true; primaryBtn.textContent = '启动登录中…'; }
    renderAuthFeedback('正在调用官方 agy login，请稍候…', 'info');
    try {
      const fetcher = window.sidecar?.fetch || fetch;
      const res = await fetcher('/api/quota/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      const info = await res.json().catch(() => ({}));
      if (info.alreadyLoggedIn) {
        renderAuthFeedback(info.message || '检测到已登录，已自动刷新额度！', 'ok');
        await fetchAndRender();
        return;
      }
      if (info.pending) {
        const msg = info.loginFlow?.message || '已启动官方登录，请在弹出的浏览器中完成 Google 账号授权…';
        renderAuthFeedback(msg, 'info', info.loginFlow?.authUrl || '');
        startAuthPolling();
        return;
      }
      if (info.code === 'NOT_INSTALLED') {
        renderAuthFeedback(info.error || '本机尚未安装官方 agy CLI，请点击上方按钮安装并登录。', 'err');
        await fetchAndRender();
        return;
      }
      if (!info.ok) {
        renderAuthFeedback(info.error || '无法启动浏览器登录，请点击「在终端中登录」完成授权。', 'err');
        return;
      }
      renderAuthFeedback('登录流程已完成，正在同步官方实时额度…', 'ok');
      await fetchAndRender();
    } catch (err) {
      renderAuthFeedback(`启动登录失败：${err?.message || String(err)}`, 'err');
    } finally {
      authBusy = false;
      if (primaryBtn) {
        primaryBtn.disabled = false;
        const st = lastData?.quotaWindows?.officialStatus;
        const isNotInstalled = st?.status === 'unavailable' || st?.authState === 'not_installed';
        primaryBtn.textContent = isNotInstalled ? '在终端一键安装并登录' : '一键浏览器登录';
      }
    }
  }

  async function triggerOpenTerminal(action) {
    if (authBusy) return;
    authBusy = true;
    const primaryBtn = $('btn-auth-primary');
    const termBtn = $('btn-auth-terminal');
    if (primaryBtn) primaryBtn.disabled = true;
    if (termBtn) termBtn.disabled = true;
    renderAuthFeedback('正在打开系统终端…', 'info');
    try {
      const fetcher = window.sidecar?.fetch || fetch;
      const res = await fetcher('/api/quota/open-terminal', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      const info = await res.json().catch(() => ({}));
      if (info.ok) {
        renderAuthFeedback(info.message || '已打开系统终端，完成后将自动同步…', 'info');
        startAuthPolling();
      } else {
        renderAuthFeedback(info.error || '未能自动打开终端，请点击「复制命令」手动执行。', 'err');
      }
    } catch (err) {
      renderAuthFeedback(`打开终端失败：${err?.message || String(err)}，请点击「复制命令」手动执行。`, 'err');
    } finally {
      authBusy = false;
      if (primaryBtn) primaryBtn.disabled = false;
      if (termBtn) termBtn.disabled = false;
    }
  }

  async function triggerAuthRecheck() {
    if (authBusy) return;
    const btn = $('btn-auth-recheck');
    if (btn) { btn.disabled = true; btn.textContent = '检测中…'; }
    try {
      const fetcher = window.sidecar?.fetch || fetch;
      const res = await fetcher('/api/quota/auth-status', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      const info = await res.json().catch(() => ({}));
      if (info.ok) {
        stopAuthPolling();
        renderAuthFeedback('已连接官方实时额度！', 'ok');
      } else {
        renderAuthFeedback(info.error || '仍未检测到登录状态，请完成授权后再试。', 'info');
      }
      await fetchAndRender();
    } catch (err) {
      renderAuthFeedback(`检测失败：${err?.message || String(err)}`, 'err');
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = '检测登录状态'; }
    }
  }

  async function triggerQuotaSync() {
    if (syncingQuota) return;
    syncingQuota = true;
    const btn = $('btn-sync-quota');
    if (btn) { btn.disabled = true; btn.textContent = '同步中…'; }
    try {
      const fetcher = window.sidecar?.fetch || fetch;
      await fetcher('/api/quota/refresh', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      await fetchAndRender();
    } catch {
      // fetchAndRender handles banner
    } finally {
      syncingQuota = false;
      if (btn) { btn.disabled = false; btn.textContent = '同步官方额度'; }
    }
  }

  async function fetchAndRender({ fromTimer = false } = {}) {
    if (fromTimer && inFlightUsage) return;
    const seq = ++fetchSeq;
    inFlightUsage = true;
    try {
      const fetcher = window.sidecar?.fetch || fetch;
      const res = await fetcher('/api/usage', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ conversationId: selectedConvId || '' }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (seq !== fetchSeq) return;
      showError('');
      renderAll(data);
    } catch (err) {
      if (seq !== fetchSeq) return;
      showError(`读取本地用量失败：${err?.message || String(err)}`);
    } finally {
      if (seq === fetchSeq) inFlightUsage = false;
    }
  }

  function bindSegmented(attr, onChange) {
    const btns = Array.from(document.querySelectorAll(`[data-${attr}]`));
    for (const btn of btns) {
      btn.addEventListener('click', () => {
        const val = btn.getAttribute(`data-${attr}`);
        for (const s of btns) {
          const on = s === btn;
          s.classList.toggle('active', on);
          s.setAttribute('aria-selected', String(on));
        }
        onChange(val);
      });
    }
  }

  function init() {
    const params = new URLSearchParams(window.location.search);
    const paramTheme = params.get('theme');
    const paramTab = params.get('tab');
    const paramStatic = params.get('static') === '1';
    if (paramStatic) {
      document.documentElement.setAttribute('data-static', '1');
    }
    urlShowAlert = params.get('showAlert') === '1';
    urlHideAlert = params.get('hideAlert') === '1';

    let savedTheme = 'dark';
    try {
      const t = localStorage.getItem(STORAGE_KEYS.theme);
      if (t === 'light' || t === 'dark') savedTheme = t;
      const c = localStorage.getItem(STORAGE_KEYS.currency);
      if (c === 'CNY' || c === 'USD') currency = c;
      const p = localStorage.getItem(STORAGE_KEYS.pool);
      if (p === 'gemini' || p === '3p') activePool = p;
      authDismissed = sessionStorage.getItem('lum-auth-dismissed') === '1';
    } catch {}
    applyTheme(paramTheme === 'light' || paramTheme === 'dark' ? paramTheme : savedTheme);
    if (paramTab && ['overview', 'quota', 'sessions', 'timing'].includes(paramTab)) {
      switchTab(paramTab);
    }
    $('btn-currency').textContent = currency;
    for (const btn of document.querySelectorAll('[data-pool]')) {
      const on = btn.getAttribute('data-pool') === activePool;
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-selected', String(on));
    }

    for (const btn of document.querySelectorAll('.nav-tab')) {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    }

    $('btn-currency').addEventListener('click', () => {
      currency = currency === 'USD' ? 'CNY' : 'USD';
      saveVal(STORAGE_KEYS.currency, currency);
      $('btn-currency').textContent = currency;
      if (lastData) renderAll(lastData);
    });

    $('btn-theme').addEventListener('click', () => {
      applyTheme(document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark');
    });

    $('btn-refresh').addEventListener('click', () => {
      void fetchAndRender();
      if (activeTab === 'quota') void triggerQuotaSync();
    });
    $('btn-sync-quota').addEventListener('click', () => void triggerQuotaSync());
    $('btn-agy-assist').addEventListener('click', () => {
      authDismissed = false;
      try { sessionStorage.removeItem('lum-auth-dismissed'); } catch {}
      const st = lastData?.quotaWindows?.officialStatus;
      const card = $('q-auth-card');
      if (card) card.classList.remove('hidden');
      if (st?.authState === 'not_logged_in' || st?.status === 'needs_login') {
        void triggerAgyLogin();
      } else if (card) {
        card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    });
    $('btn-auth-dismiss').addEventListener('click', () => {
      authDismissed = true;
      try { sessionStorage.setItem('lum-auth-dismissed', '1'); } catch {}
      $('q-auth-card').classList.add('hidden');
    });
    $('btn-auth-copy').addEventListener('click', () => {
      const cmd = $('q-auth-cmd')?.textContent || '';
      const btn = $('btn-auth-copy');
      void copyText(cmd).then((ok) => {
        if (btn) {
          btn.textContent = ok ? '已复制' : '复制失败';
          setTimeout(() => { btn.textContent = '复制命令'; }, 1600);
        }
      });
    });
    $('btn-auth-primary').addEventListener('click', () => {
      const st = lastData?.quotaWindows?.officialStatus;
      const isNotInstalled = st?.status === 'unavailable' || st?.authState === 'not_installed';
      if (isNotInstalled) void triggerOpenTerminal('install');
      else void triggerAgyLogin();
    });
    $('btn-auth-terminal').addEventListener('click', () => void triggerOpenTerminal('login'));
    $('btn-auth-recheck').addEventListener('click', () => void triggerAuthRecheck());
    $('btn-quota-alert').addEventListener('click', () => {
      if (latestLowItems.length && lastData) openQuotaAlertModal(latestLowItems, lastData.generatedAt);
    });
    $('btn-alert-ok').addEventListener('click', closeQuotaAlertModal);
    $('btn-alert-x').addEventListener('click', closeQuotaAlertModal);
    $('btn-alert-goto').addEventListener('click', () => {
      closeQuotaAlertModal();
      setActivePool(alertFocusPool);
      switchTab('quota');
    });
    $('quota-alert-backdrop').addEventListener('click', (ev) => {
      if (ev.target === $('quota-alert-backdrop')) closeQuotaAlertModal();
    });
    document.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape' && alertModalOpen) closeQuotaAlertModal();
    });
    $('btn-update').addEventListener('click', () => void triggerHotUpdate());
    $('btn-update-close').addEventListener('click', () => showUpdateBanner(''));

    $('btn-auto').addEventListener('click', () => {
      autoRefresh = !autoRefresh;
      const lbl = $('btn-auto-label');
      if (lbl) lbl.textContent = autoRefresh ? '实时' : '暂停';
      $('btn-auto').classList.toggle('active', autoRefresh);
    });

    bindSegmented('range', (val) => {
      activeRange = val || 'allTime';
      if (lastData) renderOverview(lastData);
    });
    bindSegmented('sessions-range', (val) => {
      setSessionsRange(val || 'allTime');
    });
    $('btn-ov-sessions-all').addEventListener('click', () => {
      setSessionsRange(activeRange, { render: false });
      switchTab('sessions');
    });
    bindSegmented('model-view', (val) => {
      activeModelView = val || 'exact';
      if (lastData) renderOverview(lastData);
    });
    bindSegmented('heat', (val) => {
      activeHeatMetric = val || 'tokens';
      if (lastData) renderHeatmap(lastData.heatmap);
    });
    bindSegmented('bars', (val) => {
      activeBarDays = Number(val) === 7 ? 7 : 14;
      if (lastData) renderDailyBars(lastData.daily14 || []);
    });
    bindSegmented('pool', (val) => setActivePool(val));
    bindSegmented('sort', (val) => {
      activeSort = val || 'totalTokens';
      if (lastData) renderSessionsTab(lastData);
    });

    $('conv-selector').addEventListener('change', (ev) => {
      selectedConvId = ev.target.value || '';
      void fetchAndRender();
    });
    $('btn-host-conv').addEventListener('click', () => {
      if (window.sidecar?.conversationId) {
        selectedConvId = window.sidecar.conversationId;
        void fetchAndRender();
      }
    });
    $('btn-open-conv').addEventListener('click', () => {
      if (lastData?.currentConversationId && window.sidecar?.ui?.toggleConversation) {
        window.sidecar.ui.toggleConversation(lastData.currentConversationId);
      }
    });
    $('rank-search').addEventListener('input', (ev) => {
      searchQuery = ev.target.value || '';
      if (lastData) renderSessionsTab(lastData);
    });
    $('btn-subagents').addEventListener('click', () => {
      showSubagents = !showSubagents;
      $('btn-subagents').classList.toggle('active', showSubagents);
      if (lastData) renderSessionsTab(lastData);
    });

    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && autoRefresh) void fetchAndRender();
    });

    pollTimer = setInterval(() => {
      if (autoRefresh && !document.hidden) void fetchAndRender({ fromTimer: true });
    }, POLL_MS);

    void fetchAndRender();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
