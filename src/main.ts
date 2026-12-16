import "./style.css";

import {
  BTN_LEFT,
  BTN_MIDDLE,
  BTN_RIGHT,
  checkSupport,
  createKernel,
  decodeSnapshot,
  domCodeToLinux,
  type DisplayMode,
  type KernelHandle,
} from "unkernel/web";
import { createGimpWebMcp } from "./webmcp";

const DISTRO_BASE =
  (import.meta.env.VITE_DISTRO_URL as string | undefined) ||
  "/unoci/v0/ghcr.io/taeold/ungimp:v1";
const SNAP_URL =
  (import.meta.env.VITE_SNAPSHOT_URL as string | undefined) ||
  "/gimp-warm.snap.gz";
const SNAP_W = 1280;
const SNAP_H = 760;
const MEM_MIB = 512;

const btnOpen = document.getElementById("btn-open") as HTMLButtonElement;
const fileInput = document.getElementById("file-input") as HTMLInputElement;
const btnFiles = document.getElementById("btn-files") as HTMLButtonElement;
const filesMenu = document.getElementById("files-menu") as HTMLElement;
const btnFilesRefresh = document.getElementById("btn-files-refresh") as HTMLButtonElement;
const filesList = document.getElementById("files-list") as HTMLElement;
const btnReset = document.getElementById("btn-reset") as HTMLButtonElement;
const fbCanvas = document.getElementById("fb-canvas") as HTMLCanvasElement;
const overlay = document.getElementById("overlay") as HTMLElement;
const overlayTitle = document.getElementById("overlay-title") as HTMLElement;
const overlayText = document.getElementById("overlay-text") as HTMLElement;
const progressTrack = document.getElementById("progress-track") as HTMLElement;
const progressBar = document.getElementById("progress-bar") as HTMLElement;
const btnRetry = document.getElementById("btn-retry") as HTMLButtonElement;
const errorLog = document.getElementById("error-log") as HTMLPreElement;
const dropScrim = document.getElementById("drop-scrim") as HTMLElement;

const fbCtx = fbCanvas.getContext("2d")!;

let vm: KernelHandle | null = null;
let vmReady = false;
let gimpLive = false;
let loopRunning = false;
let fbRaf = 0;
let cachedSnapRaw: Uint8Array | null = null;
let cachedDistro: { bootUrl: string; totalBytes: number; etag: string } | null = null;

function setProgress(pct: number | "indeterminate" | null): void {
  if (pct === null) {
    progressTrack.hidden = true;
    progressBar.classList.remove("indeterminate");
    return;
  }
  progressTrack.hidden = false;
  if (pct === "indeterminate") {
    progressBar.classList.add("indeterminate");
    progressBar.style.width = "";
  } else {
    progressBar.classList.remove("indeterminate");
    progressBar.style.width = `${Math.max(0, Math.min(100, pct)).toFixed(1)}%`;
  }
}

function setOverlay(
  title: string | null,
  text = "",
  opts: { progress?: number | "indeterminate" | null; retry?: boolean; log?: string } = {}
): void {
  if (title === null) {
    overlay.classList.add("hidden");
    fbCanvas.classList.add("live");
    return;
  }
  overlayTitle.textContent = title;
  overlayText.textContent = text;
  setProgress(opts.progress === undefined ? "indeterminate" : opts.progress);
  btnRetry.hidden = !opts.retry;
  if (opts.log) {
    errorLog.textContent = opts.log;
    errorLog.hidden = false;
  } else {
    errorLog.hidden = true;
  }
  overlay.classList.remove("hidden");
  fbCanvas.classList.remove("live");
}

