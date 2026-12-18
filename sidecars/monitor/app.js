(function () {
  'use strict';

  const SVG_NS = 'http://www.w3.org/2000/svg';
  const POLL_MS = 5000;
  const CNY_RATE = 7.25;
  const STORAGE_KEYS = {
    theme: 'lum-obsidian-theme',
    currency: 'lum-currency',
    cal5h: 'lum-cal-5h-rem',
    cal7d: 'lum-cal-7d-rem',
  };

  // Obsidian Prism restrained high-craft dark palette
  const PALETTE = ['#669df6', '#e2b354', '#50a37b', '#8e84f5', '#58c4f6', '#d97757'];
  const RANGE_LABELS = { '5h': '近 5 小时', today: '今日', last7d: '近 7 天', last30d: '近 30 天', allTime: '累计' };

  let activeTab = 'overview';
  let activeRange = 'allTime';
  let activeModelView = 'exact';
  let activeHeatMetric = 'tokens';
  let activeBarDays = 14;
  let activeWeekMode = 'rolling';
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

  function fmtCountdown(msLeft) {
    if (!msLeft || msLeft <= 0) return '即将释放';
    const totalMin = Math.ceil(msLeft / 60000);
    const h = Math.floor(totalMin / 60);
    const m = totalMin % 60;
    return h > 0 ? `${h}h ${m}m 后开始回落` : `${m}m 后开始回落`;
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
    document.documentElement.setAttribute('data-theme', mode);
    saveVal(STORAGE_KEYS.theme, mode);
    const btn = $('btn-theme');
    if (btn) {
      clearNode(btn);
      const svg = svgEl('svg', {
        width: 14, height: 14, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', 'stroke-width': 1.75, 'stroke-linecap': 'round', 'stroke-linejoin': 'round',
      });
      if (mode === 'dark') {
        svg.appendChild(svgEl('circle', { cx: 12, cy: 12, r: 4 }));
        for (const d of ['M12 2v2', 'M12 20v2', 'm4.93 4.93 1.41 1.41', 'm17.66 17.66 1.41 1.41', 'M2 12h2', 'M20 12h2', 'm6.34 17.66-1.41 1.41', 'm19.07 4.93-1.41 1.41']) {
          svg.appendChild(svgEl('path', { d }));
        }
        btn.title = '切换为浅色主题';
      } else {
        svg.appendChild(svgEl('path', { d: 'M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z' }));
        btn.title = '切换为黑曜石暗色主题';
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
    $('overview-range-bar').classList.toggle('hidden', tab !== 'overview');
    hideTooltip();
  }

  // Transparent dark hairline sparkline (NO background gradient fill)
  function renderSparkline(id, values, strokeColor) {
    const box = $(id);
    clearNode(box);
    const arr = Array.isArray(values) && values.length ? values : [0, 0];
    const W = 220;
    const H = 24;
    const maxV = Math.max(1e-9, ...arr);
    const hasData = arr.some((v) => v > 0);
    const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none', 'aria-hidden': 'true' });

    // Subtle baseline hairline
    svg.appendChild(svgEl('line', {
      x1: 0, y1: H - 2, x2: W, y2: H - 2,
      stroke: 'var(--chart-grid)', 'stroke-width': 1,
    }));

    const pts = arr.map((v, i) => {
      const x = 1 + ((W - 2) * i) / Math.max(1, arr.length - 1);
      const y = hasData ? H - 3 - ((H - 6) * v) / maxV : H - 3;
      return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
    }).join(' ');

    svg.appendChild(svgEl('path', {
      d: pts, fill: 'none', stroke: strokeColor, 'stroke-width': 1.5,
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
    $('kpi-retries').textContent = `${s.retryErrors} 重试异常`;

    $('kpi-tokens').textContent = fmtTokens(s.totalTokens);
    $('kpi-io').textContent = `${fmtTokens(s.promptTokens)} 输入 / ${fmtTokens(s.outputTokens)} 输出`;
    $('kpi-cache-pct').textContent = fmtPct(s.cacheHitRate);
    $('kpi-cache-raw').textContent = `(${fmtTokens(s.cacheReadTokens)})`;

    $('kpi-cost').textContent = fmtMoney(s.estCostUsd);
    $('kpi-avg-cost').textContent = `单次均价 ${fmtMoney(s.avgCostUsd)}`;
    $('kpi-cost-sub').textContent = `公开参考费率 · ${s.conversations} 会话`;

    renderSparkline('spark-requests', s.sparkline.requests, '#669df6');
    renderSparkline('spark-tokens', s.sparkline.tokens, '#50a37b');
    renderSparkline('spark-cost', s.sparkline.cost, '#e2b354');

    // Per-Model Data Table
    const modelList = activeModelView === 'family' ? (s.models || []) : (s.exactModels || []);
    renderOverviewModelsTable(modelList);

    // Dual Donuts (always clean family or active view)
    renderDonut('donut-tokens', modelList, 'tokens');
    renderDonut('donut-cost', modelList, 'cost');

    // 28d Heatmap & Daily Stacked Bars
    renderHeatmap(data.heatmap);
    renderDailyBars(data.daily14 || []);
  }

  function renderOverviewModelsTable(list) {
    const wrap = $('ov-models-table');
    clearNode(wrap);
    $('ov-model-count').textContent = `${list.length} 个模型`;
    if (!list.length) {
      wrap.appendChild(el('div', 'empty-note', '当前时间范围内暂无模型消耗'));
      return;
    }
    const maxTok = Math.max(1, list[0].totalTokens || 1);
    list.forEach((m, idx) => {
      const color = PALETTE[idx % PALETTE.length];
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
    const sorted = [...models].sort((a, b) => (metric === 'cost' ? b.estCostUsd - a.estCostUsd : b.totalTokens - a.totalTokens));
    const size = 112;
    const cx = size / 2;
    const cy = size / 2;
    const r = 43;
    const strokeW = 10;
    const circ = 2 * Math.PI * r;

    const svgWrap = el('div', 'donut-svg-wrap');
    const svg = svgEl('svg', { viewBox: `0 0 ${size} ${size}`, role: 'img' });
    svg.appendChild(svgEl('circle', { cx, cy, r, fill: 'none', stroke: 'var(--heat-0)', 'stroke-width': strokeW }));

    let offset = 0;
    const gapLen = sorted.length > 1 ? 2.2 : 0;
    const legend = el('div', 'donut-legend');

    sorted.forEach((m, idx) => {
      const val = metric === 'cost' ? m.estCostUsd : m.totalTokens;
      const frac = val / total;
      const color = PALETTE[idx % PALETTE.length];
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
          `Token: ${fmtTokens(m.totalTokens)} (${(m.tokenShare * 100).toFixed(1)}%)`,
          `预估费用: ${fmtMoney(m.estCostUsd)} (${(m.costShare * 100).toFixed(1)}%)`,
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

    const cVal = svgEl('text', { x: cx, y: cy + 2, 'text-anchor': 'middle', 'font-size': 13, 'font-weight': 700, fill: 'var(--fg)' });
    cVal.textContent = metric === 'cost' ? fmtMoney(total) : fmtTokens(total);
    svg.appendChild(cVal);

    const cLbl = svgEl('text', { x: cx, y: cy + 15, 'text-anchor': 'middle', 'font-size': 9.5, fill: 'var(--fg-muted)' });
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
    const cellSize = 12;
    const gap = 3;
    const labelW = 36;
    const padB = 18;
    const W = labelW + cols * (cellSize + gap) - gap + 4;
    const H = rows * (cellSize + gap) - gap + padB + 4;
    const maxVal = activeHeatMetric === 'requests'
      ? heatmap.maxRequests
      : (activeHeatMetric === 'cost' ? heatmap.maxCost : heatmap.maxTokens);

    const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img' });
    const colors = ['var(--heat-0)', 'var(--heat-1)', 'var(--heat-2)', 'var(--heat-3)', 'var(--heat-4)'];

    for (let r = 0; r < rows; r += 1) {
      const y = 2 + r * (cellSize + gap);
      const yLbl = svgEl('text', { x: labelW - 6, y: y + cellSize * 0.74, 'text-anchor': 'end', 'font-size': 9.5, fill: 'var(--fg-muted)' });
      yLbl.textContent = heatmap.slotLabels[r];
      svg.appendChild(yLbl);

      for (let c = 0; c < cols; c += 1) {
        const cell = heatmap.cells[r][c];
        const val = activeHeatMetric === 'requests' ? cell.requests : (activeHeatMetric === 'cost' ? cell.estCostUsd : cell.tokens);
        const rect = svgEl('rect', {
          x: labelW + c * (cellSize + gap), y, width: cellSize, height: cellSize, rx: 2.5,
          fill: colors[heatLevel(val, maxVal)],
          class: 'svg-hit',
        });
        bindTooltip(rect, `${cell.date} (${cell.slotLabel}时)`, [
          `Token: ${fmtTokens(cell.tokens)}`,
          `请求: ${cell.requests} 轮 · 预估 ${fmtMoney(cell.estCostUsd)}`,
        ]);
        svg.appendChild(rect);
      }
    }

    for (const idx of [0, 6, 13, 20, cols - 1]) {
      const x = idx === 0 ? labelW : (idx === cols - 1 ? W - 4 : labelW + idx * (cellSize + gap) + cellSize / 2);
      const anchor = idx === 0 ? 'start' : (idx === cols - 1 ? 'end' : 'middle');
      const t = svgEl('text', { x, y: H - 4, 'text-anchor': anchor, 'font-size': 9.5, fill: 'var(--fg-muted)' });
      t.textContent = heatmap.days[idx].short;
      svg.appendChild(t);
    }
    box.appendChild(svg);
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
    const H = 112;
    const padL = 44;
    const padR = 10;
    const padT = 14;
    const padB = 20;
    const innerW = W - padL - padR;
    const innerH = H - padT - padB;
    const maxTok = Math.max(1000, ...slice.map((d) => d.totalTokens || 0));
    const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img' });

    for (const frac of [0, 0.5, 1]) {
      const y = padT + innerH * (1 - frac);
      svg.appendChild(svgEl('line', { x1: padL, y1: y, x2: W - padR, y2: y, stroke: 'var(--chart-grid)', 'stroke-width': 1 }));
      const lbl = svgEl('text', { x: padL - 6, y: y + 3.5, 'text-anchor': 'end', 'font-size': 9.5, fill: 'var(--fg-muted)' });
      lbl.textContent = fmtTokens(maxTok * frac);
      svg.appendChild(lbl);
    }

    const slotW = innerW / slice.length;
    const barW = Math.min(22, slotW * 0.52);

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
        if (hCache > 0.4) { curY -= hCache; g.appendChild(svgEl('rect', { x, y: curY, width: barW, height: hCache, rx: 1.5, fill: '#4cc39a', opacity: 0.78 })); }
        if (hIn > 0.4) { curY -= hIn; g.appendChild(svgEl('rect', { x, y: curY, width: barW, height: hIn, rx: 1.5, fill: '#669df6', opacity: 0.88 })); }
        if (hOut > 0.4) { curY -= hOut; g.appendChild(svgEl('rect', { x, y: curY, width: barW, height: hOut, rx: 1.5, fill: '#e2b354', opacity: 0.92 })); }
      } else {
        g.appendChild(svgEl('rect', { x, y: padT + innerH - 2, width: barW, height: 2, rx: 1, fill: 'var(--heat-0)' }));
      }
      g.appendChild(svgEl('rect', { x: padL + slotW * idx, y: padT, width: slotW, height: innerH, fill: 'transparent' }));
      bindTooltip(g, `${d.date} 每日用量`, [
        `总计: ${fmtTokens(total)} (${d.turns} 轮)`,
        `新入 ${fmtTokens(d.inputTokens)} · 缓存 ${fmtTokens(d.cacheReadTokens)} · 输出 ${fmtTokens(d.outputTokens)}`,
        `预估费用: ${fmtMoney(d.estCostUsd)}`,
      ]);
      svg.appendChild(g);

      const isToday = idx === slice.length - 1;
      const lbl = svgEl('text', {
        x: cx, y: H - 5, 'text-anchor': 'middle', 'font-size': 9.5,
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
    const size = 96;
    const cx = size / 2;
    const cy = size / 2;
    const r = 38;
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
    const tVal = svgEl('text', { x: cx, y: cy + 2, 'text-anchor': 'middle', 'font-size': 15, 'font-weight': 700, fill: 'var(--fg)' });
    tVal.textContent = `${pct.toFixed(0)}%`;
    svg.appendChild(tVal);
    const tCap = svgEl('text', { x: cx, y: cy + 16, 'text-anchor': 'middle', 'font-size': 9.5, fill: 'var(--fg-muted)' });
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
    const H = 82;
    const padL = 6;
    const padR = 6;
    const padT = 8;
    const padB = 18;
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
        opacity: val > 0 ? 0.85 : 1,
      }));
      g.appendChild(svgEl('rect', { x: padL + slotW * i, y: padT, width: slotW, height: innerH, fill: 'transparent' }));
      const tip = tooltipFn(item);
      bindTooltip(g, tip.title, tip.lines);
      svg.appendChild(g);

      if (i % labelStep === 0 || i === items.length - 1) {
        const t = svgEl('text', { x: cx, y: H - 4, 'text-anchor': 'middle', 'font-size': 9.5, fill: 'var(--fg-muted)' });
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
    models.slice(0, 6).forEach((m, i) => {
      const row = el('div', 'c-row');
      const left = el('div', 'c-row-left');
      const dot = el('span', 'dot');
      dot.style.background = PALETTE[i % PALETTE.length];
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

  function renderQuotaTab(data) {
    const q = data.quotaWindows;
    if (!q) return;

    // --- 5h Window ---
    const w5 = q.window5h;
    const cal5 = readSavedNumber(STORAGE_KEYS.cal5h);
    $('q5-used-tok').textContent = fmtTokens(w5.totalTokens);
    $('q5-used-cost').textContent = fmtMoney(w5.estCostUsd);
    $('q5-in').textContent = fmtTokens(w5.inputTokens);
    $('q5-cache').textContent = fmtTokens(w5.cacheReadTokens);
    $('q5-out').textContent = fmtTokens(w5.outputTokens);
    $('q5-turns').textContent = String(w5.turns);
    $('q5-peak').textContent = `历史 5h 峰值 ${fmtTokens(w5.historicalPeakTokens)} (${fmtMoney(w5.historicalPeakCostUsd)})`;
    $('q5-countdown').textContent = w5.nextRollOffMs
      ? fmtCountdown(w5.nextRollOffMs - data.generatedAt)
      : '近 5 小时无消耗';

    let est5Tok = 0;
    let est5Cost = 0;
    let ring5Pct = 0;
    let ring5Cap = '较峰值';
    if (cal5 !== null && w5.totalTokens > 0) {
      const usedFrac = Math.max(0.01, (100 - cal5) / 100);
      est5Tok = Math.round(w5.totalTokens / usedFrac);
      est5Cost = w5.estCostUsd / usedFrac;
      ring5Pct = 100 - cal5;
      ring5Cap = '已用校准';
      $('q5-basis').textContent = `按官方剩余 ${cal5}% 反推（已用 ${ring5Pct.toFixed(0)}%）`;
    } else {
      est5Tok = Math.max(w5.projectedTokens, w5.historicalPeakTokens);
      est5Cost = Math.max(w5.projectedCostUsd, w5.historicalPeakCostUsd);
      ring5Pct = est5Tok > 0 ? (w5.totalTokens / est5Tok) * 100 : 0;
      $('q5-basis').textContent = w5.totalTokens > 0
        ? '按当前速率 / 历史 5h 峰值自动推算（填官方剩余 % 可校准）'
        : '暂无 5h 消耗，显示历史 5h 峰值参考';
    }
    $('q5-est-tok').textContent = est5Tok > 0 ? fmtTokens(est5Tok) : '-';
    $('q5-est-cost').textContent = est5Cost > 0 ? fmtMoney(est5Cost) : '-';
    renderQuotaRing('q5-ring', ring5Pct, ring5Cap, ring5Pct >= 80 ? '#e5534b' : '#669df6');

    renderSimpleDarkBars('q5-chart', w5.slices || [], 'label', 'tokens', '#669df6', (it) => ({
      title: `${it.label}（15 分钟）`,
      lines: [`Token: ${fmtTokens(it.tokens)} (${it.turns} 轮)`, `预估: ${fmtMoney(it.estCostUsd)}`],
    }));
    renderCompactModelList('q5-models', w5.exactModels || []);

    // --- Weekly Window (Rolling 7d vs Calendar Week) ---
    const w7 = activeWeekMode === 'calendar' ? q.calendarWeek : q.window7d;
    const cal7 = readSavedNumber(STORAGE_KEYS.cal7d);
    $('q7-used-tok').textContent = fmtTokens(w7.totalTokens);
    $('q7-used-cost').textContent = fmtMoney(w7.estCostUsd);
    $('q7-in').textContent = fmtTokens(w7.inputTokens);
    $('q7-cache').textContent = fmtTokens(w7.cacheReadTokens);
    $('q7-out').textContent = fmtTokens(w7.outputTokens);
    $('q7-turns').textContent = String(w7.turns);
    $('q7-peak').textContent = `历史 7 天峰值 ${fmtTokens(q.window7d.historicalPeakTokens)} (${fmtMoney(q.window7d.historicalPeakCostUsd)})`;

    let est7Tok = 0;
    let est7Cost = 0;
    let ring7Pct = 0;
    let ring7Cap = '较峰值';
    if (cal7 !== null && w7.totalTokens > 0) {
      const usedFrac = Math.max(0.01, (100 - cal7) / 100);
      est7Tok = Math.round(w7.totalTokens / usedFrac);
      est7Cost = w7.estCostUsd / usedFrac;
      ring7Pct = 100 - cal7;
      ring7Cap = '已用校准';
      $('q7-basis').textContent = `按官方周剩余 ${cal7}% 反推（已用 ${ring7Pct.toFixed(0)}%）`;
    } else {
      const paceTok = activeWeekMode === 'calendar' ? q.calendarWeek.projectedTokens : q.window7d.totalTokens;
      const paceCost = activeWeekMode === 'calendar' ? q.calendarWeek.projectedCostUsd : q.window7d.estCostUsd;
      est7Tok = Math.max(paceTok, q.window7d.historicalPeakTokens);
      est7Cost = Math.max(paceCost, q.window7d.historicalPeakCostUsd);
      ring7Pct = est7Tok > 0 ? (w7.totalTokens / est7Tok) * 100 : 0;
      $('q7-basis').textContent = activeWeekMode === 'calendar'
        ? '按本周日均速率 / 历史周峰值推算（填官方剩余 % 可校准）'
        : '按近 7 天累计 / 历史峰值参考（填官方剩余 % 可校准）';
    }
    $('q7-est-tok').textContent = est7Tok > 0 ? fmtTokens(est7Tok) : '-';
    $('q7-est-cost').textContent = est7Cost > 0 ? fmtMoney(est7Cost) : '-';
    renderQuotaRing('q7-ring', ring7Pct, ring7Cap, ring7Pct >= 80 ? '#e5534b' : '#50a37b');

    renderSimpleDarkBars('q7-chart', q.window7d.daily || [], 'short', 'tokens', '#50a37b', (it) => ({
      title: `${it.date}`,
      lines: [`Token: ${fmtTokens(it.tokens)} (${it.turns} 轮)`, `预估: ${fmtMoney(it.estCostUsd)}`],
    }));
    renderCompactModelList('q7-models', w7.exactModels || []);
  }

  // ==================== TAB 3: SESSIONS & CONTEXT ====================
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
    const H = 104;
    const padL = 44;
    const padR = 12;
    const padT = 10;
    const padB = 20;
    const innerW = W - padL - padR;
    const innerH = H - padT - padB;
    const maxVal = Math.max(1000, ...series.map((p) => p.contextTokens || 0));
    const niceMax = Math.ceil(maxVal / 10000) * 10000;
    const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img' });

    for (const frac of [0, 0.5, 1]) {
      const y = padT + innerH * (1 - frac);
      svg.appendChild(svgEl('line', { x1: padL, y1: y, x2: W - padR, y2: y, stroke: 'var(--chart-grid)', 'stroke-width': 1 }));
      const lbl = svgEl('text', { x: padL - 6, y: y + 3.5, 'text-anchor': 'end', 'font-size': 9.5, fill: 'var(--fg-muted)' });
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
        d: lineD, fill: 'none', stroke: '#669df6', 'stroke-width': 1.8,
        'stroke-linejoin': 'round', 'stroke-linecap': 'round',
      }));
    }

    for (const { x, y, p } of pts) {
      const isCp = Boolean(p.afterCheckpoint);
      const dot = svgEl('circle', {
        cx: x.toFixed(1), cy: y.toFixed(1),
        r: isCp ? 4 : (pts.length <= 24 ? 2.5 : 1.8),
        fill: isCp ? '#e2b354' : '#8ab4f8',
        class: 'svg-hit',
      });
      bindTooltip(dot, `第 ${p.turn} 轮${isCp ? ' · 压缩后' : ''}`, [
        `模型: ${p.model || '-'}`,
        `上下文: ${fmtTokens(p.contextTokens)} (新入 ${fmtTokens(p.inputTokens)} / 缓 ${fmtTokens(p.cacheReadTokens)})`,
        `输出: ${fmtTokens(p.outputTokens)} · ${fmtMoney(p.estCostUsd)}${p.durationSec ? ` · ${fmtDuration(p.durationSec)}` : ''}`,
      ]);
      svg.appendChild(dot);
    }

    const x1 = svgEl('text', { x: padL, y: H - 4, 'font-size': 9.5, fill: 'var(--fg-muted)' });
    x1.textContent = `第 ${series[0].turn} 轮`;
    svg.appendChild(x1);
    const x2 = svgEl('text', { x: W - padR, y: H - 4, 'text-anchor': 'end', 'font-size': 9.5, fill: 'var(--fg-muted)' });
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

    // Ranking list
    const wrap = $('rank-list');
    clearNode(wrap);
    const allTotal = data.conversations || [];
    const baseList = showSubagents ? allTotal : allTotal.filter((c) => !c.isSubagent);
    const subCount = allTotal.length - allTotal.filter((c) => !c.isSubagent).length;
    const q = searchQuery.trim().toLowerCase();
    const filtered = q
      ? baseList.filter((c) => c.title.toLowerCase().includes(q) || c.latestModel.toLowerCase().includes(q))
      : baseList;

    $('rank-count').textContent = q
      ? `匹配 ${filtered.length} / ${baseList.length}`
      : (showSubagents ? `共 ${baseList.length}（含 ${subCount} 子代理）` : `${baseList.length} 个主会话（已隐藏 ${subCount} 子代理）`);

    if (!filtered.length) {
      wrap.appendChild(el('div', 'empty-note', q ? '没有匹配的会话' : '暂无会话记录'));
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
      fill.style.background = '#669df6';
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
    const H = 122;
    const padL = 36;
    const padR = 10;
    const padT = 12;
    const padB = 20;
    const innerW = W - padL - padR;
    const innerH = H - padT - padB;
    const maxReq = Math.max(1, ...hourly.map((h) => Math.max(h.requests, h.totalErrors)));
    const slotW = innerW / 24;
    const barW = Math.max(6, slotW * 0.56);
    const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img' });

    for (const frac of [0, 0.5, 1]) {
      const y = padT + innerH * (1 - frac);
      svg.appendChild(svgEl('line', { x1: padL, y1: y, x2: W - padR, y2: y, stroke: 'var(--chart-grid)', 'stroke-width': 1 }));
      const lbl = svgEl('text', { x: padL - 6, y: y + 3.5, 'text-anchor': 'end', 'font-size': 9.5, fill: 'var(--fg-muted)' });
      lbl.textContent = String(Math.round(maxReq * frac));
      svg.appendChild(lbl);
    }

    hourly.forEach((h, i) => {
      const cx = padL + slotW * i + slotW / 2;
      const g = svgEl('g', { class: 'svg-hit' });
      const reqH = h.requests > 0 ? Math.max(2.5, (h.requests / maxReq) * innerH) : 1.5;
      g.appendChild(svgEl('rect', {
        x: cx - barW / 2, y: padT + innerH - reqH, width: barW, height: reqH, rx: 1.8,
        fill: h.requests > 0 ? '#669df6' : 'var(--heat-0)',
        opacity: h.requests > 0 ? 0.78 : 1,
      }));
      if (h.totalErrors > 0) {
        const errH = Math.max(3, (h.totalErrors / maxReq) * innerH);
        g.appendChild(svgEl('rect', {
          x: cx - barW / 2, y: padT + innerH - errH, width: barW, height: errH, rx: 1.8,
          fill: '#e5534b', opacity: 0.92,
        }));
      }
      g.appendChild(svgEl('rect', { x: padL + slotW * i, y: padT, width: slotW, height: innerH, fill: 'transparent' }));
      bindTooltip(g, `${h.label} – ${String((h.hour + 1) % 24).padStart(2, '0')}:00`, [
        `请求次数: ${h.requests} 轮 · 平均耗时 ${fmtDuration(h.avgDurationSec)}`,
        `错误 / 重试: ${h.errors} 失败 + ${h.retries} 重试`,
        `Token 消耗: ${fmtTokens(h.tokens)}`,
      ]);
      svg.appendChild(g);

      if (i % 3 === 0 || i === 23) {
        const t = svgEl('text', { x: cx, y: H - 5, 'text-anchor': 'middle', 'font-size': 9.5, fill: 'var(--fg-muted)' });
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
          ...(b.turns > 0 ? [`Token: ${fmtTokens(b.tokens)}`] : []),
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
        dot.style.background = PALETTE[i % PALETTE.length];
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
        fill.style.background = PALETTE[i % PALETTE.length];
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
    renderSimpleDarkBars('daily-err-chart', te.dailyErrors || [], 'short', 'total', '#e5534b', (it) => ({
      title: `${it.date} 错误统计`,
      lines: [`总计: ${it.total} 次`, `响应失败 ${it.responseErrors} · 重试异常 ${it.retries}`],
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

  // ==================== MASTER RENDER & UPDATE ====================
  function renderAll(data) {
    lastData = data;
    renderOverview(data);
    renderQuotaTab(data);
    renderSessionsTab(data);
    renderTimingTab(data);

    if (data.pluginMeta) {
      const ver = data.pluginMeta.version ? `v${data.pluginMeta.version}` : 'v1.2.0';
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
        const res = await fetch('/healthz', { cache: 'no-store' });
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
      const h = await fetch('/healthz', { cache: 'no-store' });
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

  async function fetchAndRender() {
    try {
      const fetcher = window.sidecar?.fetch || fetch;
      const res = await fetcher('/api/usage', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ conversationId: selectedConvId || '' }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      showError('');
      renderAll(data);
    } catch (err) {
      showError(`读取本地用量失败：${err?.message || String(err)}`);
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
    let savedTheme = 'dark';
    try {
      const t = localStorage.getItem(STORAGE_KEYS.theme);
      if (t === 'light' || t === 'dark') savedTheme = t;
      const c = localStorage.getItem(STORAGE_KEYS.currency);
      if (c === 'CNY' || c === 'USD') currency = c;
    } catch {}
    applyTheme(savedTheme);
    $('btn-currency').textContent = currency;

    // Restore optional quota calibration inputs
    const c5 = readSavedNumber(STORAGE_KEYS.cal5h);
    const c7 = readSavedNumber(STORAGE_KEYS.cal7d);
    if (c5 !== null) $('cal-5h-rem').value = String(c5);
    if (c7 !== null) $('cal-7d-rem').value = String(c7);

    $('cal-5h-rem').addEventListener('input', (ev) => {
      const raw = ev.target.value.trim();
      saveVal(STORAGE_KEYS.cal5h, raw === '' ? null : Math.max(0, Math.min(99, Number(raw))));
      if (lastData) renderQuotaTab(lastData);
    });
    $('cal-7d-rem').addEventListener('input', (ev) => {
      const raw = ev.target.value.trim();
      saveVal(STORAGE_KEYS.cal7d, raw === '' ? null : Math.max(0, Math.min(99, Number(raw))));
      if (lastData) renderQuotaTab(lastData);
    });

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

    $('btn-refresh').addEventListener('click', () => void fetchAndRender());
    $('btn-update').addEventListener('click', () => void triggerHotUpdate());
    $('btn-update-close').addEventListener('click', () => showUpdateBanner(''));

    $('btn-auto').addEventListener('click', () => {
      autoRefresh = !autoRefresh;
      $('btn-auto').textContent = autoRefresh ? '实时' : '暂停';
      $('btn-auto').classList.toggle('active', autoRefresh);
    });

    bindSegmented('range', (val) => {
      activeRange = val || 'allTime';
      if (lastData) renderOverview(lastData);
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
    bindSegmented('week-mode', (val) => {
      activeWeekMode = val || 'rolling';
      if (lastData) renderQuotaTab(lastData);
    });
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
      if (autoRefresh && !document.hidden) void fetchAndRender();
    }, POLL_MS);

    void fetchAndRender();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
