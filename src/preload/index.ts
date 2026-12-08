import { ipcRenderer } from "electron";

import { DEFAULT_CONFIG, IPC, type WaConfig } from "../shared/config";

let currentConfig: WaConfig = { ...DEFAULT_CONFIG };
let windowFocused = true;
let blurBtnEl: HTMLButtonElement | null = null;
let lastReportedUnread = -1;

function applyDatasetFlags(): void {
  const root = document.documentElement;
  if (!root) return;

  const shouldBlur =
    currentConfig.privacyBlurManual || (currentConfig.privacyBlurOnUnfocus && !windowFocused);

  root.dataset.wafastOled = currentConfig.oledDarkTheme ? "1" : "0";
  root.dataset.wafastCompact = currentConfig.compactMode ? "1" : "0";
  root.dataset.wafastHideClutter = currentConfig.hideChannelsAndMetaAi ? "1" : "0";
  root.dataset.wafastFast = currentConfig.smoothFastUi ? "1" : "0";
  root.dataset.wafastBlur = shouldBlur ? "1" : "0";
  root.dataset.wafastFocused = windowFocused ? "1" : "0";

  if (blurBtnEl) {
    blurBtnEl.classList.toggle("is-active", currentConfig.privacyBlurManual);
    blurBtnEl.textContent = currentConfig.privacyBlurManual ? "Blur: On" : "Blur";
  }
}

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

function mountTitlebar(): void {
  if (!document.body || document.getElementById("wafast-titlebar")) return;

  const bar = document.createElement("div");
  bar.id = "wafast-titlebar";

  const brand = document.createElement("div");
  brand.id = "wafast-brand";

  const dot = document.createElement("span");
  dot.id = "wafast-brand-dot";

  const label = document.createElement("span");
  label.textContent = "WA Fast";

  brand.appendChild(dot);
  brand.appendChild(label);

  const actions = document.createElement("div");
  actions.id = "wafast-bar-actions";

  const blurBtn = document.createElement("button");
  blurBtn.type = "button";
  blurBtn.className = "wafast-bar-btn";
  blurBtn.title = "Toggle Privacy Blur (Ctrl+Shift+B)";
  blurBtn.textContent = currentConfig.privacyBlurManual ? "Blur: On" : "Blur";
  blurBtn.addEventListener("click", () => {
    ipcRenderer.send(IPC.TOGGLE_BLUR);
  });
  blurBtnEl = blurBtn;

  const menuBtn = document.createElement("button");
  menuBtn.id = "wafast-menu-btn";
  menuBtn.type = "button";
  menuBtn.className = "wafast-bar-btn";
  menuBtn.title = "WA Fast Tweaks (Alt+M)";
  menuBtn.textContent = "Tweaks ▾";
  menuBtn.addEventListener("click", () => {
    const rect = menuBtn.getBoundingClientRect();
    ipcRenderer.send(IPC.OPEN_MENU, {
      x: Math.round(rect.left),
      y: Math.round(rect.bottom + 4),
    });
  });

  actions.appendChild(blurBtn);
  actions.appendChild(menuBtn);

  bar.appendChild(brand);
  bar.appendChild(actions);
  document.body.prepend(bar);
  applyDatasetFlags();
}

function observeTitle(): void {
  const titleEl = document.querySelector("title");
  if (titleEl) {
    const observer = new MutationObserver(() => reportUnreadCount());
    observer.observe(titleEl, { childList: true, characterData: true, subtree: true });
  }
  reportUnreadCount();
  setInterval(reportUnreadCount, 1500);
}

function bindShortcuts(): void {
  window.addEventListener(
    "keydown",
    (ev) => {
      if ((ev.ctrlKey || ev.metaKey) && ev.shiftKey && ev.code === "KeyB") {
        ev.preventDefault();
        ipcRenderer.send(IPC.TOGGLE_BLUR);
        return;
      }

      if (ev.altKey && !ev.ctrlKey && !ev.shiftKey && ev.code === "KeyM") {
        ev.preventDefault();
        ipcRenderer.send(IPC.OPEN_MENU);
        return;
      }

      if ((ev.ctrlKey || ev.metaKey) && !ev.shiftKey && !ev.altKey) {
        if (ev.key === "=" || ev.key === "+") {
          ev.preventDefault();
          const next = Math.min(1.5, Number((currentConfig.zoomFactor + 0.1).toFixed(2)));
          ipcRenderer.invoke(IPC.SET_CONFIG, { zoomFactor: next }).catch(() => {});
        } else if (ev.key === "-") {
          ev.preventDefault();
          const next = Math.max(0.7, Number((currentConfig.zoomFactor - 0.1).toFixed(2)));
          ipcRenderer.invoke(IPC.SET_CONFIG, { zoomFactor: next }).catch(() => {});
        } else if (ev.key === "0") {
          ev.preventDefault();
          ipcRenderer.invoke(IPC.SET_CONFIG, { zoomFactor: 1 }).catch(() => {});
        }
      }
    },
    true,
  );
}

ipcRenderer.on(IPC.CONFIG_CHANGED, (_event, next: WaConfig) => {
  currentConfig = next;
  applyDatasetFlags();
});

ipcRenderer.on(IPC.FOCUS_CHANGED, (_event, focused: boolean) => {
  windowFocused = focused;
  applyDatasetFlags();
});

window.addEventListener("DOMContentLoaded", () => {
  mountTitlebar();
  observeTitle();
  bindShortcuts();

  ipcRenderer
    .invoke(IPC.GET_CONFIG)
    .then((cfg: WaConfig) => {
      currentConfig = cfg;
      applyDatasetFlags();
    })
    .catch(() => {});

  // Keep titlebar attached if WhatsApp Web replaces body children during hydration
  const bodyGuard = new MutationObserver(() => {
    if (!document.getElementById("wafast-titlebar")) {
      mountTitlebar();
    }
  });
  bodyGuard.observe(document.body, { childList: true });
});
