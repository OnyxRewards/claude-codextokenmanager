<div align="center">
  <img src="assets/icon_128.png" width="96" height="96" alt="Token Monitor logo" />

  # Token Monitor

  **Live token-usage dashboard for [Claude Code](https://docs.anthropic.com/en/docs/claude-code) and [OpenAI Codex CLI](https://github.com/openai/codex).**

  Tracks every session in real time, with a 7d / 30d history chart. Lives quietly in your system tray, autostarts on login, and never touches the network.

  ![platform](https://img.shields.io/badge/platform-Windows-blue)
  ![electron](https://img.shields.io/badge/electron-33-47848f)
  ![license](https://img.shields.io/badge/license-MIT-green)
</div>

---

## What it does

- **Live counters** for the current Claude Code and Codex CLI sessions — updates as messages arrive.
- **Today total** — Claude tokens, Codex tokens, combined.
- **7-day / 30-day history chart** — stacked bars, one per day.
- **System tray icon** — close the window and it stays running in the background.
- **Autostart on login** — re-asserts itself every launch so a broken registry entry self-heals.

## Install (Windows)

1. Download the latest **`Token Monitor Setup x.y.z.exe`** from the [Releases](../../releases) page.
2. Double-click it. NSIS will install per-user (no admin prompt) into `%LOCALAPPDATA%\Programs\token-monitor`.
3. The app launches automatically and pins to your system tray. That's it.

> No account, no API key, no network calls. The app only reads existing local log files on your machine.

## How it works

Both CLIs already log every assistant message locally. Token Monitor watches those files:

| CLI | Source | What's read |
|---|---|---|
| Claude Code | `~/.claude/projects/{slug}/*.jsonl` | Per-message `usage` block (input / output / cache-read / cache-creation tokens) |
| Codex CLI | `~/.codex/state_5.sqlite` (table `threads`) | Pre-aggregated `tokens_used` per session, polled every 4s |

Claude logs are tailed with [`chokidar`](https://www.npmjs.com/package/chokidar); the Codex SQLite file is read with pure-WASM [`sql.js`](https://www.npmjs.com/package/sql.js) (no native build step needed). All data stays on your machine.

## Privacy

- **No network requests.** The app has no API keys and makes no outbound connections.
- **Read-only.** It only reads from `~/.claude/projects/` and `~/.codex/state_5.sqlite`. It never modifies, deletes, or uploads anything.
- **Local state only.** A small flag file in `%APPDATA%\token-monitor\` tracks first-run setup.

## Build from source

Requirements: Windows, Node.js 18+, npm.

```bash
git clone https://github.com/OnyxRewards/claude-codextokenmanager.git
cd claude-codextokenmanager
npm install

# regenerate icon (PNGs + .ico) — only needed if you change the logo
npm run icon

# launch in dev mode
npm start

# build a Windows installer (.exe) in ./dist
npm run build
```

## Project layout

```
token-monitor/
├── main.js              # Electron main process: tray, autostart, IPC
├── preload.js           # contextBridge -> renderer
├── watcher.js           # Claude JSONL tail + Codex SQLite poll
├── renderer/            # Dashboard UI (HTML + CSS + vanilla SVG charts)
│   ├── index.html
│   ├── app.js
│   └── styles.css
├── scripts/
│   ├── make-icon.ps1    # PowerShell + System.Drawing -> multi-size PNGs
│   └── make-ico.js      # png-to-ico -> assets/icon.ico
├── assets/              # icon.ico + icon_{16,24,32,48,64,128,256}.png
└── package.json
```

## Roadmap

- [ ] Cost calculator (USD/day, configurable model pricing)
- [ ] Per-session history table with cwd, model, duration
- [ ] Per-model breakdown (Opus vs Sonnet vs Haiku vs GPT-5 etc.)
- [ ] Persisted daily aggregates (currently recomputed at each launch)
- [ ] macOS + Linux builds

## Contributing

Issues and PRs welcome. The codebase is intentionally small — no framework on the renderer, no build step, no TypeScript. If you can read JavaScript, you can hack it.

## License

[MIT](LICENSE)
