import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { deflateSync } from "node:zlib";

const ROOT_DIR = resolve(import.meta.dirname, "..");
const ELECTRON_EXE = join(ROOT_DIR, "node_modules", "electron", "dist", "electron.exe");

function parseArgs(argv) {
  const opts = {
    workload: "heavy",
    runs: 5,
    trayWaitMs: 6000,
    json: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--workload" && argv[i + 1]) {
      opts.workload = argv[++i];
    } else if (arg === "--runs" && argv[i + 1]) {
      opts.runs = Math.max(1, Number.parseInt(argv[++i], 10));
    } else if (arg === "--tray-wait-ms" && argv[i + 1]) {
      opts.trayWaitMs = Math.max(1000, Number.parseInt(argv[++i], 10));
    } else if (arg === "--json") {
      opts.json = true;
    }
  }
  return opts;
}

function getFreePort() {
  return new Promise((resolvePort, reject) => {
    const srv = createNetServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => resolvePort(port));
    });
  });
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

// Minimal valid PNG generator so each test image is a genuine unique decoded RGBA bitmap.
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, "ascii");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([lenBuf, body, crcBuf]);
}

function generateTestPng(seed, width = 512, height = 512) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  const rBase = (seed * 53) & 255;
  const gBase = (seed * 97) & 255;
  const bBase = (seed * 193) & 255;
  for (let y = 0; y < height; y++) {
    const rowOff = y * (stride + 1);
    raw[rowOff] = 0;
    for (let x = 0; x < width; x++) {
      const p = rowOff + 1 + x * 4;
      raw[p] = (rBase + ((x ^ y) & 127)) & 255;
      raw[p + 1] = (gBase + ((x + y) & 127)) & 255;
      raw[p + 2] = (bBase + ((x * 3 + y) & 127)) & 255;
      raw[p + 3] = 255;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(raw, { level: 1 })),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function startWorkloadServer(workload) {
  const pngCache = new Map();
  if (workload === "heavy") {
    for (let i = 0; i < 48; i++) {
      pngCache.set(i, generateTestPng(i + 1, 512, 512));
    }
  }

  const swJs = `
self.addEventListener("install", (e) => { self.skipWaiting(); });
self.addEventListener("activate", (e) => { e.waitUntil(self.clients.claim()); });
self.addEventListener("fetch", (e) => {
  if (e.request.url.endsWith("/sw-ping")) {
    e.respondWith(new Response("pong", { status: 200 }));
  }
});
`;

  const lightHtml = `<!doctype html>
<html class="dark"><head><meta charset="utf-8"><title>WhatsApp</title>
<style>
  body { margin: 0; background: #161717; color: #e9edef; font: 14px system-ui; display: flex; height: 100vh; }
  #side { width: 320px; background: #111b21; overflow-y: auto; border-right: 1px solid #222e35; }
  #main { flex: 1; display: flex; flex-direction: column; background: #0b141a; }
  #main header { height: 56px; background: #202c33; display: flex; align-items: center; padding: 0 16px; }
  #messages { flex: 1; overflow-y: auto; padding: 16px; }
  .msg { padding: 8px 12px; margin: 6px 0; background: #202c33; border-radius: 8px; max-width: 560px; }
</style></head>
<body class="dark">
  <div id="app" style="display:flex;width:100%;height:100%;">
    <div id="side"><div class="chat">Chat 1</div></div>
    <div id="main"><header>Light Chat</header><div id="messages"></div></div>
  </div>
<script>
window.__bench = {
  bgTicks: 0,
  ready: false,
  swReady: false,
  errors: [],
  runActiveBench: async () => ({ scrollP95Ms: 16.6, scrollAvgFps: 60, scrollFrames: 60, chatSwitchP95Ms: 1, chatSwitches: 5 }),
  runWakeBench: async () => ({ wakeScrollP95Ms: 16.6, wakeSwitchP95Ms: 1 }),
  startBgTicks: () => {
    window.__bench.bgTicks = 0;
    window.__bench._bgTimer = setInterval(() => { window.__bench.bgTicks++; }, 500);
  },
  stopBgTicks: () => {
    clearInterval(window.__bench._bgTimer);
    return window.__bench.bgTicks;
  },
};
const box = document.getElementById("messages");
for (let i = 0; i < 10; i++) {
  const d = document.createElement("div");
  d.className = "msg";
  d.textContent = "Hello light message " + i;
  box.appendChild(d);
}
window.__bench.ready = true;
</script></body></html>`;

  const heavyHtml = `<!doctype html>
<html class="dark"><head><meta charset="utf-8"><title>(3) WhatsApp</title>
<style>
  * { box-sizing: border-box; }
  body { margin: 0; background: #161717; color: #e9edef; font: 14px system-ui; height: 100vh; overflow: hidden; }
  #app { display: flex; width: 100%; height: 100%; }
  #side { width: 340px; background: #111b21; overflow-y: auto; border-right: 1px solid #222e35; }
  .chat-row { display: flex; align-items: center; gap: 10px; padding: 10px 12px; border-bottom: 1px solid #1f2c33; }
  .chat-row img { width: 44px; height: 44px; border-radius: 50%; object-fit: cover; flex: none; }
  #main { flex: 1; display: flex; flex-direction: column; background: #0b141a; min-width: 0; }
  #main header { height: 56px; background: #202c33; display: flex; align-items: center; padding: 0 16px; font-weight: 600; flex: none; }
  #messages { flex: 1; overflow-y: auto; padding: 16px; will-change: scroll-position; }
  .msg { padding: 8px 12px; margin: 8px 0; background: #202c33; border-radius: 8px; max-width: 620px; }
  .msg img { display: block; width: 256px; height: 256px; margin-top: 6px; border-radius: 6px; object-fit: cover; }
</style></head>
<body class="dark">
  <div id="app">
    <div id="side"></div>
    <div id="main">
      <header id="chat-header">Heavy Chat 0</header>
      <div id="messages"></div>
    </div>
  </div>
<script>
const errors = [];
window.addEventListener("error", (e) => errors.push(String(e.message || e)));
window.addEventListener("unhandledrejection", (e) => errors.push(String(e.reason || e)));

// Live chat store (~25 MB retained) + ephemeral decryption churn (~50 MB garbage)
const chatStore = [];
for (let c = 0; c < 200; c++) {
  const msgs = [];
  for (let m = 0; m < 80; m++) {
    msgs.push({
      id: "msg_" + c + "_" + m,
      sender: "Contact " + ((c * 7 + m) % 50),
      body: ("Encrypted payload message #" + m + " in chat " + c + " ").repeat(24),
      imgIdx: m % 4 === 0 ? ((c + m) % 48) : -1,
      ts: 1700000000000 + m * 1000,
    });
  }
  chatStore.push({ id: c, name: "Chat Room " + c, avatar: c % 48, msgs });
}

// Simulate Signal/IndexedDB sync JSON churn that leaves collectable V8 heap garbage
function runSyncChurn() {
  let checksum = 0;
  const temp = [];
  for (let i = 0; i < 1200; i++) {
    const raw = JSON.stringify({
      idx: i,
      blob: "x".repeat(32768),
      meta: [i, i + 1, i + 2],
    });
    const parsed = JSON.parse(raw);
    checksum += parsed.blob.length;
    temp.push(parsed);
  }
  temp.length = 0;
  return checksum;
}

const sideEl = document.getElementById("side");
const msgsEl = document.getElementById("messages");
const headerEl = document.getElementById("chat-header");

function renderSidebar() {
  const frag = document.createDocumentFragment();
  for (const chat of chatStore) {
    const row = document.createElement("div");
    row.className = "chat-row";
    const img = document.createElement("img");
    img.src = "/img/" + chat.avatar + ".png";
    img.decoding = "sync";
    const info = document.createElement("div");
    info.textContent = chat.name + " - " + chat.msgs[0].body.slice(0, 42);
    row.appendChild(img);
    row.appendChild(info);
    frag.appendChild(row);
  }
  sideEl.appendChild(frag);
}

function renderChat(chatIdx) {
  const chat = chatStore[chatIdx % chatStore.length];
  headerEl.textContent = chat.name;
  const frag = document.createDocumentFragment();
  for (let i = 0; i < chat.msgs.length; i++) {
    const m = chat.msgs[i];
    const el = document.createElement("div");
    el.className = "msg";
    el.textContent = m.sender + ": " + m.body.slice(0, 180);
    if (m.imgIdx >= 0) {
      const img = document.createElement("img");
      img.src = "/img/" + m.imgIdx + ".png";
      img.decoding = "sync";
      el.appendChild(img);
    }
    frag.appendChild(el);
  }
  msgsEl.replaceChildren(frag);
  // Force layout read to measure true render cost
  return msgsEl.scrollHeight;
}

function waitImagesLoaded() {
  const imgs = Array.from(document.images);
  return Promise.all(
    imgs.map((img) =>
      img.complete
        ? Promise.resolve()
        : new Promise((res) => {
            img.addEventListener("load", res, { once: true });
            img.addEventListener("error", res, { once: true });
          }),
    ),
  );
}

function percentile(arr, p) {
  const sorted = [...arr].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx] || 0;
}

function runScrollFrames(frameCount) {
  return new Promise((resolveScroll) => {
    const deltas = [];
    let last = performance.now();
    let count = 0;
    let dir = 1;
    function step(now) {
      if (count > 0) deltas.push(now - last);
      last = now;
      msgsEl.scrollTop += dir * 64;
      if (msgsEl.scrollTop + msgsEl.clientHeight >= msgsEl.scrollHeight - 4) dir = -1;
      if (msgsEl.scrollTop <= 0) dir = 1;
      count++;
      if (count <= frameCount) {
        requestAnimationFrame(step);
      } else {
        const avg = deltas.reduce((a, b) => a + b, 0) / Math.max(1, deltas.length);
        resolveScroll({
          p95Ms: Number(percentile(deltas, 95).toFixed(2)),
          avgFps: Number((1000 / Math.max(1, avg)).toFixed(1)),
          frames: deltas.length,
        });
      }
    }
    requestAnimationFrame(step);
  });
}

async function runChatSwitches(n) {
  const times = [];
  for (let i = 0; i < n; i++) {
    const t0 = performance.now();
    renderChat(i);
    await new Promise((r) => requestAnimationFrame(r));
    times.push(performance.now() - t0);
  }
  return {
    p95Ms: Number(percentile(times, 95).toFixed(2)),
    switches: times.length,
  };
}

// Exercise preload unread observer & notification shim
function exercisePreload() {
  document.title = "(5) WhatsApp";
  try {
    const n = new Notification("Benchmark Ping", { body: "Testing bridge", silent: true, tag: "bench-1" });
    setTimeout(() => n.close(), 50);
  } catch (e) {
    errors.push("Notification error: " + String(e));
  }
  setTimeout(() => { document.title = "WhatsApp"; }, 100);
}

window.__bench = {
  bgTicks: 0,
  ready: false,
  swReady: false,
  churnBytes: 0,
  errors,
  async init() {
    renderSidebar();
    renderChat(0);
    // Load all 48 unique images so image cache & GPU textures are genuinely populated
    const pre = document.createElement("div");
    pre.style.cssText = "position:fixed;left:0;top:0;width:1px;height:1px;opacity:0.01;overflow:hidden;";
    for (let i = 0; i < 48; i++) {
      const img = document.createElement("img");
      img.src = "/img/" + i + ".png";
      pre.appendChild(img);
    }
    document.body.appendChild(pre);
    await waitImagesLoaded();
    this.churnBytes = runSyncChurn();
    if ("serviceWorker" in navigator) {
      try {
        const reg = await navigator.serviceWorker.register("/sw.js");
        await navigator.serviceWorker.ready;
        await fetch("/sw-ping");
        this.swReady = Boolean(reg);
      } catch (e) {
        errors.push("SW error: " + String(e));
      }
    }
    exercisePreload();
    this.ready = true;
  },
  async runActiveBench() {
    const scroll = await runScrollFrames(120);
    const sw = await runChatSwitches(20);
    // Run one more churn pass so GC-able memory exists right before RAM sampling
    this.churnBytes += runSyncChurn();
    return {
      scrollP95Ms: scroll.p95Ms,
      scrollAvgFps: scroll.avgFps,
      scrollFrames: scroll.frames,
      chatSwitchP95Ms: sw.p95Ms,
      chatSwitches: sw.switches,
    };
  },
  startBgTicks() {
    this.bgTicks = 0;
    this._bgTimer = setInterval(() => { this.bgTicks++; }, 500);
  },
  stopBgTicks() {
    clearInterval(this._bgTimer);
    return this.bgTicks;
  },
  async runWakeBench() {
    const scroll = await runScrollFrames(60);
    const sw = await runChatSwitches(10);
    return {
      wakeScrollP95Ms: scroll.p95Ms,
      wakeSwitchP95Ms: sw.p95Ms,
    };
  },
};

void window.__bench.init();
</script></body></html>`;

  return new Promise((resolveSrv, reject) => {
    const server = createServer((req, res) => {
      const url = req.url || "/";
      if (url === "/sw.js") {
        res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8" });
        res.end(swJs);
        return;
      }
      const imgMatch = /^\/img\/(\d+)\.png$/.exec(url);
      if (imgMatch) {
        const id = Number.parseInt(imgMatch[1], 10);
        const buf = pngCache.get(id);
        if (buf) {
          res.writeHead(200, {
            "Content-Type": "image/png",
            "Cache-Control": "public, max-age=3600",
          });
          res.end(buf);
          return;
        }
      }
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(workload === "light" ? lightHtml : heavyHtml);
    });
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      resolveSrv({ server, url: `http://127.0.0.1:${port}/` });
    });
  });
}