function setControlsEnabled(enabled: boolean): void {
  btnOpen.disabled = !enabled;
  btnFiles.disabled = !enabled;
  btnReset.disabled = !enabled;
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

function stopFrameLoop(): void {
  loopRunning = false;
  if (fbRaf) {
    cancelAnimationFrame(fbRaf);
    fbRaf = 0;
  }
}

function startFrameLoop(): void {
  if (loopRunning || !vm) return;
  loopRunning = true;
  let imgData = fbCtx.createImageData(fbCanvas.width || SNAP_W, fbCanvas.height || SNAP_H);

  const tick = () => {
    if (!loopRunning || !vm) {
      loopRunning = false;
      return;
    }
    const f = vm.frame();
    if (f && f.data) {
      if (f.width !== imgData.width || f.height !== imgData.height) {
        fbCanvas.width = f.width;
        fbCanvas.height = f.height;
        imgData = fbCtx.createImageData(f.width, f.height);
      }
      imgData.data.set(f.data);
      fbCtx.putImageData(imgData, 0, 0);
    }
    fbRaf = requestAnimationFrame(tick);
  };
  fbRaf = requestAnimationFrame(tick);
}

function handleDisplayChange(mode: DisplayMode | null): void {
  if (!mode) return;
  const w = mode.width || SNAP_W;
  const h = mode.height || SNAP_H;
  if (fbCanvas.width !== w || fbCanvas.height !== h) {
    fbCanvas.width = w;
    fbCanvas.height = h;
  }
  startFrameLoop();
}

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
  "Space", "Tab", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Backspace",
  "F1", "F2", "F3", "F4", "F5", "F6", "F7", "F8", "F9", "F10", "F11", "F12",
]);

fbCanvas.addEventListener("keydown", (e) => {
  if (!vm?.evdev || !gimpLive) return;
  if (e.metaKey && ["KeyR", "KeyT", "KeyW", "KeyL", "KeyQ", "Digit5"].includes(e.code)) {
    return;
  }
  const code = domCodeToLinux(e.code);
  if (code) {
    if (e.ctrlKey || e.altKey || INTERCEPT_KEYS.has(e.code)) e.preventDefault();
    vm.evdev.key(code, true);
  }
});

fbCanvas.addEventListener("keyup", (e) => {
  if (!vm?.evdev) return;
  const code = domCodeToLinux(e.code);
  if (code) vm.evdev.key(code, false);
});

fbCanvas.addEventListener("blur", () => {
  vm?.evdev?.releaseAll();
});

async function openHostFile(file: File): Promise<void> {
  if (!vm || !vmReady) return;
  const safe = sanitizeFilename(file.name);
  const guestPath = `/work/${safe}`;
  btnOpen.textContent = "Opening…";
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    await vm.exec("sh", ["-c", `mkdir -p /work && cat > "${guestPath}"`], {
      user: "root",
      input: bytes,
    });
    await vm.exec(
      "dbus-send",
      [
        "--session",
        "--dest=org.gimp.GIMP.UI",
        "--type=method_call",
        "--print-reply",
        "/org/gimp/GIMP/UI",
        "org.gimp.GIMP.UI.Open",
        `string:file://${guestPath}`,
      ],
      { user: "root", env: { DBUS_SESSION_BUS_ADDRESS: "unix:path=/tmp/dbus-session" } }
    );
    webmcp.invalidateCache();
    fbCanvas.focus();
  } catch (err) {
    console.error("Failed to open file:", err);
  } finally {
    btnOpen.textContent = "Open…";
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
        return tab === -1 ? null : { size: Number(l.slice(0, tab)) || 0, name: l.slice(tab + 1) };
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
  btnFiles.textContent = "Saving…";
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
  } catch (err) {
    console.error("Download failed:", err);
  } finally {
    btnFiles.textContent = "Download";
  }
}

btnFiles.addEventListener("click", (e) => {
  e.stopPropagation();
  const willOpen = filesMenu.hidden;
  closeFilesMenu();
  if (willOpen) {
    filesMenu.hidden = false;
    btnFiles.setAttribute("aria-expanded", "true");
    void refreshFilesList();
  }
});

btnFilesRefresh.addEventListener("click", (e) => {
  e.stopPropagation();
  void refreshFilesList();
});

document.addEventListener("click", (e) => {
  const target = e.target as Node;
  if (!filesMenu.hidden && !filesMenu.contains(target) && !btnFiles.contains(target)) {
    closeFilesMenu();
  }
});

// Register WebMCP tools silently on document.modelContext for connected agents
const webmcp = createGimpWebMcp({
  getVm: () => (vmReady ? vm : null),
  getCanvas: () => fbCanvas,
  downloadFile: downloadGuestFile,
});

