import {
  Menu,
  clipboard,
  shell,
  type BrowserWindow,
  type ContextMenuParams,
  type MenuItemConstructorOptions,
} from "electron";

import type { WaConfig } from "../shared/config";

export interface MenuActions {
  getConfig: () => WaConfig;
  updateConfig: (patch: Partial<WaConfig>) => void;
  reload: () => void;
  openDevTools: () => void;
  quit: () => void;
}

export function buildTweaksMenu(actions: MenuActions): Menu {
  const cfg = actions.getConfig();

  const template: MenuItemConstructorOptions[] = [
    {
      label: "Appearance & UI Tweaks",
      submenu: [
        {
          label: "OLED Pure Dark Theme",
          type: "checkbox",
          checked: cfg.oledDarkTheme,
          click(item) {
            actions.updateConfig({ oledDarkTheme: item.checked });
          },
        },
        {
          label: "Compact Sidebar Mode",
          type: "checkbox",
          checked: cfg.compactMode,
          click(item) {
            actions.updateConfig({ compactMode: item.checked });
          },
        },
        {
          label: "Hide Channels, Communities & Meta AI",
          type: "checkbox",
          checked: cfg.hideChannelsAndMetaAi,
          click(item) {
            actions.updateConfig({ hideChannelsAndMetaAi: item.checked });
          },
        },
        {
          label: "Fast UI Responsiveness",
          type: "checkbox",
          checked: cfg.smoothFastUi,
          click(item) {
            actions.updateConfig({ smoothFastUi: item.checked });
          },
        },
      ],
    },
    {
      label: "Privacy",
      submenu: [
        {
          label: "Privacy Blur Mode",
          accelerator: "CmdOrCtrl+Shift+B",
          type: "checkbox",
          checked: cfg.privacyBlurManual,
          click(item) {
            actions.updateConfig({ privacyBlurManual: item.checked });
          },
        },
        {
          label: "Auto-blur when Window Loses Focus",
          type: "checkbox",
          checked: cfg.privacyBlurOnUnfocus,
          click(item) {
            actions.updateConfig({ privacyBlurOnUnfocus: item.checked });
          },
        },
      ],
    },
    {
      label: "Window & Windows Integration",
      submenu: [
        {
          label: "Close to System Tray",
          type: "checkbox",
          checked: cfg.closeToTray,
          click(item) {
            actions.updateConfig({ closeToTray: item.checked });
          },
        },
        {
          label: "Always on Top",
          type: "checkbox",
          checked: cfg.alwaysOnTop,
          click(item) {
            actions.updateConfig({ alwaysOnTop: item.checked });
          },
        },
        {
          label: "Start Minimized in Tray",
          type: "checkbox",
          checked: cfg.startMinimized,
          click(item) {
            actions.updateConfig({ startMinimized: item.checked });
          },
        },
        {
          label: "Launch at Windows Login",
          type: "checkbox",
          checked: cfg.startAtLogin,
          click(item) {
            actions.updateConfig({ startAtLogin: item.checked });
          },
        },
        {
          label: "Spell Checker",
          type: "checkbox",
          checked: cfg.spellCheck,
          click(item) {
            actions.updateConfig({ spellCheck: item.checked });
          },
        },
      ],
    },
    { type: "separator" },
    {
      label: "Zoom",
      submenu: [
        {
          label: "Zoom In (Ctrl+=)",
          click() {
            actions.updateConfig({
              zoomFactor: Math.min(1.5, Number((cfg.zoomFactor + 0.1).toFixed(2))),
            });
          },
        },
        {
          label: "Zoom Out (Ctrl+-)",
          click() {
            actions.updateConfig({
              zoomFactor: Math.max(0.7, Number((cfg.zoomFactor - 0.1).toFixed(2))),
            });
          },
        },
        {
          label: "Reset Zoom (Ctrl+0)",
          click() {
            actions.updateConfig({ zoomFactor: 1 });
          },
        },
      ],
    },
    {
      label: "Reload WhatsApp Web",
      accelerator: "CmdOrCtrl+R",
      click() {
        actions.reload();
      },
    },
    {
      label: "Toggle DevTools",
      accelerator: "F12",
      click() {
        actions.openDevTools();
      },
    },
    { type: "separator" },
    {
      label: "Quit WA Fast",
      accelerator: "CmdOrCtrl+Q",
      click() {
        actions.quit();
      },
    },
  ];

  return Menu.buildFromTemplate(template);
}

export function attachContextMenu(win: BrowserWindow): void {
  win.webContents.on("context-menu", (_event, params: ContextMenuParams) => {
    const items: MenuItemConstructorOptions[] = [];

    if (params.misspelledWord && params.dictionarySuggestions.length > 0) {
      for (const suggestion of params.dictionarySuggestions.slice(0, 5)) {
        items.push({
          label: suggestion,
          click() {
            win.webContents.replaceMisspelling(suggestion);
          },
        });
      }
      items.push({ type: "separator" });
    }

    if (params.isEditable) {
      items.push(
        { role: "undo" },
        { role: "redo" },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "selectAll" },
      );
    } else if (params.selectionText.trim()) {
      items.push({ role: "copy" });
    }

    if (params.linkURL) {
      if (items.length > 0) items.push({ type: "separator" });
      items.push(
        {
          label: "Open Link in Browser",
          click() {
            shell.openExternal(params.linkURL).catch(() => {});
          },
        },
        {
          label: "Copy Link Address",
          click() {
            void clipboard.writeText(params.linkURL);
          },
        },
      );
    }

    if (params.mediaType === "image" && params.srcURL) {
      if (items.length > 0) items.push({ type: "separator" });
      items.push({
        label: "Copy Image",
        click() {
          win.webContents.copyImageAt(params.x, params.y);
        },
      });
    }

    if (items.length === 0) return;
    Menu.buildFromTemplate(items).popup({ window: win });
  });
}