function psExec(script) {
  const out = execFileSync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", script],
    { encoding: "utf8", timeout: 25000, windowsHide: true },
  );
  return out.trim();
}

function measureProcessTree(rootPid) {
  const script = `
$root = ${rootPid}
$all = Get-CimInstance Win32_Process
$byId = @{}
$byParent = @{}
foreach ($p in $all) {
  $pidInt = [int]$p.ProcessId
  $ppidInt = [int]$p.ParentProcessId
  $byId[$pidInt] = $p
  if (-not $byParent.ContainsKey($ppidInt)) { $byParent[$ppidInt] = [System.Collections.ArrayList]::new() }
  [void]$byParent[$ppidInt].Add($pidInt)
}
$rootProc = $byId[$root]
$rootCreated = if ($rootProc) { $rootProc.CreationDate } else { $null }
$rootName = if ($rootProc) { $rootProc.Name } else { $null }
$seen = @{}
$queue = [System.Collections.Queue]::new()
$queue.Enqueue($root)
while ($queue.Count -gt 0) {
  $id = [int]$queue.Dequeue()
  if ($seen.ContainsKey($id)) { continue }
  $cur = $byId[$id]
  if (-not $cur) { continue }
  if ($id -ne $root -and $rootName -and $cur.Name -ne $rootName) { continue }
  if ($id -ne $root -and $rootCreated -and $cur.CreationDate -lt $rootCreated) { continue }
  $seen[$id] = $true
  if ($byParent.ContainsKey($id)) {
    foreach ($c in $byParent[$id]) { $queue.Enqueue($c) }
  }
}
$perf = Get-CimInstance Win32_PerfRawData_PerfProc_Process | Where-Object { $seen.ContainsKey([int]$_.IDProcess) }
$perfById = @{}
foreach ($pf in $perf) { $perfById[[int]$pf.IDProcess] = $pf }
$procs = @()
foreach ($id in $seen.Keys) {
  $proc = $byId[$id]
  $pf = $perfById[$id]
  if (-not $proc -or -not $pf) { continue }
  $type = if ($proc.CommandLine -match '--type=([^\\s"]+)') { $matches[1] } else { 'browser' }
  $sub = if ($proc.CommandLine -match '--utility-sub-type=([^\\s"]+)') { $matches[1] } else { '' }
  $label = if ($sub) { "$type/$sub" } else { $type }
  $procs += [PSCustomObject]@{
    pid = $id
    type = $label
    privCommitMB = [math]::Round([double]$pf.PrivateBytes / 1MB, 2)
    privWSMB = [math]::Round([double]$pf.WorkingSetPrivate / 1MB, 2)
    totalWSMB = [math]::Round([double]$pf.WorkingSet / 1MB, 2)
  }
}
ConvertTo-Json -InputObject @($procs) -Compress
`;
  const raw = psExec(script);
  const procs = raw ? JSON.parse(raw) : [];
  const arr = Array.isArray(procs) ? procs : [procs];
  let privCommitMB = 0;
  let privWSMB = 0;
  let totalWSMB = 0;
  const byType = {};
  for (const p of arr) {
    privCommitMB += p.privCommitMB;
    privWSMB += p.privWSMB;
    totalWSMB += p.totalWSMB;
    const key = p.type.startsWith("utility/network")
      ? "network"
      : p.type.startsWith("utility/audio")
        ? "audio"
        : p.type;
    if (!byType[key]) byType[key] = { count: 0, privCommitMB: 0, privWSMB: 0 };
    byType[key].count++;
    byType[key].privCommitMB = Number((byType[key].privCommitMB + p.privCommitMB).toFixed(2));
    byType[key].privWSMB = Number((byType[key].privWSMB + p.privWSMB).toFixed(2));
  }
  return {
    processCount: arr.length,
    privCommitMB: Number(privCommitMB.toFixed(2)),
    privWSMB: Number(privWSMB.toFixed(2)),
    totalWSMB: Number(totalWSMB.toFixed(2)),
    byType,
    procs: arr,
  };
}

