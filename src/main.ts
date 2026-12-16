import "./style.css";

import {
  BTN_LEFT,
  BTN_MIDDLE,
  BTN_RIGHT,
  checkSupport,
  createKernel,
  domCodeToLinux,
  type DisplayMode,
  type KernelHandle,
  type Subprocess,
} from "unkernel/web";

const DISTRO_BASE =
  (import.meta.env.VITE_DISTRO_URL as string | undefined) ||
  "/unoci/v0/ghcr.io/taeold/ungimp:v1";

const statusDot = document.getElementById("status-dot") as HTMLElement;
const statusText = document.getElementById("status-text") as HTMLElement;
const rangeMeta = document.getElementById("range-meta") as HTMLElement;
const btnOpen = document.getElementById("btn-open") as HTMLButtonElement;
const fileInput = document.getElementById("file-input") as HTMLInputElement;
const btnFiles = document.getElementById("btn-files") as HTMLButtonElement;
const filesMenu = document.getElementById("files-menu") as HTMLElement;
const btnFilesRefresh = document.getElementById("btn-files-refresh") as HTMLButtonElement;
const filesList = document.getElementById("files-list") as HTMLElement;
const btnRestart = document.getElementById("btn-restart") as HTMLButtonElement;
const stage = document.getElementById("stage") as HTMLElement;
const fbCanvas = document.getElementById("fb-canvas") as HTMLCanvasElement;
const overlay = document.getElementById("overlay") as HTMLElement;
const overlayTitle = document.getElementById("overlay-title") as HTMLElement;
const overlayText = document.getElementById("overlay-text") as HTMLElement;
const progressTrack = document.getElementById("progress-track") as HTMLElement;
const btnRetry = document.getElementById("btn-retry") as HTMLButtonElement;
const errorLog = document.getElementById("error-log") as HTMLPreElement;
const dropScrim = document.getElementById("drop-scrim") as HTMLElement;

const fbCtx = fbCanvas.getContext("2d")!;

let vm: KernelHandle | null = null;
let activeProc: Subprocess | null = null;
let vmReady = false;
let gimpLive = false;
let loopRunning = false;
let fbRaf = 0;
let runSeq = 0;
let waitingForGimp = false;
let logBuffer = "";

function setStatus(state: "warn" | "ok" | "bad", text: string): void {
  statusDot.className = `status-dot ${state === "warn" ? "" : state}`;
  statusText.textContent = text;
}

function setOverlay(
  title: string | null,
  text = "",
  opts: { loading?: boolean; retry?: boolean; showLog?: boolean } = {}
): void {
  if (title === null) {
    overlay.classList.add("hidden");
    fbCanvas.classList.add("live");
    return;
  }
  overlayTitle.textContent = title;
  overlayText.textContent = text;
  progressTrack.hidden = opts.loading === false;
  btnRetry.hidden = !opts.retry;
  errorLog.hidden = !opts.showLog;
  overlay.classList.remove("hidden");
  fbCanvas.classList.remove("live");
}

function appendLog(chunk: string): void {
  logBuffer += chunk;
  if (logBuffer.length > 24000) logBuffer = logBuffer.slice(-24000);
  errorLog.textContent = logBuffer;
  errorLog.scrollTop = errorLog.scrollHeight;
}

function setControlsEnabled(enabled: boolean): void {
  btnOpen.disabled = !enabled;
  btnFiles.disabled = !enabled;
}

