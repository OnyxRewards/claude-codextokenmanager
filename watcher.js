const fs = require('fs');
const path = require('path');
const os = require('os');
const { EventEmitter } = require('events');
const chokidar = require('chokidar');

let initSqlJs = null;
let SQL = null;
try { initSqlJs = require('sql.js'); } catch (e) {
  console.error('[watcher] sql.js not available:', e.message);
}

const HOME = os.homedir();
const CLAUDE_PROJECTS = path.join(HOME, '.claude', 'projects');
const CODEX_DB = path.join(HOME, '.codex', 'state_5.sqlite');

function dayKey(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function sumClaudeUsage(u) {
  if (!u) return 0;
  return (u.input_tokens || 0)
       + (u.output_tokens || 0)
       + (u.cache_creation_input_tokens || 0)
       + (u.cache_read_input_tokens || 0);
}

const DEFAULT_CONFIG = {
  warnEnabled: true,
  warnAt: 150_000,
  criticalAt: 180_000,
  // Only fire for sessions touched within this window (ms). Old sessions stay silent.
  activeOnlyMs: 10 * 60 * 1000,
  // Minimum gap between any two toast notifications (ms). Excess events still logged in feed.
  globalCooldownMs: 60_000,
  // Rearm only when context falls to this fraction of warnAt. Avoids false rearm
  // from a single low-cache message; requires a real /compact to drop below this.
  rearmFraction: 0.5,
};

class TokenWatcher extends EventEmitter {
  constructor(config = {}) {
    super();
    this.config = { ...DEFAULT_CONFIG, ...config };
    this.claudeFileOffsets = new Map();
    this.claudeSessions = new Map();
    this.codexThreads = new Map();
    this.codexLastTokens = new Map();
    this.daily = { claude: new Map(), codex: new Map() };
    this.lastEmit = 0;
    this.emitTimer = null;
    // Per-session warn state: key = "tool:id", value = {warn:bool, critical:bool}
    this.warnState = new Map();
    // Recent warnings: capped list, newest first
    this.recentWarnings = [];
    // Initial scan suppresses notifications (so we don't blast for historical sessions)
    this._initialDone = false;
    // Global throttle: timestamp of last emitted warn
    this._lastWarnAt = 0;
  }

  setConfig(patch) {
    this.config = { ...this.config, ...patch };
    this._scheduleEmit(true);
  }

  async start() {
    this._scanClaudeAll();
    await this._initSql();
    this._scanCodex(true);
    this._initialDone = true;

    if (fs.existsSync(CLAUDE_PROJECTS)) {
      this.watcher = chokidar.watch(path.join(CLAUDE_PROJECTS, '**', '*.jsonl'), {
        ignoreInitial: true,
        awaitWriteFinish: { stabilityThreshold: 250, pollInterval: 100 },
      });
      this.watcher.on('add', p => this._handleClaudeChange(p));
      this.watcher.on('change', p => this._handleClaudeChange(p));
      this.watcher.on('error', err => console.error('[watcher] chokidar error', err));
    }

    this.codexInterval = setInterval(() => this._scanCodex(false), 4000);
    this._scheduleEmit(true);
  }

  stop() {
    if (this.watcher) this.watcher.close();
    if (this.codexInterval) clearInterval(this.codexInterval);
  }

  _scheduleEmit(immediate) {
    if (immediate) {
      this.emit('update', this.snapshot());
      this.lastEmit = Date.now();
      return;
    }
    if (this.emitTimer) return;
    this.emitTimer = setTimeout(() => {
      this.emitTimer = null;
      this.emit('update', this.snapshot());
      this.lastEmit = Date.now();
    }, 300);
  }

  _scanClaudeAll() {
    if (!fs.existsSync(CLAUDE_PROJECTS)) return;
    let slugs;
    try { slugs = fs.readdirSync(CLAUDE_PROJECTS); } catch { return; }
    for (const slug of slugs) {
      const dir = path.join(CLAUDE_PROJECTS, slug);
      let stat;
      try { stat = fs.statSync(dir); } catch { continue; }
      if (!stat.isDirectory()) continue;
      let files;
      try { files = fs.readdirSync(dir); } catch { continue; }
      for (const f of files) {
        if (f.endsWith('.jsonl')) {
          this._readClaudeFile(path.join(dir, f), 0);
        }
      }
    }
  }

  _handleClaudeChange(filePath) {
    const offset = this.claudeFileOffsets.get(filePath) || 0;
    this._readClaudeFile(filePath, offset);
    this._scheduleEmit(false);
  }

  _readClaudeFile(filePath, fromOffset) {
    let stat;
    try { stat = fs.statSync(filePath); } catch { return; }
    if (stat.size <= fromOffset) {
      this.claudeFileOffsets.set(filePath, stat.size);
      return;
    }
    let buf;
    try {
      const fd = fs.openSync(filePath, 'r');
      buf = Buffer.alloc(stat.size - fromOffset);
      fs.readSync(fd, buf, 0, buf.length, fromOffset);
      fs.closeSync(fd);
    } catch (e) {
      console.error('[watcher] read fail', filePath, e.message);
      return;
    }

    const text = buf.toString('utf-8');
    const endsClean = text.endsWith('\n');
    const lines = text.split('\n');
    let consumedBytes = buf.length;

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const isLast = i === lines.length - 1;
      if (isLast && !endsClean) {
        consumedBytes = buf.length - Buffer.byteLength(line, 'utf-8');
        break;
      }
      if (isLast && endsClean && line === '') continue;
      if (!line.trim()) continue;
      this._processClaudeLine(line);
    }

    this.claudeFileOffsets.set(filePath, fromOffset + consumedBytes);
  }

  _processClaudeLine(line) {
    let obj;
    try { obj = JSON.parse(line); } catch { return; }
    if (obj.type !== 'assistant') return;
    const msg = obj.message;
    if (!msg || !msg.usage) return;
    const delta = sumClaudeUsage(msg.usage);
    if (delta <= 0) return;
    const sid = obj.sessionId || 'unknown';
    const ts = obj.timestamp ? new Date(obj.timestamp).getTime() : Date.now();
    if (!isFinite(ts)) return;

    const dk = dayKey(ts);
    this.daily.claude.set(dk, (this.daily.claude.get(dk) || 0) + delta);

    const sess = this.claudeSessions.get(sid) || { tokens: 0, model: null, cwd: null, lastTs: 0, inputTokens: 0, outputTokens: 0, cacheRead: 0, cacheCreate: 0, contextTokens: 0 };
    sess.tokens += delta;
    sess.inputTokens += (msg.usage.input_tokens || 0);
    sess.outputTokens += (msg.usage.output_tokens || 0);
    sess.cacheRead += (msg.usage.cache_read_input_tokens || 0);
    sess.cacheCreate += (msg.usage.cache_creation_input_tokens || 0);
    sess.model = msg.model || sess.model;
    sess.cwd = obj.cwd || sess.cwd;
    if (ts > sess.lastTs) sess.lastTs = ts;
    // Effective context size sent on THIS turn = input + cache_creation + cache_read.
    // Output is not part of the next-turn prompt, so excluded.
    sess.contextTokens = (msg.usage.input_tokens || 0)
                       + (msg.usage.cache_creation_input_tokens || 0)
                       + (msg.usage.cache_read_input_tokens || 0);
    this.claudeSessions.set(sid, sess);
    this._checkWarn('claude', sid, sess.contextTokens, {
      model: sess.model, cwd: sess.cwd, lastTs: sess.lastTs,
    });
  }

  _checkWarn(tool, id, contextTokens, meta) {
    if (!this.config.warnEnabled) return;
    const key = `${tool}:${id}`;
    const state = this.warnState.get(key) || { warn: false, critical: false };
    const { warnAt, criticalAt, activeOnlyMs, globalCooldownMs, rearmFraction } = this.config;
    const rearmAt = warnAt * rearmFraction;

    // Rearm: real /compact or /clear (context fell well below warnAt).
    if (contextTokens < rearmAt) {
      if (state.warn || state.critical) {
        state.warn = false;
        state.critical = false;
        this.warnState.set(key, state);
      }
      return;
    }

    let fired = null;
    if (contextTokens >= criticalAt && !state.critical) {
      state.critical = true;
      state.warn = true;
      fired = 'critical';
    } else if (contextTokens >= warnAt && !state.warn) {
      state.warn = true;
      fired = 'warn';
    }
    this.warnState.set(key, state);
    if (!fired || !this._initialDone) return;

    // Filter: only fire for sessions touched recently.
    const lastTs = meta.lastTs || 0;
    if (activeOnlyMs > 0 && lastTs > 0 && Date.now() - lastTs > activeOnlyMs) return;

    const evt = {
      tool,
      sessionId: id,
      level: fired,
      contextTokens,
      threshold: fired === 'critical' ? criticalAt : warnAt,
      model: meta.model || null,
      cwd: meta.cwd || null,
      at: Date.now(),
      suggest: fired === 'critical' ? 'clear' : 'compact',
    };
    // Always record in feed (so user can see history)
    this.recentWarnings.unshift(evt);
    if (this.recentWarnings.length > 20) this.recentWarnings.length = 20;
    this._scheduleEmit(true);

    // Global cooldown: suppress toast if too soon after previous.
    const now = Date.now();
    if (now - this._lastWarnAt < globalCooldownMs) {
      evt.throttled = true;
      return;
    }
    this._lastWarnAt = now;
    this.emit('warn', evt);
  }

  async _initSql() {
    if (SQL || !initSqlJs) return;
    try {
      const sqlJsDist = path.dirname(require.resolve('sql.js'));
      SQL = await initSqlJs({
        locateFile: (file) => path.join(sqlJsDist, file),
      });
    } catch (e) {
      console.error('[watcher] sql.js init fail', e.message);
    }
  }

  _scanCodex(initial) {
    if (!SQL || !fs.existsSync(CODEX_DB)) return;
    let db;
    try {
      const buf = fs.readFileSync(CODEX_DB);
      db = new SQL.Database(new Uint8Array(buf));
    } catch (e) {
      console.error('[watcher] codex db open fail', e.message);
      return;
    }
    let rows = [];
    try {
      const res = db.exec(
        'SELECT id, model, cwd, tokens_used, updated_at, updated_at_ms, created_at_ms, title FROM threads'
      );
      if (res.length > 0) {
        const cols = res[0].columns;
        for (const v of res[0].values) {
          const row = {};
          for (let i = 0; i < cols.length; i++) row[cols[i]] = v[i];
          rows.push(row);
        }
      }
    } catch (e) {
      console.error('[watcher] codex query fail', e.message);
      try { db.close(); } catch {}
      return;
    }
    try { db.close(); } catch {}

    let changed = false;
    for (const r of rows) {
      const last = this.codexLastTokens.get(r.id) || 0;
      const tokens = r.tokens_used || 0;
      const updatedMs = r.updated_at_ms || (r.updated_at ? r.updated_at * 1000 : Date.now());
      this.codexThreads.set(r.id, {
        tokens, model: r.model, cwd: r.cwd, updated_at: updatedMs, title: r.title,
      });
      const delta = tokens - last;
      if (delta > 0) {
        const dk = initial ? dayKey(updatedMs) : dayKey(Date.now());
        this.daily.codex.set(dk, (this.daily.codex.get(dk) || 0) + delta);
        changed = true;
      }
      this.codexLastTokens.set(r.id, tokens);
      if (!initial && delta > 0) {
        this._checkWarn('codex', r.id, tokens, {
          model: r.model, cwd: r.cwd, lastTs: updatedMs,
        });
      }
    }
    if (changed && !initial) this._scheduleEmit(false);
  }

  snapshot() {
    let claudeCurrent = null, cBest = 0;
    for (const [sid, s] of this.claudeSessions) {
      if (s.lastTs > cBest) { cBest = s.lastTs; claudeCurrent = { sessionId: sid, ...s }; }
    }
    let codexCurrent = null, xBest = 0;
    for (const [tid, t] of this.codexThreads) {
      if (t.updated_at > xBest) { xBest = t.updated_at; codexCurrent = { threadId: tid, ...t }; }
    }

    const days30 = [];
    const now = new Date();
    for (let i = 29; i >= 0; i--) {
      const d = new Date(now);
      d.setHours(0, 0, 0, 0);
      d.setDate(d.getDate() - i);
      const k = dayKey(d.getTime());
      days30.push({
        day: k,
        claude: this.daily.claude.get(k) || 0,
        codex: this.daily.codex.get(k) || 0,
      });
    }

    const today = dayKey(Date.now());
    return {
      generatedAt: Date.now(),
      today: {
        day: today,
        claude: this.daily.claude.get(today) || 0,
        codex: this.daily.codex.get(today) || 0,
      },
      claudeCurrent,
      codexCurrent,
      days: days30,
      totals: {
        claudeSessions: this.claudeSessions.size,
        codexThreads: this.codexThreads.size,
      },
      config: {
        warnEnabled: this.config.warnEnabled,
        warnAt: this.config.warnAt,
        criticalAt: this.config.criticalAt,
        activeOnlyMs: this.config.activeOnlyMs,
        globalCooldownMs: this.config.globalCooldownMs,
      },
      recentWarnings: this.recentWarnings.slice(0, 10),
    };
  }
}

module.exports = { TokenWatcher };