async function fetchSnapshotRaw(): Promise<Uint8Array | null> {
  if (cachedSnapRaw) return cachedSnapRaw;
  const res = await fetch(SNAP_URL);
  if (!res.ok || !res.body) return null;
  const total = Number(res.headers.get("content-length") || "0");
  let loaded = 0;

  const reader = res.body.getReader();
  const monitored = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { value, done } = await reader.read();
      if (done) {
        controller.close();
        return;
      }
      loaded += value.byteLength;
      if (total > 0) {
        const pct = (loaded / total) * 100;
        overlayText.textContent = `Loading… ${(loaded / 1048576).toFixed(1)} / ${(total / 1048576).toFixed(1)} MB`;
        setProgress(pct);
      }
      controller.enqueue(value);
    },
  });

  const decompressed = monitored.pipeThrough(
    new DecompressionStream("gzip") as unknown as ReadableWritablePair<Uint8Array, Uint8Array>
  );
  const buf = await new Response(decompressed).arrayBuffer();
  cachedSnapRaw = new Uint8Array(buf);
  return cachedSnapRaw;
}

async function resolveDistro(): Promise<{ bootUrl: string; totalBytes: number; etag: string }> {
  if (cachedDistro) return cachedDistro;
  const head = await fetch(DISTRO_BASE, { method: "HEAD" });
  if (!head.ok) {
    throw new Error(head.headers.get("x-unoci-error") || `HTTP ${head.status}`);
  }
  const totalBytes = Number(head.headers.get("content-length") || "0");
  const etag = head.headers.get("etag") || "";
  const digest = head.headers.get("x-unoci-digest")?.trim().toLowerCase() || "";
  const bootUrl = /^sha256:[a-f0-9]{64}$/.test(digest)
    ? DISTRO_BASE.replace(/:[^/]+$/, `@${digest}`)
    : DISTRO_BASE;
  cachedDistro = { bootUrl, totalBytes, etag };
  return cachedDistro;
}

async function bootVm(): Promise<void> {
  stopFrameLoop();
  closeFilesMenu();
  vmReady = false;
  gimpLive = false;
  webmcp.invalidateCache();
  setControlsEnabled(false);

  if (vm) {
    try {
      await vm.stop();
    } catch {}
    vm = null;
  }

  const support = await checkSupport();
  if (!support.ok) {
    setOverlay("Unsupported browser", `Missing: ${support.problems.join(", ")}`, { progress: null });
    return;
  }

  fbCanvas.width = SNAP_W;
  fbCanvas.height = SNAP_H;
  setOverlay("GIMP in browser", "Loading…", { progress: "indeterminate" });

  try {
    const [distro, snapRaw] = await Promise.all([resolveDistro(), fetchSnapshotRaw()]);
    if (!snapRaw) {
      throw new Error("Warm workspace snapshot not available.");
    }

    setOverlay("GIMP in browser", "Restoring…", { progress: "indeterminate" });
    const snap = decodeSnapshot(snapRaw);

    // Align HttpBase stamp URL to the current origin when ETag matches the exact snapshot EROFS
    if (snap.disks?.[0]?.stamp && distro.etag) {
      const savedEtag = snap.disks[0].stamp.match(/"[^"]+"$/)?.[0] || "";
      if (savedEtag === distro.etag) {
        const absUrl = new URL(distro.bootUrl, window.location.href).href;
        snap.disks[0].name = absUrl;
        snap.disks[0].stamp = `base ${absUrl} ${distro.totalBytes} ${distro.etag}`;
      }
    }

    const t0 = performance.now();
    const k = await createKernel({
      distro: distro.bootUrl,
      memoryMiB: MEM_MIB,
      cpus: 1,
      worker: true,
      display: { width: SNAP_W, height: SNAP_H },
      restore: snap,
      onDisplay: handleDisplayChange,
    });
    vm = k;
    vmReady = true;
    gimpLive = true;
    console.log(`[gimp] restored from snapshot in ${Math.round(performance.now() - t0)}ms`);

    startFrameLoop();
    setControlsEnabled(true);
    setOverlay(null);
    fbCanvas.focus();
    if (webmcp.live) webmcp.warmup();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    setOverlay("Failed to launch GIMP", "Could not restore workspace snapshot.", {
      progress: null,
      retry: true,
      log: msg,
    });
  }
}

btnReset.addEventListener("click", () => void bootVm());
btnRetry.addEventListener("click", () => {
  cachedSnapRaw = null;
  void bootVm();
});

void bootVm();