function windowAction(rootPid, action) {
  const script = `
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class WinUtil {
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern int GetWindowTextLength(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr hWnd, uint uCmd);

  public static IntPtr FindMainWindow(uint pid, bool onlyVisible) {
    IntPtr found = IntPtr.Zero;
    EnumWindows((hWnd, lParam) => {
      uint wPid;
      GetWindowThreadProcessId(hWnd, out wPid);
      if (wPid == pid && GetWindow(hWnd, 4) == IntPtr.Zero) {
        if (!onlyVisible || IsWindowVisible(hWnd)) {
          if (GetWindowTextLength(hWnd) > 0) {
            found = hWnd;
            return false;
          }
        }
      }
      return true;
    }, IntPtr.Zero);
    return found;
  }
}
"@
$h = [WinUtil]::FindMainWindow([uint32]${rootPid}, $false)
if ("${action}" -eq "close") {
  $vis = [WinUtil]::FindMainWindow([uint32]${rootPid}, $true)
  if ($vis -ne [IntPtr]::Zero) {
    [void][WinUtil]::PostMessage($vis, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero)
    Write-Output "posted"
  } else {
    Write-Output "not_found"
  }
} elseif ("${action}" -eq "is_visible") {
  $vis = [WinUtil]::FindMainWindow([uint32]${rootPid}, $true)
  Write-Output ($(if ($vis -ne [IntPtr]::Zero) { "true" } else { "false" }))
}
`;
  return psExec(script);
}

class CdpClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.nextId = 1;
    this.pending = new Map();
  }

  async connect() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((res, rej) => {
      this.ws.addEventListener("open", res, { once: true });
      this.ws.addEventListener("error", rej, { once: true });
    });
    this.ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve: res, reject: rej } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) rej(new Error(msg.error.message || JSON.stringify(msg.error)));
        else res(msg.result);
      }
    });
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((res, rej) => {
      this.pending.set(id, { resolve: res, reject: rej });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async evaluate(expression) {
    const res = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.text || JSON.stringify(res.exceptionDetails));
    }
    return res.result?.value;
  }

  close() {
    try {
      this.ws?.close();
    } catch {
      // Ignore close errors.
    }
  }
}

async function waitForPageTarget(debugPort, timeoutMs = 25000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const resp = await fetch(`http://127.0.0.1:${debugPort}/json/list`);
      if (resp.ok) {
        const list = await resp.json();
        const page = list.find(
          (t) =>
            t.type === "page" &&
            t.webSocketDebuggerUrl &&
            !t.url.startsWith("devtools://"),
        );
        if (page) return page;
      }
    } catch {
      // Retry until ready.
    }
    await sleep(100);
  }
  throw new Error("Timed out waiting for Electron CDP page target");
}

function killProcessTree(pid) {
  if (!pid) return;
  try {
    execFileSync("taskkill.exe", ["/PID", String(pid), "/T", "/F"], {
      stdio: "ignore",
      windowsHide: true,
    });
  } catch {
    // Already exited.
  }
}

