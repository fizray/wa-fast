import {
  Menu,
  clipboard,
  shell,
  type BrowserWindow,
  type ContextMenuParams,
  type MenuItemConstructorOptions,
} from "electron";

import { SPELLCHECK_PRESETS, SPELLCHECK_PRESET_KEYS, type WaConfig } from "../shared/config";

export interface ContextMenuOptions {
  getConfig: () => WaConfig;
  updateConfig: (patch: Partial<WaConfig>) => void;
}

export function buildSpellCheckSubmenuItems(
  cfg: WaConfig,
  updateConfig: (patch: Partial<WaConfig>) => void,
): MenuItemConstructorOptions[] {
  return [
    {
      label: "Enable Spell Checker",
      type: "checkbox",
      checked: cfg.spellCheck,
      click(item) {
        updateConfig({ spellCheck: item.checked });
      },
    },
    { type: "separator" },
    ...SPELLCHECK_PRESET_KEYS.map((preset): MenuItemConstructorOptions => ({
      label: SPELLCHECK_PRESETS[preset].label,
      type: "radio",
      checked: cfg.spellCheckPreset === preset,
      click() {
        updateConfig({ spellCheckPreset: preset });
      },
    })),
  ];
}

export function attachContextMenu(win: BrowserWindow, options: ContextMenuOptions): void {
  win.webContents.on("context-menu", (_event, params: ContextMenuParams) => {
    const items: MenuItemConstructorOptions[] = [];

    if (params.misspelledWord) {
      for (const suggestion of params.dictionarySuggestions.slice(0, 8)) {
        items.push({
          label: suggestion,
          click() {
            win.webContents.replaceMisspelling(suggestion);
          },
        });
      }
      items.push(
        {
          label: `Add "${params.misspelledWord}" to Dictionary`,
          click() {
            win.webContents.session.addWordToSpellCheckerDictionary(params.misspelledWord);
          },
        },
        { type: "separator" },
      );
    }

    if (params.isEditable) {
      const cfg = options.getConfig();
      items.push(
        { role: "undo" },
        { role: "redo" },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "selectAll" },
        { type: "separator" },
        {
          label: "Spell Check",
          submenu: buildSpellCheckSubmenuItems(cfg, options.updateConfig),
        },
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
