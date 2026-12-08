import { createRequire } from "node:module";

const PROCESS_SET_QUOTA = 0x0100;
const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
const TRIM_ACCESS = PROCESS_SET_QUOTA | PROCESS_QUERY_LIMITED_INFORMATION;

type NativeFn = ReturnType<ReturnType<typeof import("koffi").load>["func"]>;

interface WinMemoryApi {
  openProcess: NativeFn;
  emptyWorkingSet: NativeFn;
  closeHandle: NativeFn;
}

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
