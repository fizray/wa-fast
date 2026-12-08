import { Menu, Tray, type NativeImage } from "electron";

import type { WaConfig } from "../shared/config";
import { createAppIcon } from "./icon";
import { buildSpellCheckSubmenuItems } from "./menu";

export interface TrayActions {
  getConfig: () => WaConfig;
  updateConfig: (patch: Partial<WaConfig>) => void;
  toggleWindow: () => void;
  showWindow: () => void;
  reload: () => void;
  quit: () => void;
}

export class WaTray {
  private readonly tray: Tray;
  private readonly cleanIcon: NativeImage;
  private readonly unreadIcon: NativeImage;
  private readonly actions: TrayActions;
  private unreadCount = 0;

  constructor(actions: TrayActions) {
    this.actions = actions;
    this.cleanIcon = createAppIcon(32, false);
    this.unreadIcon = createAppIcon(32, true);
    this.tray = new Tray(this.cleanIcon);
    this.tray.setToolTip("WA Fast");
    this.tray.on("click", () => {
      this.actions.toggleWindow();
    });
    this.rebuildMenu();
  }

  setUnread(count: number): void {
    if (count === this.unreadCount) return;
    this.unreadCount = count;
    this.tray.setImage(count > 0 ? this.unreadIcon : this.cleanIcon);
    this.tray.setToolTip(count > 0 ? `WA Fast (${count} unread)` : "WA Fast");
  }

  rebuildMenu(): void {
    const cfg = this.actions.getConfig();
    const menu = Menu.buildFromTemplate([
      {
        label: "Show WA Fast",
        click: () => this.actions.showWindow(),
      },
      { type: "separator" },
      {
        label: "Close to System Tray",
        type: "checkbox",
        checked: cfg.closeToTray,
        click: (item) => this.actions.updateConfig({ closeToTray: item.checked }),
      },
      {
        label: "Always on Top",
        type: "checkbox",
        checked: cfg.alwaysOnTop,
        click: (item) => this.actions.updateConfig({ alwaysOnTop: item.checked }),
      },
      {
        label: "Start Minimized in Tray",
        type: "checkbox",
        checked: cfg.startMinimized,
        click: (item) => this.actions.updateConfig({ startMinimized: item.checked }),
      },
      {
        label: "Launch at Windows Login",
        type: "checkbox",
        checked: cfg.startAtLogin,
        click: (item) => this.actions.updateConfig({ startAtLogin: item.checked }),
      },
      {
        label: "Spell Checker",
        submenu: buildSpellCheckSubmenuItems(cfg, this.actions.updateConfig),
      },
      { type: "separator" },
      {
        label: "Reload WhatsApp Web",
        click: () => this.actions.reload(),
      },
      {
        label: "Quit WA Fast",
        click: () => this.actions.quit(),
      },
    ]);
    this.tray.setContextMenu(menu);
  }

  destroy(): void {
    this.tray.destroy();
  }
}
