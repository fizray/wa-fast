export interface WindowBounds {
  x?: number;
  y?: number;
  width: number;
  height: number;
  maximized: boolean;
}

export interface WaConfig {
  windowBounds: WindowBounds;
  closeToTray: boolean;
  startMinimized: boolean;
  startAtLogin: boolean;
  alwaysOnTop: boolean;
  privacyBlurOnUnfocus: boolean;
  privacyBlurManual: boolean;
  oledDarkTheme: boolean;
  compactMode: boolean;
  hideChannelsAndMetaAi: boolean;
  smoothFastUi: boolean;
  spellCheck: boolean;
  zoomFactor: number;
}

export const DEFAULT_CONFIG: WaConfig = {
  windowBounds: {
    width: 1280,
    height: 820,
    maximized: false,
  },
  closeToTray: true,
  startMinimized: false,
  startAtLogin: false,
  alwaysOnTop: false,
  privacyBlurOnUnfocus: false,
  privacyBlurManual: false,
  oledDarkTheme: true,
  compactMode: false,
  hideChannelsAndMetaAi: true,
  smoothFastUi: true,
  spellCheck: true,
  zoomFactor: 1,
};

export const IPC = {
  GET_CONFIG: "wafast:get-config",
  SET_CONFIG: "wafast:set-config",
  CONFIG_CHANGED: "wafast:config-changed",
  OPEN_MENU: "wafast:open-menu",
  REPORT_UNREAD: "wafast:report-unread",
  FOCUS_CHANGED: "wafast:focus-changed",
  TOGGLE_BLUR: "wafast:toggle-blur",
} as const;
