import { execFile } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import {
  app,
  BrowserWindow,
  ipcMain,
  nativeImage,
  nativeTheme,
  Notification,
  screen,
  session,
  shell,
  type NativeImage,
  type Session,
  type WebContents,
} from "electron";

import {
  IPC,
  SPELLCHECK_PRESETS,
  type NotificationPayload,
  type ThemeSurface,
  type WaConfig,
  type WindowBounds,
} from "../shared/config";
import { clearBadgeCache, createAppIcon, createUnreadBadgeIcon } from "./icon";
import { attachContextMenu } from "./menu";
import { FastJsonStore } from "./store";
import titlebarCss from "./titlebar.css?inline";
import { WaTray } from "./tray";
import { setAppEfficiencyMode, trimAppWorkingSets } from "./win-memory";

const APP_USER_MODEL_ID = app.isPackaged ? "com.local.wa-fast" : "com.local.wa-fast.dev";
const APP_DISPLAY_NAME = app.isPackaged ? "WA Fast" : "WA Fast (Dev)";
const WHATSAPP_URL = "https://web.whatsapp.com/";
const START_URL =
  !app.isPackaged && process.env.WA_FAST_BENCH_URL?.startsWith("http://127.0.0.1:")
    ? process.env.WA_FAST_BENCH_URL
    : WHATSAPP_URL;