function sanitizeFilename(raw: string): string {
  const base = raw.split(/[/\\]/).pop() || "image.png";
  const cleaned = base.replace(/[^A-Za-z0-9._-]/g, "_").replace(/^\.+/, "");
  return cleaned.slice(0, 120) || "image.png";
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1048576) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1048576).toFixed(1)} MB`;
}

// Detect a real GIMP frame rather than solid black or the #2b2b2b Xorg root fill
function looksLikeAppFrame(d: Uint8ClampedArray): boolean {
  const total = d.length;
  if (total < 16) return false;
  const r0 = d[0], g0 = d[1], b0 = d[2];
  const step = Math.max(4, ((total / 1024) | 0) & ~3);
  let varied = 0;
  let samples = 0;
  for (let i = 0; i < total; i += step) {
    samples++;
    const dr = Math.abs(d[i] - r0);
    const dg = Math.abs(d[i + 1] - g0);
    const db = Math.abs(d[i + 2] - b0);
    if (dr + dg + db > 36) varied++;
  }
  return samples > 0 && varied / samples > 0.14;
}

function stopFrameLoop(): void {
  loopRunning = false;
  if (fbRaf) {
    cancelAnimationFrame(fbRaf);
    fbRaf = 0;
  }
}

function startFrameLoop(): void {
  if (loopRunning) return;
  loopRunning = true;
  let imgData = fbCtx.createImageData(fbCanvas.width || 1280, fbCanvas.height || 760);

  const tick = () => {
    if (!loopRunning || !vm) return;
    const f = vm.frame();
    if (f && f.data) {
      if (f.width !== imgData.width || f.height !== imgData.height) {
        fbCanvas.width = f.width;
        fbCanvas.height = f.height;
        imgData = fbCtx.createImageData(f.width, f.height);
      }
      imgData.data.set(f.data);
      fbCtx.putImageData(imgData, 0, 0);
      if (waitingForGimp && looksLikeAppFrame(f.data)) {
        waitingForGimp = false;
        gimpLive = true;
        setControlsEnabled(true);
        setOverlay(null);
        setStatus("ok", "ready");
        fbCanvas.focus();
      }
    }
    fbRaf = requestAnimationFrame(tick);
  };
  fbRaf = requestAnimationFrame(tick);
}

function handleDisplayChange(mode: DisplayMode | null): void {
  if (!mode) return;
  const w = mode.width || 1280;
  const h = mode.height || 760;
  if (fbCanvas.width !== w || fbCanvas.height !== h) {
    fbCanvas.width = w;
    fbCanvas.height = h;
  }
  startFrameLoop();
}

// Compute normalized pointer coords inside the object-fit: contain rendered rectangle
function canvasNormCoords(e: PointerEvent): [number, number] {
  const rect = fbCanvas.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0 || fbCanvas.width <= 0 || fbCanvas.height <= 0) {
    return [0.5, 0.5];
  }
  const canvasAspect = fbCanvas.width / fbCanvas.height;
  const boxAspect = rect.width / rect.height;
  let drawW = rect.width;
  let drawH = rect.height;
  let offX = 0;
  let offY = 0;
  if (boxAspect > canvasAspect) {
    drawW = rect.height * canvasAspect;
    offX = (rect.width - drawW) / 2;
  } else {
    drawH = rect.width / canvasAspect;
    offY = (rect.height - drawH) / 2;
  }
  const x = Math.max(0, Math.min(1, (e.clientX - rect.left - offX) / drawW));
  const y = Math.max(0, Math.min(1, (e.clientY - rect.top - offY) / drawH));
  return [x, y];
}

function domButtonToEvdev(btn: number): number {
  if (btn === 0) return BTN_LEFT;
  if (btn === 1) return BTN_MIDDLE;
  if (btn === 2) return BTN_RIGHT;
  return 0;
}

fbCanvas.addEventListener("pointermove", (e) => {
  if (!vm?.evdev || !gimpLive) return;
  const [x, y] = canvasNormCoords(e);
  vm.evdev.moveTo(x, y);
});

fbCanvas.addEventListener("pointerdown", (e) => {
  closeFilesMenu();
  fbCanvas.focus();
  if (!vm?.evdev || !gimpLive) return;
  const [x, y] = canvasNormCoords(e);
  vm.evdev.moveTo(x, y);
  const code = domButtonToEvdev(e.button);
  if (code) {
    fbCanvas.setPointerCapture(e.pointerId);
    vm.evdev.tabletButton(code, true);
  }
});

fbCanvas.addEventListener("pointerup", (e) => {
  if (!vm?.evdev) return;
  const code = domButtonToEvdev(e.button);
  if (code) {
    try {
      fbCanvas.releasePointerCapture(e.pointerId);
    } catch {}
    vm.evdev.tabletButton(code, false);
  }
});

fbCanvas.addEventListener("contextmenu", (e) => e.preventDefault());

fbCanvas.addEventListener(
  "wheel",
  (e) => {
    if (!vm?.evdev || !gimpLive) return;
    const clicks = e.deltaY < 0 ? 1 : e.deltaY > 0 ? -1 : 0;
    if (clicks) {
      vm.evdev.tabletWheel(clicks);
      e.preventDefault();
    }
  },
  { passive: false }
);

const INTERCEPT_KEYS = new Set([
  "Space",
  "Tab",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Backspace",
  "F1",
  "F2",
  "F3",
  "F4",
  "F5",
  "F6",
  "F7",
  "F8",
  "F9",
  "F10",
  "F11",
  "F12",
]);

fbCanvas.addEventListener("keydown", (e) => {
  if (!vm?.evdev || !gimpLive) return;
  // Let browser tab/window management shortcuts pass through on macOS
  if (e.metaKey && ["KeyR", "KeyT", "KeyW", "KeyL", "KeyQ", "Digit5"].includes(e.code)) {
    return;
  }
  const code = domCodeToLinux(e.code);
  if (code) {
    if (e.ctrlKey || e.altKey || INTERCEPT_KEYS.has(e.code)) {
      e.preventDefault();
    }
    vm.evdev.key(code, true);
  }
});

fbCanvas.addEventListener("keyup", (e) => {
  if (!vm?.evdev) return;
  const code = domCodeToLinux(e.code);
  if (code) {
    vm.evdev.key(code, false);
  }
});

fbCanvas.addEventListener("blur", () => {
  vm?.evdev?.releaseAll();
});

// Open / upload a host file into /work and open it in GIMP
async function openHostFile(file: File): Promise<void> {
  if (!vm || !vmReady) return;
  const safe = sanitizeFilename(file.name);
  const guestPath = `/work/${safe}`;
  setStatus("warn", `opening ${safe}…`);
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    await vm.exec("sh", ["-c", `mkdir -p /work && cat > "${guestPath}"`], {
      user: "root",
      input: bytes,
    });
    if (gimpLive) {
      await vm.exec("gimp-open", [guestPath], { user: "root" });
      setStatus("ok", "ready");
      fbCanvas.focus();
    } else {
      await startGimp(guestPath);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    setStatus("bad", "open failed");
    appendLog(`Failed to open ${safe}: ${msg}\n`);
  }
}

btnOpen.addEventListener("click", () => {
  closeFilesMenu();
  fileInput.value = "";
  fileInput.click();
});

fileInput.addEventListener("change", () => {
  const f = fileInput.files?.[0];
  if (f) void openHostFile(f);
});

// Drag & drop anywhere on the window
let dragDepth = 0;
window.addEventListener("dragenter", (e) => {
  if (!e.dataTransfer?.types.includes("Files")) return;
  e.preventDefault();
  dragDepth++;
  dropScrim.hidden = false;
});
window.addEventListener("dragover", (e) => {
  if (!e.dataTransfer?.types.includes("Files")) return;
  e.preventDefault();
});
window.addEventListener("dragleave", () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) dropScrim.hidden = true;
});
window.addEventListener("drop", (e) => {
  e.preventDefault();
  dragDepth = 0;
  dropScrim.hidden = true;
  const f = e.dataTransfer?.files?.[0];
  if (f && vmReady) void openHostFile(f);
});

// Download popover for files saved inside /work
function closeFilesMenu(): void {
  filesMenu.hidden = true;
  btnFiles.setAttribute("aria-expanded", "false");
}

async function refreshFilesList(): Promise<void> {
  if (!vm || !vmReady) return;
  filesList.innerHTML = `<div class="files-empty">Loading…</div>`;
  try {
    const res = await vm.exec(
      "sh",
      [
        "-c",
        `cd /work 2>/dev/null && ls -1t | while IFS= read -r f; do [ -f "$f" ] && printf '%s\\t%s\\n' "$(wc -c < "$f" | tr -d ' ')" "$f"; done`,
      ],
      { user: "root" }
    );
    const rows = res.stdout
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean)
      .map((l) => {
        const tab = l.indexOf("\t");
        if (tab === -1) return null;
        return { size: Number(l.slice(0, tab)) || 0, name: l.slice(tab + 1) };
      })
      .filter((r): r is { size: number; name: string } => r !== null);

    if (rows.length === 0) {
      filesList.innerHTML = `<div class="files-empty">No files in /work yet</div>`;
      return;
    }

    filesList.innerHTML = "";
    for (const r of rows) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "file-row";
      btn.innerHTML = `<span class="file-name"></span><span class="file-size">${formatBytes(r.size)}</span>`;
      (btn.querySelector(".file-name") as HTMLElement).textContent = r.name;
      btn.addEventListener("click", () => void downloadGuestFile(r.name));
      filesList.appendChild(btn);
    }
  } catch {
    filesList.innerHTML = `<div class="files-empty">Could not read /work</div>`;
  }
}

async function downloadGuestFile(name: string): Promise<void> {
  if (!vm || !vmReady) return;
  closeFilesMenu();
  setStatus("warn", `downloading ${name}…`);
  try {
    const res = await vm.exec("cat", [`/work/${name}`], {
      user: "root",
      encoding: "buffer",
      maxBuffer: 128 * 1024 * 1024,
    });
    const bytes = new Uint8Array(res.stdout.byteLength);
    bytes.set(res.stdout);
    const blob = new Blob([bytes], { type: "application/octet-stream" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    setStatus("ok", "ready");
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    setStatus("bad", "download failed");
    appendLog(`Download failed for ${name}: ${msg}\n`);
  }
}

btnFiles.addEventListener("click", (e) => {
  e.stopPropagation();
  const willOpen = filesMenu.hidden;
  if (willOpen) {
    filesMenu.hidden = false;
    btnFiles.setAttribute("aria-expanded", "true");
    void refreshFilesList();
  } else {
    closeFilesMenu();
  }
});

btnFilesRefresh.addEventListener("click", (e) => {
  e.stopPropagation();
  void refreshFilesList();
});

document.addEventListener("click", (e) => {
  if (!filesMenu.hidden && !filesMenu.contains(e.target as Node) && e.target !== btnFiles) {
    closeFilesMenu();
  }
});

async function stopGimp(): Promise<void> {
  gimpLive = false;
  waitingForGimp = false;
  if (activeProc) {
    try {
      activeProc.kill("SIGKILL");
      await activeProc.close();
    } catch {}
    activeProc = null;
  }
  if (vm) {
    try {
      await vm.exec("sh", ["-c", "pkill -9 -f 'gimp-2.10' 2>/dev/null || true"], { user: "root" });
    } catch {}
    vm.evdev?.releaseAll();
  }
}

async function startGimp(initialFile?: string): Promise<void> {
  if (!vm) return;
  const seq = ++runSeq;
  await stopGimp();
  if (seq !== runSeq) return;

  setStatus("warn", "starting GIMP…");
  setOverlay("GIMP", "Launching workspace…", { loading: true });
  setControlsEnabled(false);
  startFrameLoop();

  const args = initialFile ? [initialFile] : [];
  const proc = await vm.spawn("gimp-run", args, {
    pty: false,
    user: "root",
    cwd: "/work",
    env: {
      HOME: "/root",
      DISPLAY: ":0",
      XDG_RUNTIME_DIR: "/tmp",
      XDG_CONFIG_HOME: "/root/.config",
      XDG_CACHE_HOME: "/root/.cache",
      GIMP2_DIRECTORY: "/root/.config/GIMP/2.10",
      PATH: "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
      NO_AT_BRIDGE: "1",
    },
  });
  activeProc = proc;
  waitingForGimp = true;

  const pump = async (stream: ReadableStream<Uint8Array> | null) => {
    if (!stream) return;
    const reader = stream.getReader();
    const dec = new TextDecoder();
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value && seq === runSeq) {
          appendLog(dec.decode(value, { stream: true }));
        }
      }
    } catch {}
  };
  void pump(proc.stdout);
  void pump(proc.stderr);

  proc.ended
    .then(async (res) => {
      if (seq !== runSeq) return;
      activeProc = null;
      gimpLive = false;
      waitingForGimp = false;
      setControlsEnabled(false);
      if (res.type === "exit" && res.code === 0) {
        setStatus("warn", "closed");
        setOverlay("GIMP closed", "Click Retry to launch again.", { loading: false, retry: true });
      } else {
        // Grab tail of Xorg log if present
        try {
          const xlog = await vm?.exec("sh", ["-c", "tail -n 30 /tmp/Xorg.log 2>/dev/null || true"], {
            user: "root",
          });
          if (xlog?.stdout) appendLog(`\n--- Xorg.log ---\n${xlog.stdout}\n`);
        } catch {}
        const label = res.type === "exit" ? `exit ${res.code}` : res.type;
        setStatus("bad", `stopped (${label})`);
        setOverlay("GIMP failed to start", `Process ended (${label}).`, {
          loading: false,
          retry: true,
          showLog: true,
        });
      }
    })
    .catch(() => {});
}

async function bootVm(): Promise<void> {
  stopFrameLoop();
  closeFilesMenu();
  vmReady = false;
  gimpLive = false;
  logBuffer = "";
  errorLog.textContent = "";
  setControlsEnabled(false);

  if (vm) {
    try {
      await vm.stop();
    } catch {}
    vm = null;
  }

  const support = await checkSupport();
  if (!support.ok) {
    setStatus("bad", "unsupported");
    setOverlay("Unsupported browser", `Missing required features: ${support.problems.join(", ")}.`, {
      loading: false,
    });
    return;
  }

  setStatus("warn", "resolving image…");
  setOverlay("GIMP", "Connecting to container image…", { loading: true });

  let totalBytes = 0;
  let bootUrl = DISTRO_BASE;
  try {
    const head = await fetch(DISTRO_BASE, { method: "HEAD" });
    if (!head.ok) {
      throw new Error(head.headers.get("x-unoci-error") || `HTTP ${head.status}`);
    }
    totalBytes = Number(head.headers.get("content-length") || "0");
    const digest = head.headers.get("x-unoci-digest")?.trim().toLowerCase() || "";
    if (/^sha256:[a-f0-9]{64}$/.test(digest)) {
      bootUrl = DISTRO_BASE.replace(/:[^/]+$/, `@${digest}`);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    setStatus("bad", "image error");
    appendLog(`Image resolve failed: ${msg}\n`);
    setOverlay("Could not load image", msg, { loading: false, retry: true, showLog: true });
    return;
  }

  const rect = stage.getBoundingClientRect();
  const dispW = Math.max(960, Math.min(1600, Math.floor(rect.width))) & ~1;
  const dispH = Math.max(600, Math.min(1000, Math.floor(rect.height))) & ~1;
  fbCanvas.width = dispW;
  fbCanvas.height = dispH;

  setStatus("warn", "booting linux…");
  setOverlay("GIMP", "Booting Linux in WebAssembly…", { loading: true });

  const t0 = performance.now();
  try {
    const k = await createKernel({
      distro: bootUrl,
      memoryMiB: 512,
      worker: true,
      display: { width: dispW, height: dispH },
      gpu: true,
      onDisplay: handleDisplayChange,
      onProgress: (p) => {
        if ("stage" in p && p.stage) {
          setStatus("warn", `boot: ${p.stage}`);
        }
      },
    });
    vm = k;
    vmReady = true;
    const sec = ((performance.now() - t0) / 1000).toFixed(1);
    setStatus("warn", `linux in ${sec}s · starting GIMP…`);

    const updateStats = () => {
      if (!vm) return;
      try {
        const s = vm.stats();
        const bytesRead = s.block?.bytesRead ?? 0;
        const gotMiB = (bytesRead / 1048576).toFixed(1);
        if (totalBytes > 0) {
          const totMiB = (totalBytes / 1048576).toFixed(1);
          const pct = Math.min(100, Math.round((bytesRead / totalBytes) * 100));
          rangeMeta.textContent = `${gotMiB} / ${totMiB} MiB (${pct}%)`;
        } else {
          rangeMeta.textContent = `${gotMiB} MiB`;
        }
      } catch {}
    };
    updateStats();
    const timer = window.setInterval(() => {
      if (vm !== k) {
        clearInterval(timer);
        return;
      }
      updateStats();
    }, 1000);

    await startGimp();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    setStatus("bad", "boot failed");
    appendLog(`Boot error: ${msg}\n`);
    setOverlay("Boot failed", msg, { loading: false, retry: true, showLog: true });
  }
}

function handleRestart(): void {
  closeFilesMenu();
  if (vmReady) {
    void startGimp();
  } else {
    void bootVm();
  }
}

btnRestart.addEventListener("click", handleRestart);
btnRetry.addEventListener("click", handleRestart);

void bootVm();
