# WA Fast

Windows-only, zero-bloat Electron wrapper for WhatsApp Web (`https://web.whatsapp.com`).

## Features

- Fast Windows startup with V8 bytecode caching, zero runtime npm dependencies, and a lightweight synchronous JSON config store.
- Native dark `titleBarOverlay` with a draggable top bar, gear menu button (`Alt+M`), thin dark scrollbars, and single-instance lock.
- Close-to-tray with live unread message count badge on both the Windows taskbar overlay icon and system tray.
- Privacy blur mode (toggle with `Ctrl+Shift+B` or automatic blur when the window loses focus).
- Optional UI tweaks using stable attributes (`data-testid`, `aria-label`, `#side`, `#main`): OLED dark palette, compact sidebar mode, and hiding Channels/Communities/Meta AI clutter.
- Safe by design: never intercepts or caches WhatsApp Web's E2EE IndexedDB or WebSocket traffic, and uses a clean Windows Chrome User-Agent.

## Commands

```bash
bun install
bun run build
bun run start
bun run dist:win   # Unpacked Windows x64 build in pack/win-unpacked/
bun run check      # oxlint + oxfmt + tsc
```
