import { ipcRenderer, webFrame } from "electron";

import { IPC, type NotificationPayload, type ThemeSurface } from "../shared/config";

const DARK_FALLBACK_SURFACE = "#161717";
const LIGHT_FALLBACK_SURFACE = "#f7f5f3";
const RGB_RE =
  /^rgba?\(\s*(\d+(?:\.\d+)?)\s*[,\s]\s*(\d+(?:\.\d+)?)\s*[,\s]\s*(\d+(?:\.\d+)?)(?:\s*[,/]\s*(\d*(?:\.\d+)?)(%?))?\s*\)$/i;
const MAX_NOTIFICATION_ICON_DATA_URL_LEN = 262_144;
const ICON_RESOLVE_TIMEOUT_MS = 120;

let lastReportedUnread = -1;
let lastThemeSurface: ThemeSurface | null = null;
let themeSyncTimer: ReturnType<typeof setTimeout> | null = null;
let hydrationObserver: MutationObserver | null = null;
let isHydrated = false;

function parseBridgeNotificationPayload(data: object): NotificationPayload | null {
  if (!("id" in data) || !("title" in data)) return null;
  const { id, title } = data;
  if (typeof id !== "number" || !Number.isInteger(id) || id <= 0) return null;
  if (typeof title !== "string" || title.trim().length === 0) return null;

  const rawBody = "body" in data ? data.body : undefined;
  const body = typeof rawBody === "string" ? rawBody : "";

  const rawSilent = "silent" in data ? data.silent : undefined;
  const silent = typeof rawSilent === "boolean" ? rawSilent : false;

  const rawTag = "tag" in data ? data.tag : undefined;
  const tag = typeof rawTag === "string" && rawTag.length > 0 ? rawTag : undefined;

  const rawIconDataUrl = "iconDataUrl" in data ? data.iconDataUrl : undefined;
  const iconDataUrl =
    typeof rawIconDataUrl === "string" &&
    rawIconDataUrl.startsWith("data:image/") &&
    rawIconDataUrl.length <= MAX_NOTIFICATION_ICON_DATA_URL_LEN
      ? rawIconDataUrl
      : undefined;

  return {
    id,
    title,
    body,
    silent,
    ...(tag !== undefined ? { tag } : {}),
    ...(iconDataUrl !== undefined ? { iconDataUrl } : {}),
  };
}

