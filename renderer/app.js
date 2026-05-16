const el = (id) => document.getElementById(id);
const fmt = (n) => (n || 0).toLocaleString('en-US');
const SVG_NS = 'http://www.w3.org/2000/svg';

let currentRange = 7;
let currentSnapshot = null;

function setLiveDot() {
  const d = el('liveDot');
  d.classList.add('live');
  clearTimeout(setLiveDot._t);
  setLiveDot._t = setTimeout(() => d.classList.remove('live'), 800);
}

function render(snap) {
  if (!snap) return;
  currentSnapshot = snap;

  const t = new Date(snap.generatedAt);
  el('lastUpdate').textContent = 'updated ' + t.toLocaleTimeString();
  setLiveDot();

  // Claude current
  if (snap.claudeCurrent) {
    const c = snap.claudeCurrent;
    el('claudeTokens').textContent = fmt(c.tokens);
    el('claudeModel').textContent = c.model || '—';
    el('claudeBreakdown').innerHTML = `
      <span>in <b>${fmt(c.inputTokens)}</b></span>
      <span>out <b>${fmt(c.outputTokens)}</b></span>
      <span>cache-r <b>${fmt(c.cacheRead)}</b></span>
      <span>cache-w <b>${fmt(c.cacheCreate)}</b></span>
    `;
    updateCtxBar('claude', c.contextTokens || 0, snap.config);
    const ago = humanAgo(c.lastTs);
    el('claudeMeta').textContent = `${c.cwd || ''} · ${ago}`;
    el('claudeMeta').title = c.cwd || '';
  } else {
    el('claudeTokens').textContent = '0';
    el('claudeBreakdown').innerHTML = '';
    updateCtxBar('claude', 0, snap.config);
    el('claudeMeta').textContent = 'no active session';
  }

  // Codex current
  if (snap.codexCurrent) {
    const x = snap.codexCurrent;
    el('codexTokens').textContent = fmt(x.tokens);
    el('codexModel').textContent = x.model || '—';
    el('codexBreakdown').innerHTML = `<span>thread <b>${(x.threadId || '').slice(0, 8)}</b></span>`;
    updateCtxBar('codex', x.tokens || 0, snap.config);
    const ago = humanAgo(x.updated_at);
    el('codexMeta').textContent = `${x.cwd || ''} · ${ago}`;
    el('codexMeta').title = x.cwd || '';
  } else {
    el('codexTokens').textContent = '0';
    el('codexBreakdown').innerHTML = '';
    updateCtxBar('codex', 0, snap.config);
    el('codexMeta').textContent = 'no active session';
  }

  if (snap.config) syncSettings(snap.config);
  if (snap.recentWarnings) renderWarnings(snap.recentWarnings);

  // Today
  el('todayDate').textContent = snap.today.day;
  el('todayClaude').textContent = fmt(snap.today.claude);
  el('todayCodex').textContent = fmt(snap.today.codex);
  el('todayTotal').textContent = fmt(snap.today.claude + snap.today.codex);

  drawChart(snap.days, currentRange);

  // Footer paths
  el('paths').textContent = `~/.claude/projects · ~/.codex/state_5.sqlite · sessions: ${snap.totals.claudeSessions} Claude / ${snap.totals.codexThreads} Codex`;
}

function humanAgo(ms) {
  if (!ms) return '';
  const s = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (s < 5) return 'just now';
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  return `${d}d ago`;
}