const CHROME_VER = process.versions.chrome || "134.0.0.0";
const WINDOWS_CHROME_UA = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${CHROME_VER} Safari/537.36`;
const TITLEBAR_HEIGHT = 40;
const TRANSPARENT_OVERLAY_COLOR = "#00000000";
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const MAX_NOTIFICATION_TITLE_LEN = 256;
const MAX_NOTIFICATION_BODY_LEN = 1024;
const MAX_NOTIFICATION_TAG_LEN = 256;
const MAX_NOTIFICATION_ICON_DATA_URL_LEN = 262_144;
const TRAY_TRIM_DEBOUNCE_MS = 2000;
const TRAY_TRIM_REPEAT_MS = 3 * 60 * 1000;
const TRAY_WS_TRIM_SETTLE_MS = 250;
const BLUR_TRIM_DEBOUNCE_MS = 15_000;

app.enableSandbox();
app.commandLine.appendSwitch("enable-gpu-rasterization");
app.commandLine.appendSwitch("enable-accelerated-2d-canvas");
app.commandLine.appendSwitch(
  "enable-features",
  "ForwardMemoryPressureToBlinkIsolates,ReleaseResourceDecodedDataOnMemoryPressure,ReleaseResourceStrongReferencesOnMemoryPressure,MemoryPurgeInBackground,UseEcoQoSForBackgroundProcess",
);
app.commandLine.appendSwitch("renderer-process-limit", "1");
app.commandLine.appendSwitch("disable-site-isolation-trials");
app.commandLine.appendSwitch("num-raster-threads", "2");
app.commandLine.appendSwitch("v8-cache-options", "code");
app.commandLine.appendSwitch(
  "js-flags",
  "--max-semi-space-size=4 --heap-growing-percent=25 --flush-baseline-code --flush-code-based-on-tab-visibility",
);
app.setAppUserModelId(APP_USER_MODEL_ID);

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
  process.exit(0);
}

let store: FastJsonStore;
let mainWindow: BrowserWindow | null = null;
let tray: WaTray | null = null;
let isQuitting = false;
let pendingMaximize = false;
let appIcon: NativeImage | null = null;
let trayTrimTimer: ReturnType<typeof setTimeout> | null = null;
let trayTrimInterval: ReturnType<typeof setInterval> | null = null;
let trayWsTrimTimer: ReturnType<typeof setTimeout> | null = null;
let blurTrimTimer: ReturnType<typeof setTimeout> | null = null;
const activeNotifications = new Map<number, Notification>();
const activeNotificationTags = new Map<string, number>();

function initialThemeSurface(): ThemeSurface {
  const isDark = nativeTheme.shouldUseDarkColors;
  return {
    backgroundColor: isDark ? "#161717" : "#f7f5f3",
    isDark,
  };
}

function overlayForSurface(surface: ThemeSurface): {
  color: string;
  symbolColor: string;
  height: number;
} {
  return {
    color: TRANSPARENT_OVERLAY_COLOR,
    symbolColor: surface.isDark ? "#e2e8f0" : "#111b21",
    height: TITLEBAR_HEIGHT,
  };
}

function resolveInitialBounds(saved: WindowBounds): {
  x?: number;
  y?: number;
  width: number;
  height: number;
} {
  const savedX = saved.x;
  const savedY = saved.y;
  const display =
    savedX !== undefined && savedY !== undefined
      ? screen.getDisplayMatching({
          x: Math.round(savedX),
          y: Math.round(savedY),
          width: Math.max(1, Math.round(saved.width)),
          height: Math.max(1, Math.round(saved.height)),
        })
      : screen.getPrimaryDisplay();
  const { workArea } = display;

  const minWidth = Math.min(760, workArea.width);
  const minHeight = Math.min(520, workArea.height);
  const width = Math.min(workArea.width, Math.max(minWidth, Math.round(saved.width)));
  const height = Math.min(workArea.height, Math.max(minHeight, Math.round(saved.height)));

  if (savedX === undefined || savedY === undefined) {
    return { width, height };
  }

  const maxX = workArea.x + Math.max(0, workArea.width - width);
  const maxY = workArea.y + Math.max(0, workArea.height - height);
  const x = Math.min(maxX, Math.max(workArea.x, Math.round(savedX)));
  const y = Math.min(maxY, Math.max(workArea.y, Math.round(savedY)));

  return { x, y, width, height };
}

function parseThemeSurface(payload: unknown): ThemeSurface | null {
  if (typeof payload !== "object" || payload === null) return null;
  if (!("backgroundColor" in payload) || !("isDark" in payload)) return null;
  const { backgroundColor, isDark } = payload;
  if (typeof backgroundColor !== "string" || !HEX_COLOR_RE.test(backgroundColor)) {
    return null;
  }
  if (typeof isDark !== "boolean") return null;
  return { backgroundColor, isDark };
}

function parseNotificationPayload(payload: unknown): NotificationPayload | null {
  if (typeof payload !== "object" || payload === null) return null;
  if (!("id" in payload) || !("title" in payload)) return null;

  const { id, title } = payload;
  if (typeof id !== "number" || !Number.isInteger(id) || id <= 0) return null;
  if (typeof title !== "string") return null;

  const trimmedTitle = title.trim();
  if (trimmedTitle.length === 0) return null;

  const rawBody = "body" in payload ? payload.body : undefined;
  const body = typeof rawBody === "string" ? rawBody.slice(0, MAX_NOTIFICATION_BODY_LEN) : "";

  const rawSilent = "silent" in payload ? payload.silent : undefined;
  const silent = typeof rawSilent === "boolean" ? rawSilent : false;

  const rawTag = "tag" in payload ? payload.tag : undefined;
  const tag =
    typeof rawTag === "string" && rawTag.length > 0
      ? rawTag.slice(0, MAX_NOTIFICATION_TAG_LEN)
      : undefined;

  const rawIconDataUrl = "iconDataUrl" in payload ? payload.iconDataUrl : undefined;
  const iconDataUrl =
    typeof rawIconDataUrl === "string" &&
    rawIconDataUrl.startsWith("data:image/") &&
    rawIconDataUrl.length <= MAX_NOTIFICATION_ICON_DATA_URL_LEN
      ? rawIconDataUrl
      : undefined;

  return {
    id,
    title: trimmedTitle.slice(0, MAX_NOTIFICATION_TITLE_LEN),
    body,
    silent,
    ...(tag !== undefined ? { tag } : {}),
    ...(iconDataUrl !== undefined ? { iconDataUrl } : {}),
  };
}

function cleanupNotification(id: number, tag?: string): void {
  activeNotifications.delete(id);
  if (tag !== undefined) {
    if (activeNotificationTags.get(tag) === id) {
      activeNotificationTags.delete(tag);
    }
    return;
  }
  for (const [entryTag, entryId] of activeNotificationTags) {
    if (entryId === id) {
      activeNotificationTags.delete(entryTag);
    }
  }
}

function regAddString(keyPath: string, valueName: string, value: string): void {
  execFile(
    "reg.exe",
    ["add", keyPath, "/v", valueName, "/t", "REG_SZ", "/d", value, "/f"],
    { windowsHide: true },
    () => {
      // Ignore registry update failures in restricted environments.
    },
  );
}

function ensureWindowsNotificationIdentity(): void {
  if (process.platform !== "win32") return;

  const userDataDir = app.getPath("userData");
  const toastIconPath = join(userDataDir, "toast_icon.png");
  try {
    mkdirSync(userDataDir, { recursive: true });
    if (!existsSync(toastIconPath)) {
      const icon = appIcon ?? createAppIcon(64, false);
      writeFileSync(toastIconPath, icon.toPNG());
    }
  } catch {
    // Ignore icon write errors.
  }

  const aumidKey = `HKCU\\Software\\Classes\\AppUserModelId\\${APP_USER_MODEL_ID}`;
  regAddString(aumidKey, "DisplayName", APP_DISPLAY_NAME);
  regAddString(aumidKey, "IconBackgroundColor", "0");
  if (existsSync(toastIconPath)) {
    regAddString(aumidKey, "IconUri", toastIconPath);
  }
}

function ensureWindowsStartMenuShortcut(): void {
  if (process.platform !== "win32" || !app.isPackaged) return;

  const shortcutPath = join(
    app.getPath("appData"),
    "Microsoft",
    "Windows",
    "Start Menu",
    "Programs",
    "WA Fast.lnk",
  );

  let existing: ReturnType<typeof shell.readShortcutLink> | null = null;
  try {
    existing = shell.readShortcutLink(shortcutPath);
  } catch {
    existing = null;
  }

  if (
    !existing ||
    existing.target !== process.execPath ||
    existing.appUserModelId !== APP_USER_MODEL_ID ||
    existing.icon !== process.execPath
  ) {
    try {
      shell.writeShortcutLink(shortcutPath, existing ? "update" : "create", {
        target: process.execPath,
        cwd: dirname(process.execPath),
        description: "WA Fast",
        icon: process.execPath,
        iconIndex: 0,
        appUserModelId: APP_USER_MODEL_ID,
        ...(existing?.toastActivatorClsid
          ? { toastActivatorClsid: existing.toastActivatorClsid }
          : {}),
      });
    } catch {
      // Ignore shortcut creation failures in restricted environments.
    }
  }
}

function applyWindowsAppDetails(win: BrowserWindow): void {
  if (app.isPackaged) {
    win.setAppDetails({
      appId: APP_USER_MODEL_ID,
      appIconPath: process.execPath,
      appIconIndex: 0,
      relaunchCommand: `"${process.execPath}"`,
      relaunchDisplayName: APP_DISPLAY_NAME,
    });
    return;
  }

  const devIconPath = join(app.getAppPath(), "build", "icon.ico");
  win.setAppDetails({
    appId: APP_USER_MODEL_ID,
    ...(existsSync(devIconPath) ? { appIconPath: devIconPath, appIconIndex: 0 } : {}),
    relaunchCommand: `"${process.execPath}" "${app.getAppPath()}"`,
    relaunchDisplayName: APP_DISPLAY_NAME,
  });
}

function applySpellChecker(ses: Session, cfg: WaConfig): void {
  ses.setSpellCheckerEnabled(cfg.spellCheck);
  if (!cfg.spellCheck) return;

  const available = new Set(ses.availableSpellCheckerLanguages);
  const requested = SPELLCHECK_PRESETS[cfg.spellCheckPreset].languages;
  let supported = requested.filter((lang) => available.has(lang));

  if (supported.length === 0) {
    if (available.has("id")) {
      supported = ["id"];
    } else if (available.has("en-US")) {
      supported = ["en-US"];
    }
  }

  if (supported.length > 0) {
    ses.setSpellCheckerLanguages(supported);
  }
}

function applyWindowConfig(win: BrowserWindow, cfg: WaConfig): void {
  win.setAlwaysOnTop(cfg.alwaysOnTop);
  applySpellChecker(win.webContents.session, cfg);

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
  }
  tray?.rebuildMenu();
  return next;
}

function cancelBlurTrim(): void {
  if (blurTrimTimer !== null) {
    clearTimeout(blurTrimTimer);
    blurTrimTimer = null;
  }
}

function cancelPendingTrim(): void {
  cancelBlurTrim();
  if (trayTrimTimer !== null) {
    clearTimeout(trayTrimTimer);
    trayTrimTimer = null;
  }
  if (trayTrimInterval !== null) {
    clearInterval(trayTrimInterval);
    trayTrimInterval = null;
  }
  if (trayWsTrimTimer !== null) {
    clearTimeout(trayWsTrimTimer);
    trayWsTrimTimer = null;
  }
}

async function purgeRendererMemory(wc: WebContents, level: "moderate" | "critical"): Promise<void> {
  if (wc.isDestroyed() || wc.debugger.isAttached()) return;
  try {
    wc.debugger.attach("1.3");
  } catch {
    return;
  }
  try {
    await wc.debugger.sendCommand("HeapProfiler.collectGarbage").catch(() => {});
    if (!wc.isDestroyed() && wc.debugger.isAttached()) {
      await wc.debugger
        .sendCommand("Memory.simulatePressureNotification", { level })
        .catch(() => {});
    }
  } finally {
    if (!wc.isDestroyed() && wc.debugger.isAttached()) {
      wc.debugger.detach();
    }
  }
}

function currentAppPids(): number[] {
  return app.getAppMetrics().map((metric) => metric.pid);
}

function runTrayTrim(win: BrowserWindow): boolean {
  if (win.isDestroyed() || (win.isVisible() && !win.isMinimized())) {
    cancelPendingTrim();
    return false;
  }
  clearBadgeCache();
  win.webContents.send(IPC.TRIM_MEMORY);
  void purgeRendererMemory(win.webContents, "critical").finally(() => {
    if (win.isDestroyed() || (win.isVisible() && !win.isMinimized())) return;
    if (trayWsTrimTimer !== null) clearTimeout(trayWsTrimTimer);
    trayWsTrimTimer = setTimeout(() => {
      trayWsTrimTimer = null;
      if (win.isDestroyed() || (win.isVisible() && !win.isMinimized())) return;
      const pids = currentAppPids();
      setAppEfficiencyMode(pids, true);
      trimAppWorkingSets(pids);
    }, TRAY_WS_TRIM_SETTLE_MS);
  });
  return true;
}

function scheduleTrayTrim(win: BrowserWindow): void {
  cancelPendingTrim();
  trayTrimTimer = setTimeout(() => {
    trayTrimTimer = null;
    if (!runTrayTrim(win)) return;
    trayTrimInterval = setInterval(() => {
      runTrayTrim(win);
    }, TRAY_TRIM_REPEAT_MS);
  }, TRAY_TRIM_DEBOUNCE_MS);
}

function scheduleBlurTrim(win: BrowserWindow): void {
  cancelBlurTrim();
  blurTrimTimer = setTimeout(() => {
    blurTrimTimer = null;
    if (win.isDestroyed() || win.isFocused() || !win.isVisible() || win.isMinimized()) {
      return;
    }
    win.webContents.send(IPC.TRIM_MEMORY);
    void purgeRendererMemory(win.webContents, "moderate");
  }, BLUR_TRIM_DEBOUNCE_MS);
}

function showAndFocusWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  cancelPendingTrim();
  setAppEfficiencyMode(currentAppPids(), false);
  mainWindow.webContents.setBackgroundThrottling(false);
  if (mainWindow.isMinimized()) mainWindow.restore();
  if (pendingMaximize) {
    pendingMaximize = false;
    mainWindow.maximize();
  }
  mainWindow.show();
  mainWindow.focus();
}

function createMainWindow(): BrowserWindow {
  const cfg = store.get();
  appIcon ??= createAppIcon(64, false);

  const startedMinimized = cfg.startMinimized || process.argv.includes("--minimized");
  pendingMaximize = startedMinimized && cfg.windowBounds.maximized;
  const surface = initialThemeSurface();
  const initialBounds = resolveInitialBounds(cfg.windowBounds);

  const win = new BrowserWindow({
    ...initialBounds,
    minWidth: 680,
    minHeight: 480,
    show: false,
    backgroundColor: surface.backgroundColor,
    icon: appIcon,
    autoHideMenuBar: true,
    titleBarStyle: "hidden",
    titleBarOverlay: overlayForSurface(surface),
    webPreferences: {
      preload: join(__dirname, "../preload/index.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true,
      backgroundThrottling: startedMinimized,
    },
  });

  if (process.platform === "win32") {
    applyWindowsAppDetails(win);
  }

  win.once("ready-to-show", () => {
    if (win.isDestroyed() || startedMinimized) return;
    if (cfg.windowBounds.maximized) {
      win.maximize();
    }
    win.show();
  });

  win.setAlwaysOnTop(cfg.alwaysOnTop);
  win.webContents.setUserAgent(WINDOWS_CHROME_UA);

  win.webContents.on("dom-ready", () => {
    win.webContents.insertCSS(titlebarCss).catch(() => {});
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
  const persistBounds = () => {
    if (win.isDestroyed() || win.isMinimized()) return;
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
  };
  const saveBoundsNow = () => {
    if (boundsTimer) {
      clearTimeout(boundsTimer);
      boundsTimer = null;
    }
    persistBounds();
  };
  const saveBounds = () => {
    if (win.isDestroyed() || win.isMinimized()) return;
    if (boundsTimer) clearTimeout(boundsTimer);
    boundsTimer = setTimeout(() => {
      boundsTimer = null;
      persistBounds();
    }, 250);
  };
  win.on("resize", saveBounds);
  win.on("move", saveBounds);
  win.on("maximize", saveBoundsNow);
  win.on("unmaximize", saveBoundsNow);

  // Close to tray when enabled
  win.on("close", (event) => {
    if (!isQuitting && store.get().closeToTray) {
      event.preventDefault();
      win.hide();
    }
  });

  const onWindowHidden = () => {
    if (win.isDestroyed()) return;
    win.webContents.setBackgroundThrottling(true);
    scheduleTrayTrim(win);
  };
  const onWindowShown = () => {
    cancelPendingTrim();
    setAppEfficiencyMode(currentAppPids(), false);
    if (win.isDestroyed()) return;
    win.webContents.setBackgroundThrottling(false);
  };
  win.on("hide", onWindowHidden);
  win.on("minimize", onWindowHidden);
  win.on("show", onWindowShown);
  win.on("restore", onWindowShown);
  win.on("blur", () => {
    if (!win.isDestroyed() && win.isVisible() && !win.isMinimized()) {
      scheduleBlurTrim(win);
    }
  });
  win.on("focus", cancelBlurTrim);
  win.on("closed", cancelPendingTrim);
  if (startedMinimized) {
    win.webContents.once("did-finish-load", () => {
      if (!win.isDestroyed() && !win.isVisible()) {
        scheduleTrayTrim(win);
      }
    });
  }

  attachContextMenu(win, {
    getConfig: () => store.get(),
    updateConfig: (patch) => {
      updateConfig(patch);
    },
  });
  win.loadURL(START_URL, { userAgent: WINDOWS_CHROME_UA }).catch(() => {});
  return win;
}

function configureSession(): void {
  const ses = session.defaultSession;
  ses.setUserAgent(WINDOWS_CHROME_UA);
  applySpellChecker(ses, store.get());

  const allowedPermissions = new Set([
    "notifications",
    "media",
    "mediaKeySystem",
    "clipboard-read",
    "clipboard-sanitized-write",
    "fullscreen",
  ]);

  ses.setPermissionRequestHandler((webContents, permission, callback, details) => {
    const url = details.requestingUrl || webContents.getURL();
    const isWhatsApp = url.startsWith("https://web.whatsapp.com");
    callback(isWhatsApp && allowedPermissions.has(permission));
  });

  ses.setPermissionCheckHandler((_webContents, permission, requestingOrigin) => {
    const isWhatsApp = requestingOrigin.startsWith("https://web.whatsapp.com");
    return isWhatsApp && allowedPermissions.has(permission);
  });
}

function registerIpc(): void {
  ipcMain.on(IPC.THEME_CHANGED, (_event, payload: unknown) => {
    const surface = parseThemeSurface(payload);
    if (!surface || !mainWindow || mainWindow.isDestroyed()) return;
    mainWindow.setTitleBarOverlay(overlayForSurface(surface));
    mainWindow.setBackgroundColor(surface.backgroundColor);
  });

  ipcMain.on(IPC.REPORT_UNREAD, (_event, count: unknown) => {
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

  ipcMain.on(IPC.SHOW_NOTIFICATION, (_event, rawPayload: unknown) => {
    const payload = parseNotificationPayload(rawPayload);
    if (!payload || !Notification.isSupported()) return;

    if (payload.tag !== undefined) {
      const previousId = activeNotificationTags.get(payload.tag);
      if (previousId !== undefined) {
        const previous = activeNotifications.get(previousId);
        cleanupNotification(previousId, payload.tag);
        previous?.close();
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send(IPC.NOTIFICATION_CLOSED, previousId);
        }
      }
    }

    const existingSameId = activeNotifications.get(payload.id);
    if (existingSameId) {
      cleanupNotification(payload.id);
      existingSameId.close();
    }

    let icon: NativeImage | undefined;
    if (payload.iconDataUrl) {
      const decoded = nativeImage.createFromDataURL(payload.iconDataUrl);
      if (!decoded.isEmpty()) {
        icon = decoded;
      }
    }
    icon ??= appIcon ?? createAppIcon(64, false);

    const notification = new Notification({
      title: payload.title,
      body: payload.body,
      icon,
      silent: payload.silent,
    });

    activeNotifications.set(payload.id, notification);
    if (payload.tag !== undefined) {
      activeNotificationTags.set(payload.tag, payload.id);
    }

    const notifyClosed = () => {
      if (activeNotifications.get(payload.id) !== notification) return;
      cleanupNotification(payload.id, payload.tag);
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(IPC.NOTIFICATION_CLOSED, payload.id);
      }
    };

    notification.on("click", () => {
      showAndFocusWindow();
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(IPC.NOTIFICATION_CLICKED, payload.id);
      }
    });

    notification.on("close", notifyClosed);
    notification.on("failed", notifyClosed);

    notification.show();
  });

  ipcMain.on(IPC.CLOSE_NOTIFICATION, (_event, rawId: unknown) => {
    if (typeof rawId !== "number" || !Number.isInteger(rawId) || rawId <= 0) return;
    const existing = activeNotifications.get(rawId);
    if (!existing) return;
    cleanupNotification(rawId);
    existing.close();
  });
}

app.on("second-instance", () => {
  showAndFocusWindow();
});

app.on("before-quit", () => {
  isQuitting = true;
  cancelPendingTrim();
  for (const notification of activeNotifications.values()) {
    notification.close();
  }
  activeNotifications.clear();
  activeNotificationTags.clear();
  store?.flushSync();
});

void app.whenReady().then(() => {
  store = new FastJsonStore();
  appIcon = createAppIcon(64, false);
  ensureWindowsNotificationIdentity();
  ensureWindowsStartMenuShortcut();
  configureSession();
  registerIpc();

  mainWindow = createMainWindow();
  tray = new WaTray({
    getConfig: () => store.get(),
    updateConfig: (patch) => {
      updateConfig(patch);
    },
    toggleWindow: () => {
      if (!mainWindow || mainWindow.isDestroyed()) return;
      if (mainWindow.isVisible() && mainWindow.isFocused()) {
        mainWindow.hide();
      } else {
        showAndFocusWindow();
      }
    },
    showWindow: () => showAndFocusWindow(),
    reload: () => mainWindow?.webContents.reload(),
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
