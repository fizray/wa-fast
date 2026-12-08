import { createRequire } from "node:module";

const PROCESS_SET_QUOTA = 0x0100;
const PROCESS_SET_INFORMATION = 0x0200;
const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
const TRIM_ACCESS = PROCESS_SET_QUOTA | PROCESS_QUERY_LIMITED_INFORMATION;
const ECO_ACCESS = PROCESS_SET_INFORMATION;

const NORMAL_PRIORITY_CLASS = 0x00000020;
const IDLE_PRIORITY_CLASS = 0x00000040;
const PROCESS_POWER_THROTTLING = 4;
const PROCESS_POWER_THROTTLING_CURRENT_VERSION = 1;
const PROCESS_POWER_THROTTLING_EXECUTION_SPEED = 0x1;

type NativeFn = ReturnType<ReturnType<typeof import("koffi").load>["func"]>;

interface WinMemoryApi {
  openProcess: NativeFn;
  emptyWorkingSet: NativeFn;
  setPriorityClass: NativeFn;
  setProcessInformation: NativeFn;
  closeHandle: NativeFn;
}

const ECO_ON_STATE = Buffer.alloc(12);
ECO_ON_STATE.writeUInt32LE(PROCESS_POWER_THROTTLING_CURRENT_VERSION, 0);
ECO_ON_STATE.writeUInt32LE(PROCESS_POWER_THROTTLING_EXECUTION_SPEED, 4);
ECO_ON_STATE.writeUInt32LE(PROCESS_POWER_THROTTLING_EXECUTION_SPEED, 8);

const ECO_OFF_STATE = Buffer.alloc(12);
ECO_OFF_STATE.writeUInt32LE(PROCESS_POWER_THROTTLING_CURRENT_VERSION, 0);
ECO_OFF_STATE.writeUInt32LE(PROCESS_POWER_THROTTLING_EXECUTION_SPEED, 4);
ECO_OFF_STATE.writeUInt32LE(0, 8);

let cachedApi: WinMemoryApi | null | undefined;

function isKoffiModule(value: unknown): value is typeof import("koffi") {
  return (
    typeof value === "object" &&
    value !== null &&
    "load" in value &&
    typeof value.load === "function"
  );
}

function loadWinMemoryApi(): WinMemoryApi | null {
  if (cachedApi !== undefined) return cachedApi;
  if (process.platform !== "win32") {
    cachedApi = null;
    return null;
  }
  try {
    const req = createRequire(import.meta.url);
    const loaded: unknown = req("koffi");
    if (!isKoffiModule(loaded)) {
      cachedApi = null;
      return null;
    }
    const kernel32 = loaded.load("kernel32.dll");
    cachedApi = {
      openProcess: kernel32.func("void* __stdcall OpenProcess(uint32, bool, uint32)"),
      emptyWorkingSet: kernel32.func("bool __stdcall K32EmptyWorkingSet(void*)"),
      setPriorityClass: kernel32.func("bool __stdcall SetPriorityClass(void*, uint32)"),
      setProcessInformation: kernel32.func(
        "bool __stdcall SetProcessInformation(void*, uint32, void*, uint32)",
      ),
      closeHandle: kernel32.func("bool __stdcall CloseHandle(void*)"),
    };
  } catch {
    cachedApi = null;
  }
  return cachedApi;
}

export function trimAppWorkingSets(pids: readonly number[]): void {
  const api = loadWinMemoryApi();
  if (!api) return;

  const uniquePids = new Set(pids);
  for (const pid of uniquePids) {
    if (!Number.isInteger(pid) || pid <= 0) continue;
    const handle: unknown = api.openProcess(TRIM_ACCESS, false, pid);
    if (!handle) continue;
    try {
      api.emptyWorkingSet(handle);
    } finally {
      api.closeHandle(handle);
    }
  }
}

export function setAppEfficiencyMode(pids: readonly number[], enabled: boolean): void {
  const api = loadWinMemoryApi();
  if (!api) return;

  const priority = enabled ? IDLE_PRIORITY_CLASS : NORMAL_PRIORITY_CLASS;
  const throttleState = enabled ? ECO_ON_STATE : ECO_OFF_STATE;
  const uniquePids = new Set(pids);

  for (const pid of uniquePids) {
    if (!Number.isInteger(pid) || pid <= 0) continue;
    const handle: unknown = api.openProcess(ECO_ACCESS, false, pid);
    if (!handle) continue;
    try {
      api.setPriorityClass(handle, priority);
      api.setProcessInformation(
        handle,
        PROCESS_POWER_THROTTLING,
        throttleState,
        throttleState.byteLength,
      );
    } finally {
      api.closeHandle(handle);
    }
  }
}
