export type SpellCheckPreset = "id-en" | "id" | "en";

export interface WindowBounds {
  x?: number;
  y?: number;
  width: number;
  height: number;
  maximized: boolean;
}

export interface ThemeSurface {
  backgroundColor: string;
  isDark: boolean;
}

export interface NotificationPayload {
  id: number;
  title: string;
  body: string;
  silent: boolean;
  tag?: string;
  iconDataUrl?: string;
}

export interface WaConfig {
  windowBounds: WindowBounds;
  closeToTray: boolean;
  startMinimized: boolean;
  startAtLogin: boolean;
  alwaysOnTop: boolean;
  spellCheck: boolean;
  spellCheckPreset: SpellCheckPreset;
}

export const SPELLCHECK_PRESETS: Record<
  SpellCheckPreset,
  { label: string; languages: readonly string[] }
> = {
  "id-en": { label: "Indonesian + English", languages: ["id", "en-US"] },
  id: { label: "Indonesian", languages: ["id"] },
  en: { label: "English (US)", languages: ["en-US"] },
};

export const SPELLCHECK_PRESET_KEYS: readonly SpellCheckPreset[] = ["id-en", "id", "en"];

export function isSpellCheckPreset(value: unknown): value is SpellCheckPreset {
  return typeof value === "string" && Object.hasOwn(SPELLCHECK_PRESETS, value);
}

export const DEFAULT_CONFIG: WaConfig = {
  windowBounds: {
    width: 1280,
    height: 820,
    maximized: true,
  },
  closeToTray: true,
  startMinimized: false,
  startAtLogin: false,
  alwaysOnTop: false,
  spellCheck: true,
  spellCheckPreset: "id-en",
};

export const IPC = {
  REPORT_UNREAD: "wafast:report-unread",
  THEME_CHANGED: "wafast:theme-changed",
  SHOW_NOTIFICATION: "wafast:show-notification",
  CLOSE_NOTIFICATION: "wafast:close-notification",
  NOTIFICATION_CLICKED: "wafast:notification-clicked",
  NOTIFICATION_CLOSED: "wafast:notification-closed",
  TRIM_MEMORY: "wafast:trim-memory",
} as const;
