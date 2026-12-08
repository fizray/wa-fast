import { join } from "node:path";

import { app, BrowserWindow, ipcMain, session, shell, type NativeImage } from "electron";

import { IPC, type WaConfig } from "../shared/config";
import { createAppIcon, createUnreadBadgeIcon } from "./icon";
import { attachContextMenu, buildTweaksMenu } from "./menu";
import { FastJsonStore } from "./store";
import { WaTray } from "./tray";
import tweaksCss from "./tweaks.css?inline";

const WHATSAPP_URL = "https://web.whatsapp.com/";
const CHROME_VER = process.versions.chrome || "134.0.0.0";
const WINDOWS_CHROME_UA = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${CHROME_VER} Safari/537.36`;

// Proven safe Windows high-performance Chromium flags (avoid zero-copy/blocklist stall bugs)
app.commandLine.appendSwitch("enable-gpu-rasterization");
app.commandLine.appendSwitch("enable-accelerated-2d-canvas");
app.commandLine.appendSwitch("disable-renderer-backgrounding");
app.commandLine.appendSwitch("disable-background-timer-throttling");
app.commandLine.appendSwitch("v8-cache-options", "code");
app.setAppUserModelId("com.local.wa-fast");

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
  process.exit(0);
}

let store: FastJsonStore;
let mainWindow: BrowserWindow | null = null;
let tray: WaTray | null = null;
let isQuitting = false;
let appIcon: NativeImage | null = null;

function overlayColors(oled: boolean): { color: string; symbolColor: string } {
  return {
    color: oled ? "#000000" : "#0b141a",
    symbolColor: "#e2e8f0",
  };
}

function applyWindowConfig(win: BrowserWindow, cfg: WaConfig): void {
  win.setAlwaysOnTop(cfg.alwaysOnTop);
  win.setTitleBarOverlay({
    ...overlayColors(cfg.oledDarkTheme),
    height: 30,
  });
  win.webContents.setZoomFactor(cfg.zoomFactor);
  win.webContents.session.setSpellCheckerEnabled(cfg.spellCheck);

  if (app.isPackaged) {
    app.setLoginItemSettings({
      openAtLogin: cfg.startAtLogin,
      args: cfg.startMinimized ? ["--minimized"] : [],
    });
  }
}

function updateConfig(patch: Partial<WaConfig>): WaConfig {
  const next = store.patch(patch);
  if (mainWindow && !mainWindow.isDestroyed()) {
    applyWindowConfig(mainWindow, next);
    mainWindow.webContents.send(IPC.CONFIG_CHANGED, next);
  }
  tray?.rebuildMenu();
  return next;
}

function showAndFocusWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function createMainWindow(): BrowserWindow {
  const cfg = store.get();
  appIcon ??= createAppIcon(64, false);

  const startedMinimized = cfg.startMinimized || process.argv.includes("--minimized");

  const win = new BrowserWindow({
    x: cfg.windowBounds.x,
    y: cfg.windowBounds.y,
    width: Math.max(760, cfg.windowBounds.width),
    height: Math.max(520, cfg.windowBounds.height),
    minWidth: 680,
    minHeight: 480,
    show: !startedMinimized,
    backgroundColor: cfg.oledDarkTheme ? "#000000" : "#0b141a",
    icon: appIcon,
    autoHideMenuBar: true,
    titleBarStyle: "hidden",
    titleBarOverlay: {
      ...overlayColors(cfg.oledDarkTheme),
      height: 30,
    },
    webPreferences: {
      preload: join(__dirname, "../preload/index.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: cfg.spellCheck,
      backgroundThrottling: false,
    },
  });

  if (cfg.windowBounds.maximized && !startedMinimized) {
    win.maximize();
  }

  win.setAlwaysOnTop(cfg.alwaysOnTop);
  win.webContents.setUserAgent(WINDOWS_CHROME_UA);

  // Inject CSP-safe CSS tweaks directly from main process on every navigation
  win.webContents.on("dom-ready", () => {
    win.webContents.insertCSS(tweaksCss).catch(() => {});
    win.webContents.setZoomFactor(store.get().zoomFactor);
  });

  // Open external links in Windows default browser; keep WhatsApp domain inside app
  win.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const parsed = new URL(url);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        if (parsed.hostname === "web.whatsapp.com") {
          return { action: "allow" };
        }
        shell.openExternal(url).catch(() => {});
      }
    } catch {
      // Ignore invalid URLs.
    }
    return { action: "deny" };
  });

  // Persist window bounds cleanly without thrashing disk
  let boundsTimer: ReturnType<typeof setTimeout> | null = null;
  const saveBounds = () => {
    if (win.isDestroyed() || win.isMinimized()) return;
    if (boundsTimer) clearTimeout(boundsTimer);
    boundsTimer = setTimeout(() => {
      if (win.isDestroyed()) return;
      const maximized = win.isMaximized();
      const bounds = maximized ? win.getNormalBounds() : win.getBounds();
      store.patch({
        windowBounds: {
          x: bounds.x,
          y: bounds.y,
          width: bounds.width,
          height: bounds.height,
          maximized,
        },
      });
    }, 250);
  };
  win.on("resize", saveBounds);
  win.on("move", saveBounds);

  // Sync window focus state to preload for auto-blur on unfocus
  win.on("focus", () => {
    win.webContents.send(IPC.FOCUS_CHANGED, true);
  });
  win.on("blur", () => {
    win.webContents.send(IPC.FOCUS_CHANGED, false);
  });

  // Close to tray when enabled
  win.on("close", (event) => {
    if (!isQuitting && store.get().closeToTray) {
      event.preventDefault();
      win.hide();
    }
  });

  attachContextMenu(win);
  win.loadURL(WHATSAPP_URL, { userAgent: WINDOWS_CHROME_UA }).catch(() => {});
  return win;
}

function configureSession(): void {
  const ses = session.defaultSession;
  ses.setUserAgent(WINDOWS_CHROME_UA);

  const allowedPermissions = new Set([
    "notifications",
    "media",
    "mediaKeySystem",
    "clipboard-read",
    "clipboard-sanitized-write",
    "fullscreen",
  ]);

  ses.setPermissionRequestHandler((webContents, permission, callback) => {
    const url = webContents.getURL();
    const isWhatsApp = url.startsWith("https://web.whatsapp.com");
    callback(isWhatsApp && allowedPermissions.has(permission));
  });

  ses.setPermissionCheckHandler((_webContents, permission, requestingOrigin) => {
    const isWhatsApp = requestingOrigin.startsWith("https://web.whatsapp.com");
    return isWhatsApp && allowedPermissions.has(permission);
  });
}

function registerIpc(): void {
  ipcMain.handle(IPC.GET_CONFIG, () => store.get());

  ipcMain.handle(IPC.SET_CONFIG, (_event, patch: Partial<WaConfig>) => {
    return updateConfig(patch);
  });

  ipcMain.on(IPC.TOGGLE_BLUR, () => {
    updateConfig({ privacyBlurManual: !store.get().privacyBlurManual });
  });

  ipcMain.on(IPC.OPEN_MENU, (_event, coords?: { x?: number; y?: number }) => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const menu = buildTweaksMenu({
      getConfig: () => store.get(),
      updateConfig: (patch) => {
        updateConfig(patch);
      },
      reload: () => mainWindow?.webContents.reload(),
      openDevTools: () => mainWindow?.webContents.toggleDevTools(),
      quit: () => {
        isQuitting = true;
        app.quit();
      },
    });
    menu.popup({
      window: mainWindow,
      x: typeof coords?.x === "number" ? Math.round(coords.x) : undefined,
      y: typeof coords?.y === "number" ? Math.round(coords.y) : undefined,
    });
  });

  ipcMain.on(IPC.REPORT_UNREAD, (_event, count: number) => {
    const safeCount =
      typeof count === "number" && Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
    tray?.setUnread(safeCount);
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (safeCount > 0) {
        mainWindow.setOverlayIcon(createUnreadBadgeIcon(safeCount), `${safeCount} unread messages`);
      } else {
        mainWindow.setOverlayIcon(null, "");
      }
    }
  });
}

app.on("second-instance", () => {
  showAndFocusWindow();
});

app.on("before-quit", () => {
  isQuitting = true;
  store?.flushSync();
});

void app.whenReady().then(() => {
  store = new FastJsonStore();
  configureSession();
  registerIpc();

  mainWindow = createMainWindow();
  tray = new WaTray({
    getConfig: () => store.get(),
    toggleWindow: () => {
      if (!mainWindow || mainWindow.isDestroyed()) return;
      if (mainWindow.isVisible() && mainWindow.isFocused()) {
        mainWindow.hide();
      } else {
        showAndFocusWindow();
      }
    },
    showWindow: () => showAndFocusWindow(),
    toggleBlur: () => {
      updateConfig({ privacyBlurManual: !store.get().privacyBlurManual });
    },
    toggleAlwaysOnTop: () => {
      updateConfig({ alwaysOnTop: !store.get().alwaysOnTop });
    },
    quit: () => {
      isQuitting = true;
      app.quit();
    },
  });
});

app.on("window-all-closed", () => {
  if (!store?.get().closeToTray) {
    app.quit();
  }
});