async function runSingleTrial(opts, benchUrl) {
  const debugPort = await getFreePort();
  const userDataDir = mkdtempSync(join(tmpdir(), "wafast-bench-"));
  const env = { ...process.env };
  if (benchUrl) {
    env.WA_FAST_BENCH_URL = benchUrl;
  } else {
    delete env.WA_FAST_BENCH_URL;
  }

  const tSpawn = performance.now();
  const child = spawn(
    ELECTRON_EXE,
    [
      ROOT_DIR,
      `--user-data-dir=${userDataDir}`,
      `--remote-debugging-port=${debugPort}`,
    ],
    {
      cwd: ROOT_DIR,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: false,
    },
  );

  let stderrLines = [];
  child.stderr.on("data", (chunk) => {
    stderrLines.push(String(chunk));
  });

  let cdp = null;
  try {
    const target = await waitForPageTarget(debugPort);
    cdp = new CdpClient(target.webSocketDebuggerUrl);
    await cdp.connect();
    await cdp.send("Runtime.enable");
    await cdp.send("Performance.enable");

    const readyDeadline = Date.now() + 45000;
    if (opts.workload === "whatsapp") {
      while (Date.now() < readyDeadline) {
        const state = await cdp.evaluate(
          `({ ready: document.readyState === "complete" && Boolean(document.getElementById("app") && document.getElementById("app").childElementCount > 0), drag: Boolean(document.getElementById("wafast-drag-strip")), notif: Boolean(window.__wafastNotifInstalled) })`,
        );
        if (state && state.ready) break;
        await sleep(200);
      }
      await sleep(5000);
    } else {
      while (Date.now() < readyDeadline) {
        const ready = await cdp.evaluate(`Boolean(window.__bench && window.__bench.ready)`);
        if (ready) break;
        await sleep(100);
      }
    }
    const startupMs = Number((performance.now() - tSpawn).toFixed(1));

    // Verify preload invariants
    const checks = await cdp.evaluate(`({
      dragStrip: Boolean(document.getElementById("wafast-drag-strip")),
      notifInstalled: Boolean(window.__wafastNotifInstalled),
      swReady: Boolean(window.__bench ? window.__bench.swReady : true),
      benchErrors: window.__bench ? window.__bench.errors : [],
    })`);

    let activePerf = {
      scrollP95Ms: 0,
      scrollAvgFps: 0,
      scrollFrames: 0,
      chatSwitchP95Ms: 0,
      chatSwitches: 0,
    };
    if (opts.workload !== "whatsapp") {
      activePerf = await cdp.evaluate(`window.__bench.runActiveBench()`);
    }

    // Brief settle for steady-state active RAM
    await sleep(1500);
    const activeRam = measureProcessTree(child.pid);
    const activePerfMetrics = await cdp.send("Performance.getMetrics");
    const metricMap = Object.fromEntries(
      (activePerfMetrics.metrics || []).map((m) => [m.name, m.value]),
    );
    const activeJsHeapUsedMB = Number(((metricMap.JSHeapUsedSize || 0) / (1024 * 1024)).toFixed(2));
    const activeJsHeapTotalMB = Number(
      ((metricMap.JSHeapTotalSize || 0) / (1024 * 1024)).toFixed(2),
    );

    // Hide to tray via real WM_CLOSE
    if (opts.workload !== "whatsapp") {
      await cdp.evaluate(`window.__bench.startBgTicks()`);
    } else {
      await cdp.evaluate(`(() => { window.__waBgTicks = 0; window.__waBgT = setInterval(() => { window.__waBgTicks++; }, 500); })()`);
    }

    const closeRes = windowAction(child.pid, "close");
    await sleep(500);
    const visibleAfterClose = windowAction(child.pid, "is_visible") === "true";

    await sleep(opts.trayWaitMs);
    const trayRam = measureProcessTree(child.pid);
    const trayPerfMetrics = await cdp.send("Performance.getMetrics");
    const trayMetricMap = Object.fromEntries(
      (trayPerfMetrics.metrics || []).map((m) => [m.name, m.value]),
    );
    const trayJsHeapUsedMB = Number(
      ((trayMetricMap.JSHeapUsedSize || 0) / (1024 * 1024)).toFixed(2),
    );
    const trayJsHeapTotalMB = Number(
      ((trayMetricMap.JSHeapTotalSize || 0) / (1024 * 1024)).toFixed(2),
    );

    const bgTicks =
      opts.workload !== "whatsapp"
        ? await cdp.evaluate(`window.__bench.stopBgTicks()`)
        : await cdp.evaluate(`(() => { clearInterval(window.__waBgT); return window.__waBgTicks; })()`);

    // Wake from tray via real second-instance trigger
    const tWake = performance.now();
    const wakeProc = spawn(ELECTRON_EXE, [ROOT_DIR, `--user-data-dir=${userDataDir}`], {
      cwd: ROOT_DIR,
      env,
      stdio: "ignore",
      windowsHide: true,
    });
    let visibleAfterWake = false;
    const wakeDeadline = Date.now() + 10000;
    while (Date.now() < wakeDeadline) {
      if (windowAction(child.pid, "is_visible") === "true") {
        visibleAfterWake = true;
        break;
      }
      await sleep(25);
    }
    await cdp.evaluate(`new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))`);
    const wakeMs = Number((performance.now() - tWake).toFixed(1));
    try {
      wakeProc.kill();
    } catch {
      // Second instance exits itself.
    }

    let wakePerf = { wakeScrollP95Ms: 0, wakeSwitchP95Ms: 0 };
    if (opts.workload !== "whatsapp") {
      wakePerf = await cdp.evaluate(`window.__bench.runWakeBench()`);
    }

    const errors = [...(checks.benchErrors || [])];
    if (!checks.dragStrip) errors.push("Missing #wafast-drag-strip");
    if (!checks.notifInstalled) errors.push("Missing __wafastNotifInstalled");
    if (opts.workload === "heavy" && !checks.swReady) errors.push("ServiceWorker not ready");
    if (closeRes !== "posted") errors.push(`WM_CLOSE failed: ${closeRes}`);
    if (visibleAfterClose) errors.push("Window stayed visible after WM_CLOSE");
    if (!visibleAfterWake) errors.push("Window failed to restore on second-instance");
    if (bgTicks <= 0) errors.push("Background keepalive ticks stopped while hidden");

    const compositePrivCommitMB = Number(
      (0.5 * activeRam.privCommitMB + 0.5 * trayRam.privCommitMB).toFixed(2),
    );
    const compositePrivWSMB = Number(
      (0.5 * activeRam.privWSMB + 0.5 * trayRam.privWSMB).toFixed(2),
    );

    return {
      startupMs,
      wakeMs,
      bgTicks,
      activePerf,
      wakePerf,
      activeRam,
      trayRam,
      activeJsHeapUsedMB,
      activeJsHeapTotalMB,
      trayJsHeapUsedMB,
      trayJsHeapTotalMB,
      compositePrivCommitMB,
      compositePrivWSMB,
      errorCount: errors.length,
      errors,
    };
  } finally {
    cdp?.close();
    killProcessTree(child.pid);
    await sleep(300);
    try {
      rmSync(userDataDir, { recursive: true, force: true });
    } catch {
      // Ignore Windows handle lag.
    }
  }
}