function buildNotificationShimScript(bridgeToken: string): string {
  return `((token) => {
  if (window.__wafastNotifInstalled) return;
  Object.defineProperty(window, "__wafastNotifInstalled", {
    value: true,
    configurable: false,
    enumerable: false,
    writable: false,
  });

  const MAX_ICON_DATA_URL_LEN = ${MAX_NOTIFICATION_ICON_DATA_URL_LEN};
  const ICON_TIMEOUT_MS = ${ICON_RESOLVE_TIMEOUT_MS};
  const MAX_NOTIFICATION_INSTANCES = 64;
  let nextId = 1;
  const instances = new Map();

  function resolveIconDataUrl(iconUrl) {
    if (typeof iconUrl !== "string" || iconUrl.length === 0) {
      return Promise.resolve(undefined);
    }
    if (iconUrl.startsWith("data:image/")) {
      return Promise.resolve(iconUrl.length <= MAX_ICON_DATA_URL_LEN ? iconUrl : undefined);
    }
    if (!iconUrl.startsWith("blob:") && !iconUrl.startsWith("https:")) {
      return Promise.resolve(undefined);
    }
    return new Promise((resolve) => {
      let settled = false;
      const img = new Image();
      const finish = (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        img.onload = null;
        img.onerror = null;
        img.src = "";
        resolve(value);
      };
      const timer = setTimeout(() => finish(undefined), ICON_TIMEOUT_MS);
      img.crossOrigin = "anonymous";
      img.onload = () => {
        const canvas = document.createElement("canvas");
        try {
          canvas.width = 64;
          canvas.height = 64;
          const ctx = canvas.getContext("2d");
          if (!ctx) {
            finish(undefined);
            return;
          }
          ctx.drawImage(img, 0, 0, 64, 64);
          const dataUrl = canvas.toDataURL("image/png");
          finish(dataUrl.length <= MAX_ICON_DATA_URL_LEN ? dataUrl : undefined);
        } catch {
          finish(undefined);
        } finally {
          canvas.width = 0;
          canvas.height = 0;
        }
      };
      img.onerror = () => finish(undefined);
      img.src = iconUrl;
    });
  }

  class WaFastNotification extends EventTarget {
    static get permission() {
      return "granted";
    }

    static get maxActions() {
      return 0;
    }

    static requestPermission(cb) {
      if (typeof cb === "function") {
        try {
          cb("granted");
        } catch {
          // Ignore callback errors from page code.
        }
      }
      return Promise.resolve("granted");
    }

    constructor(title, options) {
      super();
      const opts = options && typeof options === "object" ? options : {};
      this.title = String(title ?? "");
      this.body = opts.body != null ? String(opts.body) : "";
      this.tag = opts.tag != null ? String(opts.tag) : "";
      this.icon = opts.icon != null ? String(opts.icon) : "";
      this.silent = Boolean(opts.silent);
      this.data = opts.data ?? null;
      this.dir = typeof opts.dir === "string" ? opts.dir : "auto";
      this.lang = typeof opts.lang === "string" ? opts.lang : "";
      this.onclick = null;
      this.onshow = null;
      this.onclose = null;
      this.onerror = null;

      const id = nextId++;
      this._id = id;
      this._closed = false;
      if (instances.size >= MAX_NOTIFICATION_INSTANCES) {
        const oldestKey = instances.keys().next().value;
        if (oldestKey !== undefined) {
          instances.delete(oldestKey);
        }
      }
      instances.set(id, this);

      resolveIconDataUrl(this.icon).then((iconDataUrl) => {
        if (this._closed) return;
        window.postMessage(
          {
            token,
            from: "main",
            kind: "show",
            id,
            title: this.title,
            body: this.body,
            silent: this.silent,
            tag: this.tag || undefined,
            iconDataUrl,
          },
          "*",
        );
        const showEvent = new Event("show");
        this.dispatchEvent(showEvent);
        if (typeof this.onshow === "function") {
          this.onshow(showEvent);
        }
      });
    }

    close() {
      if (this._closed) return;
      this._closed = true;
      instances.delete(this._id);
      window.postMessage(
        {
          token,
          from: "main",
          kind: "close",
          id: this._id,
        },
        "*",
      );
    }
  }

  Object.defineProperty(window, "Notification", {
    value: WaFastNotification,
    configurable: true,
    writable: true,
  });

  if (typeof ServiceWorkerRegistration !== "undefined" && ServiceWorkerRegistration.prototype) {
    ServiceWorkerRegistration.prototype.showNotification = function showNotification(
      title,
      options,
    ) {
      new WaFastNotification(title, options);
      return Promise.resolve();
    };
  }

  window.addEventListener("message", (ev) => {
    if (ev.source !== window) return;
    const data = ev.data;
    if (!data || typeof data !== "object") return;
    if (data.token !== token || data.from !== "preload") return;

    const instance = instances.get(data.id);
    if (!instance) return;

    if (data.kind === "click") {
      const event = new Event("click");
      instance.dispatchEvent(event);
      if (typeof instance.onclick === "function") {
        instance.onclick(event);
      }
    } else if (data.kind === "close") {
      instance._closed = true;
      instances.delete(data.id);
      const event = new Event("close");
      instance.dispatchEvent(event);
      if (typeof instance.onclose === "function") {
        instance.onclose(event);
      }
    }
  });
})(${JSON.stringify(bridgeToken)});`;
}

function installNotificationBridge(): void {
  const bridgeToken = globalThis.crypto.randomUUID();

  window.addEventListener("message", (ev: MessageEvent<unknown>) => {
    if (ev.source !== window) return;
    const data = ev.data;
    if (typeof data !== "object" || data === null) return;
    if (!("token" in data) || !("from" in data) || !("kind" in data)) return;
    if (data.token !== bridgeToken || data.from !== "main") return;

    if (data.kind === "show") {
      const payload = parseBridgeNotificationPayload(data);
      if (payload) {
        ipcRenderer.send(IPC.SHOW_NOTIFICATION, payload);
      }
    } else if (data.kind === "close") {
      const id = "id" in data ? data.id : undefined;
      if (typeof id === "number" && Number.isInteger(id) && id > 0) {
        ipcRenderer.send(IPC.CLOSE_NOTIFICATION, id);
      }
    }
  });

  ipcRenderer.on(IPC.NOTIFICATION_CLICKED, (_event, id: unknown) => {
    if (typeof id !== "number" || !Number.isInteger(id) || id <= 0) return;
    window.postMessage({ token: bridgeToken, from: "preload", kind: "click", id }, "*");
  });

  ipcRenderer.on(IPC.NOTIFICATION_CLOSED, (_event, id: unknown) => {
    if (typeof id !== "number" || !Number.isInteger(id) || id <= 0) return;
    window.postMessage({ token: bridgeToken, from: "preload", kind: "close", id }, "*");
  });

  void webFrame.executeJavaScript(buildNotificationShimScript(bridgeToken)).catch(() => {});
}

installNotificationBridge();

ipcRenderer.on(IPC.TRIM_MEMORY, () => {
  webFrame.clearCache();
});

