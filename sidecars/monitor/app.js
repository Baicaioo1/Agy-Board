(function () {
  'use strict';

  const SVG_NS = 'http://www.w3.org/2000/svg';
  const POLL_MS = 5000;
  const THEME_STORAGE_KEY = 'lum-glass-theme';
  const MODEL_PALETTE = ['#3b82f6', '#eab308', '#22c55e', '#a855f7', '#06b6d4', '#f43f5e'];
  const RANGE_LABELS = {
    '5h': '近 5 小时',
    today: '今日',
    last7d: '近 7 天',
    last30d: '近 30 天',
    allTime: '累计',
  };

  let activeRange = 'allTime';
  let activeHeatMetric = 'tokens';
  let activeBarDays = 14;
  let activeSort = 'totalTokens';
  let showSubagents = false;
  let searchQuery = '';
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

  function fmtCompactCount(n) {
    const num = Number(n) || 0;
    if (num >= 1e6) return `${(num / 1e6).toFixed(2)}M`;
    if (num >= 1e3) return `${(num / 1e3).toFixed(2)}K`;
    return String(Math.round(num));
  }

  function fmtUsd(v) {
    const num = Number(v) || 0;
    if (num >= 100) return `$${num.toFixed(2)}`;
    if (num >= 1) return `$${num.toFixed(2)}`;
    if (num >= 0.01) return `$${num.toFixed(2)}`;
    if (num > 0) return `$${num.toFixed(4)}`;
    return '$0.00';
  }

  function fmtPct(rate) {
    const r = Number(rate) || 0;
    return `${(Math.max(0, Math.min(1, r)) * 100).toFixed(1)}%`;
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

  // Floating glass tooltip helpers
  function showTooltip(ev, title, lines) {
    const tt = $('glass-tooltip');
    clearNode(tt);
    tt.appendChild(el('div', 'tt-title', title));
    for (const line of lines) {
      tt.appendChild(el('div', 'tt-line', line));
    }
    tt.classList.remove('hidden');
    positionTooltip(ev);
  }

  function positionTooltip(ev) {
    const tt = $('glass-tooltip');
    if (tt.classList.contains('hidden')) return;
    const pad = 12;
    const rect = tt.getBoundingClientRect();
    let x = ev.clientX + 14;
    let y = ev.clientY - rect.height - 10;
    if (x + rect.width + pad > window.innerWidth) {
      x = Math.max(pad, ev.clientX - rect.width - 14);
    }
    if (y < pad) {
      y = Math.min(window.innerHeight - rect.height - pad, ev.clientY + 16);
    }
    tt.style.left = `${Math.round(x)}px`;
    tt.style.top = `${Math.round(y)}px`;
  }

  function hideTooltip() {
    $('glass-tooltip').classList.add('hidden');
  }

  function bindTooltip(node, title, lines) {
    node.addEventListener('mouseenter', (ev) => showTooltip(ev, title, lines));
    node.addEventListener('mousemove', positionTooltip);
    node.addEventListener('mouseleave', hideTooltip);
  }

  // Theme management (defaults to sleek dark frosted glass)
  function applyGlassTheme(theme) {
    const mode = theme === 'light' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-glass-theme', mode);
    try {
      localStorage.setItem(THEME_STORAGE_KEY, mode);
    } catch {}
    const btn = $('btn-theme');
    if (btn) {
      clearNode(btn);
      const svg = svgEl('svg', {
        width: 14, height: 14, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', 'stroke-width': 1.8, 'stroke-linecap': 'round', 'stroke-linejoin': 'round',
      });
      if (mode === 'dark') {
        // Sun icon to switch to light
        svg.appendChild(svgEl('circle', { cx: 12, cy: 12, r: 4 }));
        for (const d of ['M12 2v2', 'M12 20v2', 'm4.93 4.93 1.41 1.41', 'm17.66 17.66 1.41 1.41', 'M2 12h2', 'M20 12h2', 'm6.34 17.66-1.41 1.41', 'm19.07 4.93-1.41 1.41']) {
          svg.appendChild(svgEl('path', { d }));
        }
        btn.title = '切换到浅色毛玻璃';
      } else {
        svg.appendChild(svgEl('path', { d: 'M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z' }));
        btn.title = '切换到深色毛玻璃';
      }
      btn.appendChild(svg);
    }
  }

  // Mini Sparkline inside KPI cards
  function renderMiniSpark(containerId, values, strokeColor) {
    const box = $(containerId);
    clearNode(box);
    const arr = Array.isArray(values) && values.length ? values : [0, 0];
    const W = 220;
    const H = 26;
    const padX = 2;
    const padY = 3;
    const maxV = Math.max(1e-9, ...arr);
    const hasData = arr.some((v) => v > 0);

    const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none', 'aria-hidden': 'true' });
    const gradId = `spg-${containerId}`;
    const defs = svgEl('defs');
    const grad = svgEl('linearGradient', { id: gradId, x1: '0', y1: '0', x2: '0', y2: '1' });
    grad.appendChild(svgEl('stop', { offset: '0%', 'stop-color': strokeColor, 'stop-opacity': '0.32' }));
    grad.appendChild(svgEl('stop', { offset: '100%', 'stop-color': strokeColor, 'stop-opacity': '0.0' }));
    defs.appendChild(grad);
    svg.appendChild(defs);

    const pts = arr.map((v, i) => {
      const x = padX + ((W - padX * 2) * i) / Math.max(1, arr.length - 1);
      const y = hasData
        ? H - padY - ((H - padY * 2) * v) / maxV
        : H - padY;
      return [x, y];
    });

    const lineD = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ');
    const areaD = `${lineD} L${pts[pts.length - 1][0].toFixed(1)},${H} L${pts[0][0].toFixed(1)},${H} Z`;
    svg.appendChild(svgEl('path', { d: areaD, fill: `url(#${gradId})` }));
    svg.appendChild(svgEl('path', {
      d: lineD, fill: 'none', stroke: strokeColor, 'stroke-width': 1.7,
      'stroke-linecap': 'round', 'stroke-linejoin': 'round',
    }));
    box.appendChild(svg);
  }

  function renderKpis(data) {
    const s = (data.summary && data.summary[activeRange]) || {
      turns: 0, successTurns: 0, errorTurns: 0, retryErrors: 0, conversations: 0,
      inputTokens: 0, cacheReadTokens: 0, promptTokens: 0, outputTokens: 0,
      totalTokens: 0, cacheHitRate: 0, estCostUsd: 0, avgCostUsd: 0,
      sparkline: { requests: [], tokens: [], cost: [] },
    };

    $('kpi-requests').textContent = fmtCompactCount(s.turns);
    $('kpi-success').textContent = `${s.successTurns} 成功`;
    $('kpi-errors').textContent = `${s.errorTurns} 错误`;
    $('kpi-retries').textContent = `${s.retryErrors} 重试 / 异常提示`;

    $('kpi-tokens').textContent = fmtTokens(s.totalTokens);
    $('kpi-io-line').textContent = `${fmtTokens(s.promptTokens)} 输入 / ${fmtTokens(s.outputTokens)} 输出`;
    $('kpi-cache-pct').textContent = fmtPct(s.cacheHitRate);
    $('kpi-cache-raw').textContent = `(${fmtTokens(s.cacheReadTokens)})`;

    $('kpi-cost').textContent = fmtUsd(s.estCostUsd);
    $('kpi-avg-cost').textContent = `单次均价 ${fmtUsd(s.avgCostUsd)}`;
    $('kpi-cost-sub').textContent = `按公开费率估算 · ${s.conversations} 个会话`;

    renderMiniSpark('spark-requests', s.sparkline.requests, '#3b82f6');
    renderMiniSpark('spark-tokens', s.sparkline.tokens, '#6366f1');
    renderMiniSpark('spark-cost', s.sparkline.cost, '#38bdf8');
  }

  // Row 2: 28-Day x 6-Slot Usage Heatmap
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
    if (!heatmap || !Array.isArray(heatmap.cells) || !heatmap.cells.length) {
      box.appendChild(el('div', 'empty-note', '暂无热力图数据'));
      return;
    }

    const rows = heatmap.cells.length;
    const cols = heatmap.days.length;
    const cellSize = 12;
    const gap = 3;
    const labelW = 36;
    const padR = 4;
    const padT = 3;
    const padB = 18;
    const W = labelW + cols * (cellSize + gap) - gap + padR;
    const H = padT + rows * (cellSize + gap) - gap + padB;

    const maxVal = activeHeatMetric === 'requests'
      ? heatmap.maxRequests
      : (activeHeatMetric === 'cost' ? heatmap.maxCost : heatmap.maxTokens);

    const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': '28天用量热力图' });
    const heatColors = ['var(--heat-0)', 'var(--heat-1)', 'var(--heat-2)', 'var(--heat-3)', 'var(--heat-4)'];

    for (let r = 0; r < rows; r += 1) {
      const y = padT + r * (cellSize + gap);
      const yLbl = svgEl('text', {
        x: labelW - 7, y: y + cellSize * 0.72,
        'text-anchor': 'end', 'font-size': 9.5, fill: 'var(--fg-muted)',
      });
      yLbl.textContent = heatmap.slotLabels[r];
      svg.appendChild(yLbl);

      for (let c = 0; c < cols; c += 1) {
        const cell = heatmap.cells[r][c];
        const val = activeHeatMetric === 'requests'
          ? cell.requests
          : (activeHeatMetric === 'cost' ? cell.estCostUsd : cell.tokens);
        const lvl = heatLevel(val, maxVal);
        const x = labelW + c * (cellSize + gap);

        const rect = svgEl('rect', {
          x, y, width: cellSize, height: cellSize, rx: 2.8,
          fill: heatColors[lvl],
          class: 'svg-interactive',
        });
        bindTooltip(rect, `${cell.date} (${cell.slotLabel}时)`, [
          `Token: ${fmtTokens(cell.tokens)}`,
          `请求次数: ${cell.requests} 轮`,
          `预估费用: ${fmtUsd(cell.estCostUsd)}`,
        ]);
        svg.appendChild(rect);
      }
    }

    // Bottom date ticks (evenly spaced, always including first & last)
    const tickIndexes = [0, 6, 13, 20, cols - 1];
    for (const idx of tickIndexes) {
      if (idx < 0 || idx >= cols) continue;
      const x = labelW + idx * (cellSize + gap) + cellSize / 2;
      const anchor = idx === 0 ? 'start' : (idx === cols - 1 ? 'end' : 'middle');
      const txt = svgEl('text', {
        x: idx === 0 ? labelW : (idx === cols - 1 ? labelW + cols * (cellSize + gap) - gap : x),
        y: H - 5,
        'text-anchor': anchor,
        'font-size': 10,
        fill: 'var(--fg-muted)',
      });
      txt.textContent = heatmap.days[idx].short;
      svg.appendChild(txt);
    }

    box.appendChild(svg);
  }

  // Row 3: Model Health Timeline
  function renderModelTimeline(timeline) {
    const box = $('timeline-box');
    clearNode(box);
    if (!timeline || !Array.isArray(timeline.rows) || !timeline.rows.length) {
      $('timeline-overall').textContent = '暂无调用记录';
      box.appendChild(el('div', 'empty-note', '近 28 天暂无模型调用时间线'));
      return;
    }

    $('timeline-overall').textContent = `${(timeline.overallSuccessRate * 100).toFixed(1)}% 成功`;

    for (const row of timeline.rows) {
      const rowEl = el('div', 'tl-row');
      rowEl.appendChild(el('span', 'tl-name', row.family));

      const cellsWrap = el('div', 'tl-cells');
      for (const b of row.buckets) {
        const cls = b.turns === 0 ? 'tl-cell' : (b.errors > 0 ? 'tl-cell err' : 'tl-cell ok');
        const cell = el('span', cls);
        bindTooltip(cell, `${row.family} · ${b.date}`, [
          b.turns === 0 ? '当日无调用' : `调用 ${b.turns} 次 · 错误 ${b.errors} 次`,
          ...(b.turns > 0 ? [`消耗 Token: ${fmtTokens(b.tokens)}`] : []),
        ]);
        cellsWrap.appendChild(cell);
      }
      rowEl.appendChild(cellsWrap);
      rowEl.appendChild(el('span', 'tl-rate', `${Math.round(row.successRate * 100)}%`));
      box.appendChild(rowEl);
    }
  }

  // Row 4: Donut Charts (Token & Estimated Cost)
  function renderDonut(containerId, models, metric) {
    const wrap = $(containerId);
    clearNode(wrap);
    if (!Array.isArray(models) || !models.length) {
      wrap.appendChild(el('div', 'empty-note', '当前时间范围内暂无模型消耗'));
      return;
    }

    const total = models.reduce((sum, m) => sum + (metric === 'cost' ? m.estCostUsd : m.totalTokens), 0);
    if (total <= 0) {
      wrap.appendChild(el('div', 'empty-note', '当前时间范围内暂无模型消耗'));
      return;
    }

    const sorted = [...models].sort((a, b) => (
      metric === 'cost' ? b.estCostUsd - a.estCostUsd : b.totalTokens - a.totalTokens
    ));

    const size = 120;
    const cx = size / 2;
    const cy = size / 2;
    const r = 46;
    const strokeW = 11;
    const circ = 2 * Math.PI * r;

    const svgWrap = el('div', 'donut-svg-wrap');
    const svg = svgEl('svg', { viewBox: `0 0 ${size} ${size}`, role: 'img', 'aria-label': metric === 'cost' ? '预估费用分布环形图' : 'Token 分布环形图' });

    // Background track ring
    svg.appendChild(svgEl('circle', {
      cx, cy, r, fill: 'none', stroke: 'var(--heat-0)', 'stroke-width': strokeW,
    }));

    let offset = 0;
    const gapLen = sorted.length > 1 ? 2.5 : 0;
    const legend = el('div', 'donut-legend');

    sorted.forEach((m, idx) => {
      const val = metric === 'cost' ? m.estCostUsd : m.totalTokens;
      const frac = val / total;
      const color = MODEL_PALETTE[idx % MODEL_PALETTE.length];
      const segLen = Math.max(0, frac * circ - gapLen);

      if (segLen > 0) {
        const seg = svgEl('circle', {
          cx, cy, r,
          fill: 'none',
          stroke: color,
          'stroke-width': strokeW,
          'stroke-dasharray': `${segLen.toFixed(2)} ${(circ - segLen).toFixed(2)}`,
          'stroke-dashoffset': (-offset).toFixed(2),
          transform: `rotate(-90 ${cx} ${cy})`,
          class: 'svg-interactive',
        });
        bindTooltip(seg, m.family, [
          `Token: ${fmtTokens(m.totalTokens)} (${(m.tokenShare * 100).toFixed(1)}%)`,
          `预估费用: ${fmtUsd(m.estCostUsd)} (${(m.costShare * 100).toFixed(1)}%)`,
          `调用 ${m.turns} 轮 · 缓存命中 ${fmtPct(m.cacheHitRate)}`,
        ]);
        svg.appendChild(seg);
      }
      offset += frac * circ;

      const row = el('div', 'legend-row');
      const dot = el('span', 'dot');
      dot.style.background = color;
      row.appendChild(dot);
      row.appendChild(el('span', 'legend-name', m.family));
      row.appendChild(el('span', 'legend-val', metric === 'cost' ? fmtUsd(m.estCostUsd) : fmtTokens(m.totalTokens)));
      row.appendChild(el('span', 'legend-pct', `${(frac * 100).toFixed(1)}%`));
      bindTooltip(row, m.family, [
        `新输入 ${fmtTokens(m.inputTokens)} / 缓存 ${fmtTokens(m.cacheReadTokens)} / 输出 ${fmtTokens(m.outputTokens)}`,
        `调用 ${m.turns} 轮 · 成功率 ${(m.successRate * 100).toFixed(1)}%`,
      ]);
      legend.appendChild(row);
    });

    const centerVal = svgEl('text', {
      x: cx, y: cy + 2, 'text-anchor': 'middle',
      'font-size': 13.5, 'font-weight': 750, fill: 'var(--fg-primary)',
    });
    centerVal.textContent = metric === 'cost' ? fmtUsd(total) : fmtTokens(total);
    svg.appendChild(centerVal);

    const centerLbl = svgEl('text', {
      x: cx, y: cy + 16, 'text-anchor': 'middle',
      'font-size': 9.5, fill: 'var(--fg-muted)',
    });
    centerLbl.textContent = metric === 'cost' ? '预估费用 (USD)' : 'Token';
    svg.appendChild(centerLbl);

    svgWrap.appendChild(svg);
    wrap.appendChild(svgWrap);
    wrap.appendChild(legend);
  }

  // Row 5: Stacked Daily Bar Chart
  function renderDailyBars(daily14) {
    const box = $('daily-bar-box');
    clearNode(box);
    const slice = Array.isArray(daily14) ? daily14.slice(-activeBarDays) : [];
    if (!slice.length) {
      box.appendChild(el('div', 'empty-note', '暂无每日柱状图数据'));
      return;
    }

    const W = 680;
    const H = 118;
    const padL = 44;
    const padR = 10;
    const padT = 16;
    const padB = 20;
    const innerW = W - padL - padR;
    const innerH = H - padT - padB;
    const maxTok = Math.max(1000, ...slice.map((d) => d.totalTokens || 0));

    const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': '每日用量堆叠柱状图' });

    for (const frac of [0, 0.5, 1]) {
      const y = padT + innerH * (1 - frac);
      svg.appendChild(svgEl('line', {
        x1: padL, y1: y.toFixed(1), x2: W - padR, y2: y.toFixed(1),
        stroke: 'var(--fg-muted)', 'stroke-opacity': 0.16, 'stroke-width': 1,
      }));
      const lbl = svgEl('text', {
        x: padL - 6, y: (y + 3.5).toFixed(1),
        'text-anchor': 'end', 'font-size': 9.5, fill: 'var(--fg-muted)',
      });
      lbl.textContent = fmtTokens(maxTok * frac);
      svg.appendChild(lbl);
    }

    const slotW = innerW / slice.length;
    const barW = Math.min(30, slotW * 0.58);

    slice.forEach((d, idx) => {
      const cx = padL + slotW * idx + slotW / 2;
      const x = cx - barW / 2;
      const total = d.totalTokens || 0;
      const g = svgEl('g', { class: 'svg-interactive' });

      if (total > 0) {
        const totalH = Math.max(3, (total / maxTok) * innerH);
        const hOut = (d.outputTokens / total) * totalH;
        const hCache = (d.cacheReadTokens / total) * totalH;
        const hIn = Math.max(0, totalH - hOut - hCache);
        const baseY = padT + innerH;

        // Bottom: cache read (teal), middle: new input (blue), top: output (amber)
        let curY = baseY;
        if (hCache > 0.4) {
          curY -= hCache;
          g.appendChild(svgEl('rect', { x, y: curY, width: barW, height: hCache, rx: 2, fill: '#14b8a6', opacity: 0.85 }));
        }
        if (hIn > 0.4) {
          curY -= hIn;
          g.appendChild(svgEl('rect', { x, y: curY, width: barW, height: hIn, rx: 2, fill: '#3b82f6', opacity: 0.92 }));
        }
        if (hOut > 0.4) {
          curY -= hOut;
          g.appendChild(svgEl('rect', { x, y: curY, width: barW, height: hOut, rx: 2, fill: '#eab308', opacity: 0.95 }));
        }

        const topLbl = svgEl('text', {
          x: cx.toFixed(1), y: (baseY - totalH - 4).toFixed(1),
          'text-anchor': 'middle', 'font-size': 9, fill: 'var(--fg-secondary)',
        });
        topLbl.textContent = fmtTokens(total);
        g.appendChild(topLbl);
      } else {
        g.appendChild(svgEl('rect', {
          x, y: padT + innerH - 2, width: barW, height: 2, rx: 1, fill: 'var(--heat-0)',
        }));
      }

      // Invisible full-height hover column for smooth tooltip
      const hit = svgEl('rect', {
        x: padL + slotW * idx, y: padT, width: slotW, height: innerH, fill: 'transparent',
      });
      g.appendChild(hit);
      bindTooltip(g, `${d.date} 每日消耗`, [
        `总 Token: ${fmtTokens(total)} (${d.turns} 轮)`,
        `新输入: ${fmtTokens(d.inputTokens)} · 缓存: ${fmtTokens(d.cacheReadTokens)}`,
        `模型输出: ${fmtTokens(d.outputTokens)} · 预估 ${fmtUsd(d.estCostUsd)}`,
      ]);
      svg.appendChild(g);

      const isToday = idx === slice.length - 1;
      const dayLbl = svgEl('text', {
        x: cx.toFixed(1), y: H - 6,
        'text-anchor': 'middle', 'font-size': 9.5,
        fill: isToday ? 'var(--fg-primary)' : 'var(--fg-muted)',
        'font-weight': isToday ? 650 : 400,
      });
      dayLbl.textContent = isToday ? '今日' : d.short;
      svg.appendChild(dayLbl);
    });

    box.appendChild(svg);
  }

  // Row 6: Selectable Session Context Inspector + Context Curve
  function contextHealth(cur) {
    if (!cur) return { label: '无数据', cls: 'pill-model' };
    if (cur.currentContextTokens >= 300000 || cur.checkpoints >= 4) {
      return { label: '上下文偏大 · 建议 /compact', cls: 'pill-hot' };
    }
    if (cur.currentContextTokens >= 150000 || cur.checkpoints >= 2) {
      return { label: '上下文较高', cls: 'pill-warn' };
    }
    return { label: '上下文健康', cls: 'pill-ok' };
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

    const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': '上下文窗口变化曲线' });
    const defs = svgEl('defs');
    const grad = svgEl('linearGradient', { id: 'ctx-area-grad', x1: '0', y1: '0', x2: '0', y2: '1' });
    grad.appendChild(svgEl('stop', { offset: '0%', 'stop-color': '#3b82f6', 'stop-opacity': '0.32' }));
    grad.appendChild(svgEl('stop', { offset: '100%', 'stop-color': '#3b82f6', 'stop-opacity': '0.02' }));
    defs.appendChild(grad);
    svg.appendChild(defs);

    for (const frac of [0, 0.5, 1]) {
      const y = padT + innerH * (1 - frac);
      svg.appendChild(svgEl('line', {
        x1: padL, y1: y.toFixed(1), x2: W - padR, y2: y.toFixed(1),
        stroke: 'var(--fg-muted)', 'stroke-opacity': 0.16, 'stroke-width': 1,
      }));
      const lbl = svgEl('text', {
        x: padL - 6, y: (y + 3.5).toFixed(1),
        'text-anchor': 'end', 'font-size': 9.5, fill: 'var(--fg-muted)',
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
      const areaD = `${lineD} L${pts[pts.length - 1].x.toFixed(1)},${(padT + innerH).toFixed(1)} L${pts[0].x.toFixed(1)},${(padT + innerH).toFixed(1)} Z`;
      svg.appendChild(svgEl('path', { d: areaD, fill: 'url(#ctx-area-grad)' }));
      svg.appendChild(svgEl('path', {
        d: lineD, fill: 'none', stroke: '#3b82f6', 'stroke-width': 2,
        'stroke-linejoin': 'round', 'stroke-linecap': 'round',
      }));
    }

    for (const { x, y, p } of pts) {
      const isCp = Boolean(p.afterCheckpoint);
      const dot = svgEl('circle', {
        cx: x.toFixed(1),
        cy: y.toFixed(1),
        r: isCp ? 4.5 : (pts.length <= 22 ? 3 : 2.1),
        fill: isCp ? '#eab308' : '#60a5fa',
        stroke: isCp ? '#ffffff' : 'none',
        'stroke-width': isCp ? 1 : 0,
        class: 'svg-interactive',
      });
      bindTooltip(dot, `第 ${p.turn} 轮${isCp ? ' · 压缩后' : ''}`, [
        `模型: ${p.model || '-'}`,
        `上下文: ${fmtTokens(p.contextTokens)} (新入 ${fmtTokens(p.inputTokens)} / 缓存 ${fmtTokens(p.cacheReadTokens)})`,
        `输出: ${fmtTokens(p.outputTokens)} · 预估 ${fmtUsd(p.estCostUsd)}`,
      ]);
      svg.appendChild(dot);
    }

    const firstTurn = series[0].turn;
    const lastTurn = series[series.length - 1].turn;
    const xStart = svgEl('text', { x: padL, y: H - 5, 'font-size': 9.5, fill: 'var(--fg-muted)' });
    xStart.textContent = `第 ${firstTurn} 轮`;
    svg.appendChild(xStart);

    const xEnd = svgEl('text', { x: W - padR, y: H - 5, 'text-anchor': 'end', 'font-size': 9.5, fill: 'var(--fg-muted)' });
    xEnd.textContent = `第 ${lastTurn} 轮`;
    svg.appendChild(xEnd);

    box.appendChild(svg);
  }

  function visibleConversations(data) {
    const all = data.conversations || [];
    if (showSubagents) return all;
    const primaries = all.filter((c) => !c.isSubagent || c.conversationId === data.currentConversationId);
    return primaries.length ? primaries : all;
  }

  function renderSessionPickerAndInspector(data) {
    const sel = $('conv-selector');
    const hostConvId = (window.sidecar && window.sidecar.conversationId) || '';
    const list = visibleConversations(data);

    // Rebuild selector options only when list changed and dropdown is not focused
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
    if (document.activeElement !== sel && data.currentConversationId) {
      sel.value = data.currentConversationId;
    }

    const btnHost = $('btn-host-conv');
    const btnOpen = $('btn-open-conv');
    const canSwitchHost = Boolean(hostConvId && hostConvId !== data.currentConversationId);
    btnHost.classList.toggle('hidden', !canSwitchHost);

    const canJump = Boolean(
      data.currentConversationId &&
      window.sidecar &&
      window.sidecar.ui &&
      typeof window.sidecar.ui.toggleConversation === 'function'
    );
    btnOpen.classList.toggle('hidden', !canJump);

    const cur = data.current;
    if (!cur) {
      $('conv-heading').textContent = '选中会话上下文';
      $('conv-title-text').textContent = '未检测到本地会话记录';
      $('conv-subtitle').textContent = '-';
      $('conv-health-badge').textContent = '无数据';
      $('conv-health-badge').className = 'pill pill-model';
      $('c-ctx').textContent = '-';
      $('c-peak').textContent = '峰值 -';
      $('c-total').textContent = '-';
      $('c-share').textContent = '占总记录 0%';
      $('c-cache-rate').textContent = '-';
      $('c-cache-tok').textContent = '缓存 -';
      $('c-cost').textContent = '-';
      $('c-cp').textContent = '0 压缩 · 0 轮';
      $('cache-bar-label').textContent = '0%';
      $('cache-bar-fill').style.width = '0%';
      renderContextCurve([]);
      return;
    }

    const isHost = hostConvId && cur.conversationId === hostConvId;
    $('conv-heading').textContent = isHost ? '当前窗口会话上下文' : '选中会话上下文';
    $('conv-title-text').textContent = cur.title;
    $('conv-title-text').title = cur.title;
    $('conv-subtitle').textContent = `${cur.latestModel} · ${cur.userPrompts} 次提问 · 最近活跃 ${fmtTimeAgo(cur.lastActivityMs)}`;

    const h = contextHealth(cur);
    $('conv-health-badge').textContent = h.label;
    $('conv-health-badge').className = `pill ${h.cls}`;

    $('c-ctx').textContent = fmtTokens(cur.currentContextTokens);
    $('c-peak').textContent = `峰值 ${fmtTokens(cur.peakContextTokens)}`;
    $('c-total').textContent = fmtTokens(cur.totalTokens);
    $('c-share').textContent = `占累计总量 ${fmtPct(cur.tokenShareAll)}`;
    $('c-cache-rate').textContent = fmtPct(cur.cacheHitRate);
    $('c-cache-tok').textContent = `缓存读取 ${fmtTokens(cur.totalCacheReadTokens)}`;
    $('c-cost').textContent = fmtUsd(cur.estCostUsd);
    $('c-cp').textContent = `${cur.checkpoints} 次压缩 · ${cur.turns} 轮`;

    const pct = Math.max(0, Math.min(100, cur.cacheHitRate * 100));
    $('cache-bar-label').textContent = `${pct.toFixed(1)}% (${fmtTokens(cur.totalCacheReadTokens)} / ${fmtTokens(cur.totalPromptTokens)})`;
    $('cache-bar-fill').style.width = `${pct.toFixed(1)}%`;

    renderContextCurve(cur.contextSeries || []);
  }

  // Row 7: Conversation Token Consumption Ranking
  function renderRanking(data) {
    const wrap = $('rank-list');
    clearNode(wrap);
    const allTotal = data.conversations || [];
    const baseList = showSubagents ? allTotal : allTotal.filter((c) => !c.isSubagent);
    const subagentCount = allTotal.length - allTotal.filter((c) => !c.isSubagent).length;
    const q = searchQuery.trim().toLowerCase();
    const filtered = q
      ? baseList.filter((c) => (
        c.title.toLowerCase().includes(q) ||
        (c.promptPreview && c.promptPreview.toLowerCase().includes(q)) ||
        c.latestModel.toLowerCase().includes(q)
      ))
      : baseList;

    $('rank-count').textContent = q
      ? `匹配 ${filtered.length} / ${baseList.length} 个会话`
      : (showSubagents
        ? `共 ${baseList.length} 个会话（含 ${subagentCount} 个子代理）`
        : `${baseList.length} 个主会话（已隐藏 ${subagentCount} 个子代理）`);

    if (!filtered.length) {
      wrap.appendChild(el('div', 'empty-note', q ? '没有匹配的会话' : '暂无会话记录'));
      return;
    }

    const sorted = [...filtered].sort((a, b) => (b[activeSort] || 0) - (a[activeSort] || 0));
    const maxMetric = Math.max(1, sorted[0][activeSort] || 1);
    const hostConvId = (window.sidecar && window.sidecar.conversationId) || '';
    const canJump = Boolean(window.sidecar && window.sidecar.ui && typeof window.sidecar.ui.toggleConversation === 'function');

    sorted.slice(0, 30).forEach((c, idx) => {
      const rank = idx + 1;
      const isSelected = c.conversationId === data.currentConversationId;
      const row = el('div', `rank-row${isSelected ? ' selected' : ''}`);
      row.addEventListener('click', () => {
        selectedConvId = c.conversationId;
        void fetchAndRender();
      });

      const medalCls = rank <= 3 ? `rank-medal m-${rank}` : 'rank-medal';
      row.appendChild(el('span', medalCls, `#${rank}`));

      const main = el('div', 'rank-main');
      const topLine = el('div', 'rank-top-line');
      if (c.conversationId === hostConvId) {
        topLine.appendChild(el('span', 'pill pill-safe', '当前'));
      } else if (c.isSubagent) {
        topLine.appendChild(el('span', 'pill pill-model', '子代理'));
      }
      const titleNode = el('span', 'rank-title', c.title);
      titleNode.title = c.title;
      topLine.appendChild(titleNode);
      main.appendChild(topLine);

      const barTrack = el('div', 'rank-bar-track');
      const barFill = el('div', 'rank-bar-fill');
      const barPct = activeSort === 'lastActivityMs'
        ? Math.max(4, c.tokenShareAll * 100)
        : Math.max(3, ((c[activeSort] || 0) / maxMetric) * 100);
      barFill.style.width = `${Math.min(100, barPct).toFixed(1)}%`;
      barTrack.appendChild(barFill);
      main.appendChild(barTrack);

      const meta = el('div', 'rank-meta');
      meta.appendChild(el('span', 'pill pill-model', c.latestFamily));
      meta.appendChild(el('span', '', `上下文 ${fmtTokens(c.currentContextTokens)}`));
      meta.appendChild(el('span', '', `${c.turns} 轮 · 命中 ${fmtPct(c.cacheHitRate)}`));
      meta.appendChild(el('span', '', `预估 ${fmtUsd(c.estCostUsd)} · ${fmtTimeAgo(c.lastActivityMs)}`));
      main.appendChild(meta);
      row.appendChild(main);

      const right = el('div', 'rank-right');
      const primaryVal = activeSort === 'currentContextTokens'
        ? fmtTokens(c.currentContextTokens)
        : (activeSort === 'totalOutputTokens' ? fmtTokens(c.totalOutputTokens) : fmtTokens(c.totalTokens));
      right.appendChild(el('span', 'rank-val', primaryVal));
      right.appendChild(el('span', 'rank-pct', `占总计 ${fmtPct(c.tokenShareAll)}`));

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

  function renderAll(data) {
    lastData = data;
    const rangeLabel = RANGE_LABELS[activeRange] || '累计';
    $('donut-token-range').textContent = rangeLabel;
    $('donut-cost-range').textContent = rangeLabel;

    renderKpis(data);
    renderHeatmap(data.heatmap);
    renderModelTimeline(data.modelTimeline);

    const rangeModels = (data.summary && data.summary[activeRange] && data.summary[activeRange].models) || [];
    renderDonut('donut-tokens', rangeModels, 'tokens');
    renderDonut('donut-cost', rangeModels, 'cost');
    renderDailyBars(data.daily14 || []);
    renderSessionPickerAndInspector(data);
    renderRanking(data);

    if (data.pluginMeta) {
      const ver = data.pluginMeta.version ? `v${data.pluginMeta.version}` : 'v1.1.0';
      const sha = data.pluginMeta.installedShort ? ` (${data.pluginMeta.installedShort})` : '';
      $('plugin-ver').textContent = `${ver}${sha}`;
    }
    $('updated-at').textContent = `上次刷新：${fmtClock(data.generatedAt)}`;
  }

  function showUpdateBanner(msg, tone = 'info', autoHideMs = 0) {
    const banner = $('update-banner');
    const txt = $('update-banner-text');
    if (updateHideTimer) {
      clearTimeout(updateHideTimer);
      updateHideTimer = null;
    }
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
    if (autoHideMs > 0) {
      updateHideTimer = setTimeout(() => {
        showUpdateBanner('');
      }, autoHideMs);
    }
  }

  async function waitForSidecarReload(prevPid) {
    const deadline = Date.now() + 14000;
    // Brief wait so the old sidecar can exit before polling
    await new Promise((r) => setTimeout(r, 450));
    while (Date.now() < deadline) {
      try {
        const res = await fetch('/healthz', { cache: 'no-store' });
        if (res.ok) {
          const info = await res.json().catch(() => ({}));
          if (!prevPid || !info.pid || info.pid !== prevPid) {
            return true;
          }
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
      if (h.ok) {
        const j = await h.json().catch(() => ({}));
        prevPid = Number(j.pid) || 0;
      }
    } catch {}

    try {
      const fetcher = (window.sidecar && window.sidecar.fetch) ? window.sidecar.fetch : fetch;
      const res = await fetcher('/api/update/apply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (!data.ok) {
        showUpdateBanner(data.error || '更新失败，请稍后重试', 'err');
        return;
      }
      if (!data.updated) {
        showUpdateBanner(data.message || '已是最新版本', 'ok', 4500);
        return;
      }
      showUpdateBanner(data.message || '更新成功，正在热重载…', 'ok');
      if (data.needsRestart) {
        const reconnected = await waitForSidecarReload(prevPid);
        if (!reconnected) {
          showUpdateBanner('更新已写入完成！核心服务正在重启，请关闭并重新打开本侧边栏即可加载新版。', 'ok');
          return;
        }
      } else {
        await new Promise((r) => setTimeout(r, 400));
      }
      window.location.reload();
    } catch (err) {
      showUpdateBanner(`一键更新失败：${err && err.message ? err.message : String(err)}`, 'err');
    } finally {
      updating = false;
      btn.disabled = false;
      lbl.textContent = '热更新';
    }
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

  async function fetchAndRender() {
    try {
      const fetcher = (window.sidecar && window.sidecar.fetch) ? window.sidecar.fetch : fetch;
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
      showError(`读取本地用量失败：${err && err.message ? err.message : String(err)}`);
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

  function schedulePoll() {
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = setInterval(() => {
      if (autoRefresh && !document.hidden) void fetchAndRender();
    }, POLL_MS);
  }

  function init() {
    let savedTheme = 'dark';
    try {
      const t = localStorage.getItem(THEME_STORAGE_KEY);
      if (t === 'light' || t === 'dark') savedTheme = t;
    } catch {}
    applyGlassTheme(savedTheme);

    $('btn-theme').addEventListener('click', () => {
      const cur = document.documentElement.getAttribute('data-glass-theme');
      applyGlassTheme(cur === 'dark' ? 'light' : 'dark');
    });

    $('btn-refresh').addEventListener('click', () => void fetchAndRender());

    $('btn-update').addEventListener('click', () => void triggerHotUpdate());

    $('btn-update-close').addEventListener('click', () => showUpdateBanner(''));

    $('btn-auto').addEventListener('click', () => {
      autoRefresh = !autoRefresh;
      const btn = $('btn-auto');
      btn.textContent = autoRefresh ? '实时' : '暂停';
      btn.classList.toggle('active', autoRefresh);
    });

    bindSegmented('range', (val) => {
      activeRange = val || 'allTime';
      if (lastData) renderAll(lastData);
    });

    bindSegmented('heat', (val) => {
      activeHeatMetric = val || 'tokens';
      if (lastData) renderHeatmap(lastData.heatmap);
    });

    bindSegmented('bars', (val) => {
      activeBarDays = Number(val) === 7 ? 7 : 14;
      if (lastData) renderDailyBars(lastData.daily14 || []);
    });

    bindSegmented('sort', (val) => {
      activeSort = val || 'totalTokens';
      if (lastData) renderRanking(lastData);
    });

    $('conv-selector').addEventListener('change', (ev) => {
      selectedConvId = ev.target.value || '';
      void fetchAndRender();
    });

    $('btn-host-conv').addEventListener('click', () => {
      if (window.sidecar && window.sidecar.conversationId) {
        selectedConvId = window.sidecar.conversationId;
        void fetchAndRender();
      }
    });

    $('btn-open-conv').addEventListener('click', () => {
      if (lastData && lastData.currentConversationId && window.sidecar?.ui?.toggleConversation) {
        window.sidecar.ui.toggleConversation(lastData.currentConversationId);
      }
    });

    $('rank-search').addEventListener('input', (ev) => {
      searchQuery = ev.target.value || '';
      if (lastData) renderRanking(lastData);
    });

    $('btn-subagents').addEventListener('click', () => {
      showSubagents = !showSubagents;
      $('btn-subagents').classList.toggle('active', showSubagents);
      if (lastData) {
        renderSessionPickerAndInspector(lastData);
        renderRanking(lastData);
      }
    });

    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && autoRefresh) void fetchAndRender();
    });

    schedulePoll();
    void fetchAndRender();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
