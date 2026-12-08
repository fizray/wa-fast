# WA Fast

Windows-only, zero-bloat Electron wrapper for WhatsApp Web (`https://web.whatsapp.com`).

## Features

- Fast Windows startup with V8 bytecode caching, zero runtime npm dependencies, and a lightweight synchronous JSON config store.
- Transparent native Windows caption overlay (`titleBarOverlay`) integrated directly over WhatsApp Web with zero extra titlebar strip, dynamically adapting icon contrast to light or dark themes, plus single-instance lock and persisted window bounds.
- Close-to-tray with a live unread message count badge on both the Windows taskbar overlay icon and system tray, plus tray settings for always-on-top, start minimized, and launch at Windows login.
- Built-in Indonesian + English (`id`, `en-US`) spell checker with up to 8 right-click suggestions, custom dictionary additions, and language presets (`Indonesian + English`, `Indonesian`, `English (US)`) in both the editor context menu and tray menu.
- Safe by design: leaves WhatsApp Web's interface unmodified, never intercepts or caches E2EE IndexedDB or WebSocket traffic, and uses a clean Windows Chrome User-Agent.

## Commands

```bash
bun install
bun run build
bun run start
bun run dist:win   # Windows x64 NSIS installer in pack/
bun run dist:dir   # Unpacked Windows x64 build in pack/win-unpacked/
bun run check      # oxlint + oxfmt + tsc
```