function drawChart(days, range) {
  const data = days.slice(-range);
  const host = el('chart');
  host.innerHTML = '';

  const w = host.clientWidth || 800;
  const h = 240;
  const padL = 50, padR = 12, padT = 14, padB = 30;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

  const max = Math.max(1, ...data.map(d => d.claude + d.codex));
  const niceMax = niceCeil(max);

  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.style.width = '100%';
  svg.style.height = h + 'px';

  // gridlines + y labels
  for (let i = 0; i <= 4; i++) {
    const y = padT + (plotH * i) / 4;
    const val = Math.round(niceMax * (1 - i / 4));
    const line = document.createElementNS(SVG_NS, 'line');
    line.setAttribute('x1', padL);
    line.setAttribute('x2', w - padR);
    line.setAttribute('y1', y);
    line.setAttribute('y2', y);
    line.setAttribute('stroke', '#30363d');
    line.setAttribute('stroke-width', '1');
    line.setAttribute('stroke-dasharray', i === 4 ? '0' : '2 3');
    svg.appendChild(line);

    const text = document.createElementNS(SVG_NS, 'text');
    text.setAttribute('x', padL - 6);
    text.setAttribute('y', y + 4);
    text.setAttribute('text-anchor', 'end');
    text.setAttribute('fill', '#8b949e');
    text.setAttribute('font-size', '10');
    text.setAttribute('font-family', 'ui-monospace, Consolas, monospace');
    text.textContent = compact(val);
    svg.appendChild(text);
  }

  const barW = plotW / data.length;
  const innerW = Math.max(2, barW * 0.7);
  const offset = (barW - innerW) / 2;

  data.forEach((d, i) => {
    const x = padL + i * barW + offset;
    const claudeH = (d.claude / niceMax) * plotH;
    const codexH = (d.codex / niceMax) * plotH;

    if (claudeH > 0) {
      const r1 = document.createElementNS(SVG_NS, 'rect');
      r1.setAttribute('x', x);
      r1.setAttribute('y', padT + plotH - claudeH - codexH);
      r1.setAttribute('width', innerW);
      r1.setAttribute('height', claudeH);
      r1.setAttribute('fill', '#d97757');
      r1.setAttribute('rx', '1');
      const t1 = document.createElementNS(SVG_NS, 'title');
      t1.textContent = `${d.day} · Claude ${fmt(d.claude)}`;
      r1.appendChild(t1);
      svg.appendChild(r1);
    }
    if (codexH > 0) {
      const r2 = document.createElementNS(SVG_NS, 'rect');
      r2.setAttribute('x', x);
      r2.setAttribute('y', padT + plotH - codexH);
      r2.setAttribute('width', innerW);
      r2.setAttribute('height', codexH);
      r2.setAttribute('fill', '#4ade80');
      r2.setAttribute('rx', '1');
      const t2 = document.createElementNS(SVG_NS, 'title');
      t2.textContent = `${d.day} · Codex ${fmt(d.codex)}`;
      r2.appendChild(t2);
      svg.appendChild(r2);
    }

    // x-axis labels: only every Nth depending on range
    const show = range <= 7 ? true : (i % Math.ceil(range / 8) === 0);
    if (show) {
      const lbl = document.createElementNS(SVG_NS, 'text');
      const mmdd = d.day.slice(5);
      lbl.setAttribute('x', x + innerW / 2);
      lbl.setAttribute('y', h - 10);
      lbl.setAttribute('text-anchor', 'middle');
      lbl.setAttribute('fill', '#8b949e');
      lbl.setAttribute('font-size', '10');
      lbl.setAttribute('font-family', 'ui-monospace, Consolas, monospace');
      lbl.textContent = mmdd;
      svg.appendChild(lbl);
    }
  });

  host.appendChild(svg);
}

function compact(n) {
  if (n >= 1e9) return (n / 1e9).toFixed(1) + 'B';
  if (n >= 1e6) return (n / 1e6).toFixed(1) + 'M';
  if (n >= 1e3) return (n / 1e3).toFixed(1) + 'k';
  return String(n);
}

function niceCeil(v) {
  if (v <= 0) return 1;
  const pow = Math.pow(10, Math.floor(Math.log10(v)));
  const n = v / pow;
  let factor;
  if (n <= 1) factor = 1;
  else if (n <= 2) factor = 2;
  else if (n <= 5) factor = 5;
  else factor = 10;
  return factor * pow;
}

// Toggles
document.querySelectorAll('.toggle').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.toggle').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    currentRange = parseInt(btn.dataset.range, 10);
    if (currentSnapshot) drawChart(currentSnapshot.days, currentRange);
  });
});

window.addEventListener('resize', () => {
  if (currentSnapshot) drawChart(currentSnapshot.days, currentRange);
});