function stats(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median =
    sorted.length % 2 === 1
      ? sorted[mid]
      : Number(((sorted[mid - 1] + sorted[mid]) / 2).toFixed(2));
  return {
    median: Number(median.toFixed(2)),
    min: Number(sorted[0].toFixed(2)),
    max: Number(sorted[sorted.length - 1].toFixed(2)),
    spread: Number((sorted[sorted.length - 1] - sorted[0]).toFixed(2)),
  };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  let srv = null;
  let benchUrl = null;
  if (opts.workload !== "whatsapp") {
    srv = await startWorkloadServer(opts.workload);
    benchUrl = srv.url;
  }

  const trials = [];
  try {
    for (let i = 0; i < opts.runs; i++) {
      const t = await runSingleTrial(opts, benchUrl);
      trials.push(t);
      if (!opts.json) {
        console.error(
          `[run ${i + 1}/${opts.runs}] compositePriv=${t.compositePrivCommitMB}MB (active=${t.activeRam.privCommitMB}MB/${t.activeRam.privWSMB}MB_pws, tray=${t.trayRam.privCommitMB}MB/${t.trayRam.privWSMB}MB_pws) procs=${t.activeRam.processCount}->${t.trayRam.processCount} startup=${t.startupMs}ms scrollP95=${t.activePerf.scrollP95Ms}ms switchP95=${t.activePerf.chatSwitchP95Ms}ms wake=${t.wakeMs}ms bgTicks=${t.bgTicks} errs=${t.errorCount}`,
        );
      }
    }
  } finally {
    srv?.server.close();
  }

  const totalErrors = trials.reduce((acc, t) => acc + t.errorCount, 0);
  const summary = {
    workload: opts.workload,
    runs: opts.runs,
    trayWaitMs: opts.trayWaitMs,
    totalErrors,
    errors: trials.flatMap((t) => t.errors),
    compositePrivCommitMB: stats(trials.map((t) => t.compositePrivCommitMB)),
    compositePrivWSMB: stats(trials.map((t) => t.compositePrivWSMB)),
    activePrivCommitMB: stats(trials.map((t) => t.activeRam.privCommitMB)),
    activePrivWSMB: stats(trials.map((t) => t.activeRam.privWSMB)),
    activeTotalWSMB: stats(trials.map((t) => t.activeRam.totalWSMB)),
    trayPrivCommitMB: stats(trials.map((t) => t.trayRam.privCommitMB)),
    trayPrivWSMB: stats(trials.map((t) => t.trayRam.privWSMB)),
    trayTotalWSMB: stats(trials.map((t) => t.trayRam.totalWSMB)),
    activeJsHeapUsedMB: stats(trials.map((t) => t.activeJsHeapUsedMB)),
    activeJsHeapTotalMB: stats(trials.map((t) => t.activeJsHeapTotalMB)),
    trayJsHeapUsedMB: stats(trials.map((t) => t.trayJsHeapUsedMB)),
    trayJsHeapTotalMB: stats(trials.map((t) => t.trayJsHeapTotalMB)),
    activeProcessCount: stats(trials.map((t) => t.activeRam.processCount)),
    trayProcessCount: stats(trials.map((t) => t.trayRam.processCount)),
    startupMs: stats(trials.map((t) => t.startupMs)),
    wakeMs: stats(trials.map((t) => t.wakeMs)),
    bgTicks: stats(trials.map((t) => t.bgTicks)),
    scrollP95Ms: stats(trials.map((t) => t.activePerf.scrollP95Ms)),
    scrollAvgFps: stats(trials.map((t) => t.activePerf.scrollAvgFps)),
    scrollFrames: stats(trials.map((t) => t.activePerf.scrollFrames)),
    chatSwitchP95Ms: stats(trials.map((t) => t.activePerf.chatSwitchP95Ms)),
    chatSwitches: stats(trials.map((t) => t.activePerf.chatSwitches)),
    wakeScrollP95Ms: stats(trials.map((t) => t.wakePerf.wakeScrollP95Ms)),
    wakeSwitchP95Ms: stats(trials.map((t) => t.wakePerf.wakeSwitchP95Ms)),
    sampleActiveBreakdown: trials[Math.floor(trials.length / 2)].activeRam.byType,
    sampleTrayBreakdown: trials[Math.floor(trials.length / 2)].trayRam.byType,
  };

  if (opts.json) {
    console.log(JSON.stringify(summary, null, 2));
  } else {
    console.log("\n=== SUMMARY ===");
    console.log(JSON.stringify(summary, null, 2));
  }
  if (totalErrors > 0) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
