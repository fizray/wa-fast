import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { app } from "electron";

import { DEFAULT_CONFIG, type WaConfig } from "../shared/config";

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
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object") {
        return structuredClone(DEFAULT_CONFIG);
      }
      const cfg = parsed as Partial<WaConfig>;
      return {
        ...DEFAULT_CONFIG,
        ...cfg,
        windowBounds: {
          ...DEFAULT_CONFIG.windowBounds,
          ...cfg.windowBounds,
        },
      };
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
