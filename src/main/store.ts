import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { app } from "electron";

import {
  DEFAULT_CONFIG,
  isSpellCheckPreset,
  type WaConfig,
  type WindowBounds,
} from "../shared/config";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeWindowBounds(raw: unknown): WindowBounds {
  const defaults = DEFAULT_CONFIG.windowBounds;
  if (!isRecord(raw)) {
    return { ...defaults };
  }

  const bounds: WindowBounds = {
    width:
      typeof raw.width === "number" && Number.isFinite(raw.width) && raw.width > 0
        ? raw.width
        : defaults.width,
    height:
      typeof raw.height === "number" && Number.isFinite(raw.height) && raw.height > 0
        ? raw.height
        : defaults.height,
    maximized: typeof raw.maximized === "boolean" ? raw.maximized : defaults.maximized,
  };

  if (typeof raw.x === "number" && Number.isFinite(raw.x)) {
    bounds.x = raw.x;
  }
  if (typeof raw.y === "number" && Number.isFinite(raw.y)) {
    bounds.y = raw.y;
  }

  return bounds;
}

function normalizeConfig(raw: unknown): WaConfig {
  if (!isRecord(raw)) {
    return structuredClone(DEFAULT_CONFIG);
  }

  return {
    windowBounds: normalizeWindowBounds(raw.windowBounds),
    closeToTray:
      typeof raw.closeToTray === "boolean" ? raw.closeToTray : DEFAULT_CONFIG.closeToTray,
    startMinimized:
      typeof raw.startMinimized === "boolean" ? raw.startMinimized : DEFAULT_CONFIG.startMinimized,
    startAtLogin:
      typeof raw.startAtLogin === "boolean" ? raw.startAtLogin : DEFAULT_CONFIG.startAtLogin,
    alwaysOnTop:
      typeof raw.alwaysOnTop === "boolean" ? raw.alwaysOnTop : DEFAULT_CONFIG.alwaysOnTop,
    spellCheck: typeof raw.spellCheck === "boolean" ? raw.spellCheck : DEFAULT_CONFIG.spellCheck,
    spellCheckPreset: isSpellCheckPreset(raw.spellCheckPreset)
      ? raw.spellCheckPreset
      : DEFAULT_CONFIG.spellCheckPreset,
  };
}

export class FastJsonStore {
  private readonly filePath: string;
  private data: WaConfig;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(fileName = "config.json") {
    this.filePath = join(app.getPath("userData"), fileName);
    this.data = this.load();
  }

  private load(): WaConfig {
    try {
      if (!existsSync(this.filePath)) {
        return structuredClone(DEFAULT_CONFIG);
      }
      const raw = readFileSync(this.filePath, "utf8");
      return normalizeConfig(JSON.parse(raw));
    } catch {
      return structuredClone(DEFAULT_CONFIG);
    }
  }

  get(): WaConfig {
    return this.data;
  }

  patch(partial: Partial<WaConfig>): WaConfig {
    this.data = {
      ...this.data,
      ...partial,
      windowBounds: partial.windowBounds
        ? { ...this.data.windowBounds, ...partial.windowBounds }
        : this.data.windowBounds,
    };
    this.scheduleFlush();
    return this.data;
  }

  flushSync(): void {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    try {
      mkdirSync(dirname(this.filePath), { recursive: true });
      const tmpPath = `${this.filePath}.tmp`;
      writeFileSync(tmpPath, JSON.stringify(this.data, null, 2), "utf8");
      renameSync(tmpPath, this.filePath);
    } catch {
      // Ignore write failures during shutdown.
    }
  }

  private scheduleFlush(): void {
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      this.flushSync();
    }, 120);
  }
}