function parseUnreadFromTitle(title: string): number {
  const match = /^\((\d+)\)/.exec(title.trim());
  if (!match) return 0;
  const parsed = Number.parseInt(match[1], 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

function reportUnreadCount(): void {
  const count = parseUnreadFromTitle(document.title);
  if (count === lastReportedUnread) return;
  lastReportedUnread = count;
  ipcRenderer.send(IPC.REPORT_UNREAD, count);
}

function parseOpaqueRgbColor(cssColor: string): { r: number; g: number; b: number } | null {
  const match = RGB_RE.exec(cssColor.trim());
  if (!match) return null;

  if (match[4] !== undefined) {
    const rawAlpha = Number.parseFloat(match[4]);
    const alpha = match[5] === "%" ? rawAlpha / 100 : rawAlpha;
    if (!Number.isFinite(alpha) || alpha < 0.95) return null;
  }

  const r = Math.min(255, Math.max(0, Math.round(Number.parseFloat(match[1]))));
  const g = Math.min(255, Math.max(0, Math.round(Number.parseFloat(match[2]))));
  const b = Math.min(255, Math.max(0, Math.round(Number.parseFloat(match[3]))));
  if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) return null;

  return { r, g, b };
}

function toHexByte(value: number): string {
  return value.toString(16).padStart(2, "0");
}

function detectThemeSurface(): ThemeSurface {
  const candidates: (Element | null)[] = [
    document.querySelector("#main header"),
    document.querySelector("#main"),
    document.querySelector("#side"),
    document.body,
  ];

  for (const el of candidates) {
    if (!el) continue;
    const rgb = parseOpaqueRgbColor(getComputedStyle(el).backgroundColor);
    if (!rgb) continue;

    const backgroundColor = `#${toHexByte(rgb.r)}${toHexByte(rgb.g)}${toHexByte(rgb.b)}`;
    const isDark = 0.299 * rgb.r + 0.587 * rgb.g + 0.114 * rgb.b < 140;
    return { backgroundColor, isDark };
  }

  const isDark =
    document.body?.classList.contains("dark") ||
    window.matchMedia("(prefers-color-scheme: dark)").matches;

  return {
    backgroundColor: isDark ? DARK_FALLBACK_SURFACE : LIGHT_FALLBACK_SURFACE,
    isDark,
  };
}

function syncThemeSurface(): void {
  const surface = detectThemeSurface();

  if (
    lastThemeSurface &&
    lastThemeSurface.backgroundColor === surface.backgroundColor &&
    lastThemeSurface.isDark === surface.isDark
  ) {
    return;
  }

  lastThemeSurface = surface;
  ipcRenderer.send(IPC.THEME_CHANGED, surface);
}

function scheduleThemeSync(delayMs = 150): void {
  if (document.hidden || themeSyncTimer !== null) return;
  themeSyncTimer = setTimeout(() => {
    themeSyncTimer = null;
    if (document.hidden) return;
    syncThemeSurface();
  }, delayMs);
}

function mountDragStrip(): void {
  if (!document.body || document.getElementById("wafast-drag-strip")) return;

  const strip = document.createElement("div");
  strip.id = "wafast-drag-strip";
  document.body.prepend(strip);
}

function observeTitle(): void {
  const attach = (titleEl: Element): void => {
    const observer = new MutationObserver(() => reportUnreadCount());
    observer.observe(titleEl, { childList: true, characterData: true, subtree: true });
    reportUnreadCount();
  };

  const titleEl = document.querySelector("title");
  if (titleEl) {
    attach(titleEl);
    return;
  }

  reportUnreadCount();
  const target = document.head ?? document.documentElement;
  if (target) {
    const waitObserver = new MutationObserver(() => {
      const found = document.querySelector("title");
      if (!found) return;
      waitObserver.disconnect();
      attach(found);
    });
    waitObserver.observe(target, { childList: true, subtree: target !== document.head });
    return;
  }

  const fallbackTimer = setInterval(() => {
    const found = document.querySelector("title");
    if (!found) {
      reportUnreadCount();
      return;
    }
    clearInterval(fallbackTimer);
    attach(found);
  }, 1500);
}

function observeInitialHydration(): void {
  if (isHydrated || hydrationObserver) return;
  if (document.querySelector("#side")) {
    isHydrated = true;
    return;
  }
  const appRoot = document.getElementById("app");
  if (!appRoot) return;

  hydrationObserver = new MutationObserver(() => {
    scheduleThemeSync(150);
    if (document.querySelector("#side")) {
      isHydrated = true;
      hydrationObserver?.disconnect();
      hydrationObserver = null;
    }
  });
  hydrationObserver.observe(appRoot, { childList: true, subtree: true });
}

window.addEventListener("DOMContentLoaded", () => {
  mountDragStrip();
  observeTitle();
  syncThemeSurface();
  observeInitialHydration();

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) {
      syncThemeSurface();
    }
  });

  if (document.documentElement) {
    const rootObserver = new MutationObserver(() => {
      scheduleThemeSync(100);
    });
    rootObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "style", "data-theme"],
    });
  }

  if (document.body) {
    const bodyGuard = new MutationObserver(() => {
      if (!document.getElementById("wafast-drag-strip")) {
        mountDragStrip();
      }
      if (!isHydrated) {
        observeInitialHydration();
      }
      scheduleThemeSync(100);
    });
    bodyGuard.observe(document.body, {
      childList: true,
      attributes: true,
      attributeFilter: ["class", "style"],
    });
  }

  window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
    syncThemeSurface();
  });
});