function updateCtxBar(tool, tokens, config) {
  const fillId = tool === 'claude' ? 'claudeCtxFill' : 'codexCtxFill';
  const textId = tool === 'claude' ? 'claudeCtxText' : 'codexCtxText';
  const fillEl = el(fillId);
  const textEl = el(textId);
  if (!fillEl || !textEl) return;
  const warnAt = (config && config.warnAt) || 150000;
  const criticalAt = (config && config.criticalAt) || 180000;
  const pct = Math.min(100, (tokens / criticalAt) * 100);
  fillEl.style.width = pct + '%';
  fillEl.classList.remove('warn', 'critical');
  if (tokens >= criticalAt) fillEl.classList.add('critical');
  else if (tokens >= warnAt) fillEl.classList.add('warn');
  else if (tool === 'codex') fillEl.classList.add('codex');
  textEl.textContent = fmt(tokens) + ' / ' + fmt(criticalAt);
}

function syncSettings(cfg) {
  const enabled = el('warnEnabled');
  const warnAt = el('warnAt');
  const critAt = el('criticalAt');
  const actMin = el('activeOnlyMin');
  const coolSec = el('cooldownSec');
  if (document.activeElement !== enabled) enabled.checked = !!cfg.warnEnabled;
  if (document.activeElement !== warnAt) warnAt.value = cfg.warnAt;
  if (document.activeElement !== critAt) critAt.value = cfg.criticalAt;
  if (actMin && document.activeElement !== actMin && cfg.activeOnlyMs !== undefined) {
    actMin.value = Math.round(cfg.activeOnlyMs / 60000);
  }
  if (coolSec && document.activeElement !== coolSec && cfg.globalCooldownMs !== undefined) {
    coolSec.value = Math.round(cfg.globalCooldownMs / 1000);
  }
}

function renderWarnings(list) {
  const feed = el('warningsFeed');
  if (!list || list.length === 0) {
    feed.innerHTML = '<div class="muted small">No warnings yet. The app will notify when a session\'s context approaches your threshold.</div>';
    return;
  }
  feed.innerHTML = list.map((w) => `
    <div class="warn-item ${w.level === 'critical' ? 'critical' : ''}">
      <span class="pill">${w.level}</span>
      <div class="body">
        <b>${w.tool === 'claude' ? 'Claude' : 'Codex'}</b>
        — ${fmt(w.contextTokens)} tokens
        — suggest <code>/${w.suggest}</code>
        <div class="muted small">${escapeHtml(w.cwd || '')}</div>
      </div>
      <span class="when">${humanAgo(w.at)}</span>
    </div>
  `).join('');
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[c]);
}

// Settings handlers
el('warnEnabled').addEventListener('change', (e) => {
  window.api.setSettings({ warnEnabled: e.target.checked });
});
let saveTimer = null;
function debouncedSettingsPatch(patch) {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => window.api.setSettings(patch), 400);
}
el('warnAt').addEventListener('input', (e) => {
  const v = parseInt(e.target.value, 10);
  if (Number.isFinite(v)) debouncedSettingsPatch({ warnAt: v });
});
el('criticalAt').addEventListener('input', (e) => {
  const v = parseInt(e.target.value, 10);
  if (Number.isFinite(v)) debouncedSettingsPatch({ criticalAt: v });
});
el('activeOnlyMin').addEventListener('input', (e) => {
  const v = parseInt(e.target.value, 10);
  if (Number.isFinite(v)) debouncedSettingsPatch({ activeOnlyMs: v * 60000 });
});
el('cooldownSec').addEventListener('input', (e) => {
  const v = parseInt(e.target.value, 10);
  if (Number.isFinite(v)) debouncedSettingsPatch({ globalCooldownMs: v * 1000 });
});
el('testNotif').addEventListener('click', () => window.api.testNotification());

// IPC wire-up
window.api.onSnapshot(render);
window.api.onWarning(() => {
  // Trigger a brief visual pulse on the live dot.
  setLiveDot();
});
window.api.getSnapshot().then(render);
window.api.getSettings().then((cfg) => syncSettings(cfg));

// "current session" ago string should update even without new events
setInterval(() => {
  if (!currentSnapshot) return;
  if (currentSnapshot.claudeCurrent) {
    const c = currentSnapshot.claudeCurrent;
    el('claudeMeta').textContent = `${c.cwd || ''} · ${humanAgo(c.lastTs)}`;
  }
  if (currentSnapshot.codexCurrent) {
    const x = currentSnapshot.codexCurrent;
    el('codexMeta').textContent = `${x.cwd || ''} · ${humanAgo(x.updated_at)}`;
  }
}, 5000);
