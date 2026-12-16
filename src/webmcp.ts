import type { KernelHandle } from "unkernel/web";
import { loadPdb, searchPdb, type PdbIndex } from "./pdb";
import type { CompileResult, GimpContextInfo, GimpLayerInfo } from "./sandbox";

export interface WebMcpToolSpec {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean };
  execute: (input: Record<string, any>) => Promise<Record<string, unknown>>;
}

export interface ToolCallLog {
  id: number;
  name: string;
  input: Record<string, any>;
  status: "running" | "ok" | "error";
  ms?: number;
  summary?: string;
}

interface ModelContextLike {
  registerTool: (spec: WebMcpToolSpec) => unknown;
}

export interface GimpWebMcpBridge {
  readonly live: boolean;
  readonly tools: WebMcpToolSpec[];
  call: (name: string, input?: Record<string, any>) => Promise<Record<string, unknown>>;
  runScriptFu: (body: string, opts?: { timeoutSec?: number }) => Promise<{ ok: boolean; out: string; error?: string }>;
  warmup: () => void;
  invalidateCache: () => void;
  getPdb: () => Promise<PdbIndex>;
}

const DBUS_ENV = {
  DBUS_SESSION_BUS_ADDRESS: "unix:path=/tmp/dbus-session",
  DISPLAY: ":0",
  HOME: "/root",
  XDG_RUNTIME_DIR: "/tmp",
};

const DEFAULT_MOCK_CTX: GimpContextInfo = {
  live: false,
  imageId: 1,
  name: "canvas.png",
  width: 960,
  height: 600,
  foreground: [0, 0, 0],
  layers: [
    {
      index: 0,
      id: 2,
      name: "Background",
      visible: true,
      opacity: 100,
      width: 960,
      height: 600,
      mode: 28,
      modeName: "LAYER_MODE_NORMAL",
      offsetX: 0,
      offsetY: 0,
      hasAlpha: true,
      isText: false,
      active: true,
    },
  ],
};

function scmStr(s: string): string {
  return `"${String(s).replace(/\0/g, "").replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\r?\n/g, "\\n")}"`;
}

// Scheme helper prologue injected into every BatchRun
const SCHEME_PRELUDE = `
(define (wmcp-write path txt)
  (let ((p (open-output-file path)))
    (display txt p)
    (close-output-port p)))
(define (wmcp-active-img)
  (let* ((res (gimp-image-list))
         (cnt (car res))
         (vec (cadr res)))
    (if (<= cnt 0)
      (error "No open image in GIMP. Call gimp.newImage(width, height) first.")
      (aref vec 0))))
(define (wmcp-emit-state)
  (let* ((res (gimp-image-list))
         (cnt (car res))
         (vec (cadr res))
         (sep (string (integer->char 9)))
         (p (open-output-file __wmcp_out)))
    (if (<= cnt 0)
      (begin (display "NONE" p) (newline p))
      (let* ((img (aref vec 0))
             (w (car (gimp-image-width img)))
             (h (car (gimp-image-height img)))
             (name (car (gimp-image-get-name img)))
             (fg (car (gimp-context-get-foreground)))
             (lres (gimp-image-get-layers img))
             (lcnt (car lres))
             (lvec (cadr lres))
             (act (car (gimp-image-get-active-layer img))))
        (display "IMG" p) (display sep p)
        (display img p) (display sep p)
        (display name p) (display sep p)
        (display w p) (display sep p)
        (display h p) (display sep p)
        (display (car fg) p) (display "," p) (display (cadr fg) p) (display "," p) (display (caddr fg) p) (display sep p)
        (display cnt p)
        (newline p)
        (let loop ((i 0))
          (if (< i lcnt)
            (begin
              (let* ((ly (aref lvec i))
                     (offs (gimp-drawable-offsets ly)))
                (display "LYR" p) (display sep p)
                (display i p) (display sep p)
                (display ly p) (display sep p)
                (display (car (gimp-item-get-name ly)) p) (display sep p)
                (display (car (gimp-item-get-visible ly)) p) (display sep p)
                (display (car (gimp-layer-get-opacity ly)) p) (display sep p)
                (display (car (gimp-drawable-width ly)) p) (display sep p)
                (display (car (gimp-drawable-height ly)) p) (display sep p)
                (display (if (= ly act) 1 0) p) (display sep p)
                (display (car (gimp-layer-get-mode ly)) p) (display sep p)
                (display (car offs) p) (display sep p)
                (display (cadr offs) p) (display sep p)
                (display (car (gimp-drawable-has-alpha ly)) p) (display sep p)
                (display (car (gimp-item-is-text-layer ly)) p)
                (newline p))
              (loop (+ i 1)))))))
    (close-output-port p)))
`;

function parseStateOutput(
  out: string,
  modeNames?: Map<number, string>
): { ctx: GimpContextInfo | null; openImages: number } {
  const lines = out.split("\n").filter(Boolean);
  if (lines.length === 0 || lines[0].trim() === "NONE") {
    return { ctx: null, openImages: 0 };
  }
  let imageId = 0;
  let name = "";
  let width = 0;
  let height = 0;
  let foreground: [number, number, number] = [0, 0, 0];
  let openImages = 1;
  const layers: GimpLayerInfo[] = [];

  for (const line of lines) {
    const parts = line.split("\t");
    if (parts[0] === "IMG") {
      imageId = Number(parts[1]) || 0;
      name = parts[2] || "";
      width = Number(parts[3]) || 0;
      height = Number(parts[4]) || 0;
      const rgb = (parts[5] || "0,0,0").split(",").map(Number);
      foreground = [rgb[0] || 0, rgb[1] || 0, rgb[2] || 0];
      openImages = Number(parts[6]) || 1;
    } else if (parts[0] === "LYR") {
      const mode = Number(parts[9] ?? 28);
      const modeName = modeNames?.get(mode);
      layers.push({
        index: Number(parts[1]),
        id: Number(parts[2]),
        name: parts[3] || "",
        visible: parts[4] === "1",
        opacity: Number(parts[5]),
        width: Number(parts[6]),
        height: Number(parts[7]),
        mode,
        ...(modeName ? { modeName } : {}),
        offsetX: Number(parts[10] ?? 0),
        offsetY: Number(parts[11] ?? 0),
        hasAlpha: parts[12] === "1",
        isText: parts[13] === "1",
        active: parts[8] === "1",
      });
    }
  }
  if (!width || !height) return { ctx: null, openImages };
  return {
    openImages,
    ctx: { live: true, imageId, name, width, height, foreground, layers },
  };
}

function waitForRepaint(settleMs = 150, frames = 3): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(() => {
      let left = frames;
      const step = () => {
        if (--left <= 0) resolve();
        else requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    }, settleMs);
  });
}

let sandboxModPromise: Promise<typeof import("./sandbox")> | null = null;
function loadSandbox() {
  if (!sandboxModPromise) {
    sandboxModPromise = import("./sandbox").catch((err) => {
      sandboxModPromise = null;
      throw err;
    });
  }
  return sandboxModPromise;
}

export function createGimpWebMcp(deps: {
  getVm: () => KernelHandle | null;
  getCanvas: () => HTMLCanvasElement;
  downloadFile: (name: string) => Promise<void>;
  onLog?: (entry: ToolCallLog) => void;
}): GimpWebMcpBridge {
  let seq = 0;
  let callSeq = 0;
  let queue: Promise<unknown> = Promise.resolve();
  let lastCtx: GimpContextInfo | null = null;
  let cachedPdb: PdbIndex | null = null;
  let inFlightState: Promise<{ ok: boolean; ctx: GimpContextInfo | null; openImages: number; error?: string }> | null = null;

  async function ensurePdb(): Promise<PdbIndex> {
    if (cachedPdb) return cachedPdb;
    cachedPdb = await loadPdb();
    return cachedPdb;
  }

  function enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const next = queue.then(fn, fn);
    queue = next.catch(() => {});
    return next;
  }

  async function runScriptFu(
    body: string,
    opts: { timeoutSec?: number } = {}
  ): Promise<{ ok: boolean; out: string; error?: string }> {
    return enqueue(async () => {
      const vm = deps.getVm();
      if (!vm) return { ok: false, out: "", error: "GIMP is not running yet." };

      const id = ++seq;
      const cmdFile = `/tmp/wmcp-${id}.scm`;
      const outFile = `/tmp/wmcp-${id}.out`;
      const doneFile = `/tmp/wmcp-${id}.done`;
      const timeoutSec = Math.max(5, Math.min(240, opts.timeoutSec ?? 120));

      const wrapped = `
${SCHEME_PRELUDE}
(define __wmcp_out ${scmStr(outFile)})
(define __wmcp_done ${scmStr(doneFile)})
${body}
(wmcp-write __wmcp_done "ok")
`;

      try {
        const prep = await vm.exec(
          "sh",
          ["-c", `rm -f ${outFile} ${doneFile} && cat > ${cmdFile} && wc -l < /tmp/gimp.log 2>/dev/null || echo 0`],
          { user: "root", input: wrapped }
        );
        const logStart = Number(prep.stdout.trim()) || 0;

        const dbus = await vm.exec(
          "dbus-send",
          [
            "--session",
            "--dest=org.gimp.GIMP.UI",
            "--type=method_call",
            "--print-reply",
            "/org/gimp/GIMP/UI",
            "org.gimp.GIMP.UI.BatchRun",
            "string:plug-in-script-fu-eval",
            `string:(load "${cmdFile}")`,
          ],
          { user: "root", env: DBUS_ENV }
        );

        if (dbus.exitCode !== 0) {
          return { ok: false, out: "", error: `D-Bus BatchRun failed: ${dbus.stderr || dbus.stdout}`.trim() };
        }

        const iters = Math.max(10, Math.ceil(timeoutSec / 0.25));
        const wait = await vm.exec(
          "sh",
          [
            "-c",
            `i=0
while [ ! -f ${doneFile} ] && [ $i -lt ${iters} ]; do
  if tail -n +$((${logStart} + 1)) /tmp/gimp.log 2>/dev/null | grep -q "batch command experienced an execution error"; then
    echo "STATUS:err"
    tail -n +$((${logStart} + 1)) /tmp/gimp.log 2>/dev/null | tail -n 8
    rm -f ${cmdFile} ${outFile} ${doneFile}
    exit 0
  fi
  sleep 0.25
  i=$((i + 1))
done
if [ -f ${doneFile} ]; then
  echo "STATUS:ok"
  cat ${outFile} 2>/dev/null || true
else
  echo "STATUS:timeout"
  tail -n 6 /tmp/gimp.log 2>/dev/null || true
fi
rm -f ${cmdFile} ${outFile} ${doneFile}`,
          ],
          { user: "root" }
        );

        const text = wait.stdout;
        const nl = text.indexOf("\n");
        const header = (nl === -1 ? text : text.slice(0, nl)).trim();
        const payload = (nl === -1 ? "" : text.slice(nl + 1)).trim();
        if (header === "STATUS:ok") {
          return { ok: true, out: payload };
        }
        return {
          ok: false,
          out: "",
          error: payload || (header === "STATUS:timeout" ? "Timed out waiting for GIMP Script-Fu." : "Script-Fu error."),
        };
      } catch (err) {
        return { ok: false, out: "", error: err instanceof Error ? err.message : String(err) };
      }
    });
  }

  function fetchLiveState(): Promise<{ ok: boolean; ctx: GimpContextInfo | null; openImages: number; error?: string }> {
    if (inFlightState) return inFlightState;
    inFlightState = runScriptFu("(wmcp-emit-state)", { timeoutSec: 45 })
      .then((r) => {
        if (!r.ok) return { ok: false, ctx: null, openImages: 0, error: r.error };
        const parsed = parseStateOutput(r.out, cachedPdb?.layerModeNames);
        if (parsed.ctx) lastCtx = parsed.ctx;
        return { ok: true, ctx: parsed.ctx, openImages: parsed.openImages };
      })
      .finally(() => {
        inFlightState = null;
      });
    return inFlightState;
  }

  async function runNativeUndo(steps: number): Promise<{ ok: boolean; error?: string }> {
    return enqueue(async () => {
      const vm = deps.getVm();
      if (!vm) return { ok: false, error: "GIMP is not running yet." };
      const n = Math.max(1, Math.min(20, Math.round(steps)));
      // GIMP 2.10 does not expose gimp-image-undo in its PDB; trigger native Ctrl+Z via X11.
      const res = await vm.exec(
        "sh",
        [
          "-c",
          `wid=$(xdotool search --onlyvisible --class gimp 2>/dev/null | head -n 1)
if [ -n "$wid" ]; then
  xdotool windowactivate --sync "$wid" 2>/dev/null || xdotool windowfocus --sync "$wid" 2>/dev/null || true
fi
# Omit --window so xdotool uses XTEST (GTK2 ignores synthetic XSendEvent keystrokes)
xdotool key --clearmodifiers --repeat ${n} --delay 200 ctrl+z
sleep 0.5`,
        ],
        { user: "root", env: DBUS_ENV }
      );
      if (res.exitCode !== 0) {
        return { ok: false, error: `xdotool undo failed: ${res.stderr || res.stdout}`.trim() };
      }
      return { ok: true };
    });
  }

  async function compile(
    code: string,
    lang: "js" | "scheme",
    opts: { undoGroup?: boolean; preserveContext?: boolean; fullPreview?: boolean } = {}
  ): Promise<CompileResult> {
    const [pdb, sandbox] = await Promise.all([ensurePdb(), loadSandbox()]);
    const ctx = lastCtx ?? DEFAULT_MOCK_CTX;
    if (lang === "scheme") {
      return sandbox.validateScheme(code, pdb, ctx.live);
    }
    return sandbox.compileAndValidateJs(code, pdb, ctx, opts);
  }

  const tools: WebMcpToolSpec[] = [];
  const toolMap = new Map<string, WebMcpToolSpec>();

  function define(spec: WebMcpToolSpec): void {
    const rawExec = spec.execute;
    const wrapped: WebMcpToolSpec = {
      ...spec,
      execute: async (input = {}) => {
        const id = ++callSeq;
        const t0 = performance.now();
        deps.onLog?.({ id, name: spec.name, input, status: "running" });
        try {
          const res = await rawExec(input || {});
          const ms = Math.round(performance.now() - t0);
          const ok = res.ok !== false;
          const summary = ok
            ? typeof res.message === "string"
              ? res.message
              : "done"
            : String(res.error || (Array.isArray(res.errors) && res.errors[0]?.message) || "failed");
          deps.onLog?.({ id, name: spec.name, input, status: ok ? "ok" : "error", ms, summary });
          return res;
        } catch (err) {
          const ms = Math.round(performance.now() - t0);
          const msg = err instanceof Error ? err.message : String(err);
          deps.onLog?.({ id, name: spec.name, input, status: "error", ms, summary: msg });
          return { ok: false, error: msg };
        }
      },
    };
    tools.push(wrapped);
    toolMap.set(spec.name, wrapped);
  }

  define({
    name: "inspect",
    title: "Inspect GIMP workspace",
    description:
      "Return the active GIMP image metadata (dimensions, foreground RGB, open image count, and full layer stack including mode, offsets, alpha, and text flags), plus an optional viewport PNG.",
    inputSchema: {
      type: "object",
      properties: {
        screenshot: {
          type: "boolean",
          description: "If true, include a base64 PNG dataUrl of the current viewport (default false).",
        },
      },
    },
    annotations: { readOnlyHint: true },
    async execute({ screenshot = false }) {
      const [stateRes, pdb] = await Promise.all([fetchLiveState(), ensurePdb().catch(() => null)]);
      if (!stateRes.ok) return { ok: false, error: stateRes.error };

      let shot: { width: number; height: number; dataUrl: string } | undefined;
      if (screenshot) {
        const canvas = deps.getCanvas();
        shot = { width: canvas.width, height: canvas.height, dataUrl: canvas.toDataURL("image/png") };
      }

      if (!stateRes.ctx) {
        return {
          ok: true,
          openImages: 0,
          image: null,
          ...(pdb ? { pdbProcs: pdb.schema.procs.length } : {}),
          ...(shot ? { screenshot: shot } : {}),
          message: "no open image",
        };
      }

      const c = stateRes.ctx;
      const layers = pdb
        ? c.layers.map((ly) => ({ ...ly, ...(pdb.layerModeNames.get(ly.mode) ? { modeName: pdb.layerModeNames.get(ly.mode) } : {}) }))
        : c.layers;
      return {
        ok: true,
        openImages: stateRes.openImages,
        imageId: c.imageId,
        name: c.name,
        width: c.width,
        height: c.height,
        foreground: c.foreground,
        layers,
        ...(pdb
          ? {
              pdbProcs: pdb.schema.procs.length,
              fontsCount: pdb.schema.fonts.length,
              brushesCount: pdb.schema.brushes.length,
              gradientsCount: pdb.schema.gradients?.length ?? 0,
              patternsCount: pdb.schema.patterns?.length ?? 0,
            }
          : {}),
        ...(shot ? { screenshot: shot } : {}),
        message: `${c.name} (${c.width}x${c.height}, ${layers.length} layer${layers.length === 1 ? "" : "s"})${shot ? " + png" : ""}`,
      };
    },
  });

  define({
    name: "search_pdb",
    title: "Search GIMP Procedural Database",
    description:
      "Search GIMP 2.10's installed Procedural Database (procedures, filters, plugins, and enum constants) or list installed fonts, brushes, gradients, and patterns instantly without touching GIMP. Use this before calling unfamiliar pdb.* procedures.",
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: 'Search keywords (e.g. "gauss", "gradient", "layer mode", "ripple", "rgb noise", "curves"). Empty string returns top matches.',
        },
        category: {
          type: "string",
          enum: ["all", "core", "plugin", "file"],
          description: "Optional filter by procedure prefix (default all).",
        },
        limit: {
          type: "number",
          minimum: 1,
          maximum: 200,
          description: "Maximum results to return (default 12 for procedures, max 40; default 100 for list).",
        },
        offset: {
          type: "number",
          minimum: 0,
          description: "Result offset for pagination (default 0).",
        },
        detail: {
          type: "boolean",
          description: "Include full per-argument descriptions (auto-enabled when <= 5 results).",
        },
        list: {
          type: "string",
          enum: ["fonts", "brushes", "gradients", "patterns"],
          description: "Instead of procedures, list installed font, brush, gradient, or pattern names (optionally filtered by query).",
        },
      },
    },
    annotations: { readOnlyHint: true },
    async execute({ query = "", category = "all", limit, offset = 0, detail, list }) {
      const pdb = await ensurePdb();
      const q = String(query || "").trim().toLowerCase();
      const off = Math.max(0, Math.round(Number(offset) || 0));
      if (list === "fonts" || list === "brushes" || list === "gradients" || list === "patterns") {
        const items =
          list === "fonts"
            ? pdb.schema.fonts
            : list === "brushes"
              ? pdb.schema.brushes
              : list === "gradients"
                ? (pdb.schema.gradients || [])
                : (pdb.schema.patterns || []);
        const filtered = q ? items.filter((s) => s.toLowerCase().includes(q)) : items;
        const cap = Math.max(1, Math.min(200, Math.round(Number(limit) || 100)));
        return {
          ok: true,
          list,
          total: filtered.length,
          offset: off,
          items: filtered.slice(off, off + cap),
          message: `${filtered.length} ${list}`,
        };
      }
      const res = searchPdb(pdb, query, { limit: limit ?? 12, offset: off, detail, category });
      return {
        ok: true,
        ...res,
        message: `${res.results.length}/${res.total} matches for "${query}"`,
      };
    },
  });

  define({
    name: "validate",
    title: "Validate a GIMP script",
    description:
      "Dry-run a GIMP script inside the sandboxed QuickJS-ng runtime against GIMP's PDB schema (~15-60ms warm) without mutating the canvas. Checks syntax, infinite loops, unknown procedures (with suggestions), argument counts and handle types, deduplicates redundant context setters, and returns a Scheme preview plus op breakdown.",
    inputSchema: {
      type: "object",
      properties: {
        code: { type: "string", description: "Script body to validate." },
        lang: { type: "string", enum: ["js", "scheme"], description: 'Language (default "js").' },
        undoGroup: { type: "boolean", description: "Wrap active-image edits in a single undo group (default true)." },
        preserveContext: { type: "boolean", description: "Wrap in gimp-context-push/pop to restore FG/BG/brush/opacity afterward (default true)." },
        fullPreview: { type: "boolean", description: "Return up to 400 lines of emitted Scheme instead of 18 (default false)." },
      },
      required: ["code"],
    },
    annotations: { readOnlyHint: true },
    async execute({ code, lang = "js", undoGroup = true, preserveContext = true, fullPreview = false }) {
      const res = await compile(String(code || ""), lang === "scheme" ? "scheme" : "js", { undoGroup, preserveContext, fullPreview });
      return {
        ok: res.ok,
        lang: res.lang,
        opsCount: res.opsCount,
        ...(res.opsDeduped > 0 ? { opsDeduped: res.opsDeduped } : {}),
        ...(res.opCounts && (res.opsCount > 15 || fullPreview) ? { opCounts: res.opCounts } : {}),
        contextLive: res.contextLive,
        errors: res.errors,
        warnings: res.warnings,
        logs: res.logs,
        ...(res.preview ? { preview: res.preview } : {}),
        ...(res.value !== undefined ? { value: res.value } : {}),
        ...(res.exports.length > 0 ? { exports: res.exports } : {}),
        ms: res.ms,
        message: res.ok
          ? `valid (${res.opsCount} ops${res.opsDeduped ? `, -${res.opsDeduped} deduped` : ""}${res.warnings.length ? `, ${res.warnings.length} warn` : ""})`
          : `${res.errors.length} error${res.errors.length === 1 ? "" : "s"}: ${res.errors[0]?.message || "invalid"}`,
      };
    },
  });

  define({
    name: "run",
    title: "Run a GIMP script",
    description: [
      "Execute a JavaScript script inside a sandboxed QuickJS-ng runtime, validate every call against GIMP's PDB, automatically deduplicate redundant context setters, and run the recorded batch atomically in GIMP (1 round-trip, 1 Ctrl+Z undo group, gimp-context-push/pop preserved by default). Batch as many edits/loops into one script as possible.",
      "Available globals: ctx ({ image, drawable, width, height, name, foreground, layers }), C (and top-level GIMP constants like LAYER_MODE_NORMAL/MULTIPLY/SCREEN/SOFTLIGHT, CHANNEL_OP_REPLACE/ADD/SUBTRACT, GRADIENT_LINEAR/RADIAL, RUN_NONINTERACTIVE), pdb.<proc_name>(...args) (full GIMP 2.10 PDB, use search_pdb; returns handle or [h0, h1] for destructuring; omitted run-mode is auto-filled with 1), console.log, and gimp helpers:",
      "- gimp.newImage(w, h, bgColor='#ffffff'|'transparent') -> { image, layer }",
      "- gimp.newLayer(name, { fill='transparent'|'white'|'black'|'color'|'none', color, opacity=100, mode=LAYER_MODE_NORMAL, position=0, width, height, active=false }) -> layer (use fill:'none' when overwriting whole layer; JS still updates gimp.activeLayer() unless active:false)",
      "- gimp.setLayer(layer, { name, visible, opacity, mode, offsetX, offsetY, active }) | gimp.layer(indexOrName) | gimp.activeLayer()",
      "- gimp.fg(color) | gimp.bg(color) (hex '#rrggbb'/'#rgb' or [r,g,b])",
      "- gimp.selectRect(x, y, w, h, op=CHANNEL_OP_REPLACE) | gimp.selectEllipse(x, y, w, h, op=CHANNEL_OP_REPLACE) | gimp.selectPolygon(pts, op=CHANNEL_OP_REPLACE) | gimp.selectFeather(radius) | gimp.selectInvert() | gimp.selectNone()",
      "- gimp.rect(layer, x, y, w, h, { fill, stroke, strokeWidth, radius, feather, op, keepSelection }) | gimp.ellipse(...) | gimp.circle(layer, cx, cy, r, opts) | gimp.polygon(layer, pts, opts) (pts: [[x,y],...] or flat [x1,y1,...])",
      "- gimp.fill(layer, color?) | gimp.stroke(layer, width=2, color?) | gimp.paint(layer, pts, { color, size=16, brush, opacity })",
      "- gimp.gradient(layer, x1, y1, x2, y2, fromColor, toColor|null|'transparent', { type=GRADIENT_LINEAR, offset=0, opacity }) (respects active selection; null/'transparent' uses FG-to-transparent)",
      "- gimp.text(str, x, y, { size=42, color='#ffffff', font='DejaVu Sans Bold', align='left'|'center'|'right'|'fill', letterSpacing, lineSpacing, boxWidth, boxHeight, opacity, name }) -> textLayer",
      "- gimp.blur(layer, rx, ry=rx) | gimp.export('out.png', { download=false }) | gimp.pdb(name, ...args) | gimp.undo(steps=1) (must be called alone in its own run() call)",
      "Note: PDB return handles are deferred - use ctx.width/height/layers for branching in JS, or split into two calls (or lang:'scheme' for raw TinyScheme). Call validate first to check errors and op counts.",
    ].join("\n"),
    inputSchema: {
      type: "object",
      properties: {
        code: { type: "string", description: "JavaScript body (or TinyScheme when lang='scheme')." },
        lang: { type: "string", enum: ["js", "scheme"], description: 'Language (default "js").' },
        undoGroup: { type: "boolean", description: "Wrap active-image edits in a single undo group (default true)." },
        preserveContext: { type: "boolean", description: "Wrap in gimp-context-push/pop to restore FG/BG/brush/opacity afterward (default true)." },
        screenshot: { type: "boolean", description: "If true, include a viewport PNG dataUrl after execution (default false)." },
        timeoutSec: { type: "number", minimum: 5, maximum: 240, description: "GIMP execution timeout in seconds (default 120)." },
      },
      required: ["code"],
    },
    async execute({ code, lang = "js", undoGroup = true, preserveContext = true, screenshot = false, timeoutSec = 120 }) {
      const mode: "js" | "scheme" = lang === "scheme" ? "scheme" : "js";
      const src = String(code || "");

      let compiled = await compile(src, mode, { undoGroup, preserveContext });

      // If the script read ctx.width/height/layers and we haven't inspected yet, fetch live state once and recompile
      if (mode === "js" && !lastCtx && compiled.readsContext && deps.getVm()) {
        const st = await fetchLiveState();
        if (st.ok && st.ctx) {
          compiled = await compile(src, mode, { undoGroup, preserveContext });
        }
      }

      if (!compiled.ok || !compiled.scheme) {
        return {
          ok: false,
          stage: "validate",
          lang: mode,
          opsCount: compiled.opsCount,
          errors: compiled.errors,
          warnings: compiled.warnings,
          logs: compiled.logs,
          compileMs: compiled.ms,
          error: compiled.errors[0]?.message || "Validation failed.",
          message: `invalid (${compiled.errors.length} err): ${compiled.errors[0]?.message || ""}`,
        };
      }

      if (mode === "js" && compiled.undoSteps > 0) {
        const tUndo = performance.now();
        const u = await runNativeUndo(compiled.undoSteps);
        if (!u.ok) return { ok: false, stage: "execute", error: u.error };
        const st = await fetchLiveState();
        await waitForRepaint();
        const execMs = Math.round(performance.now() - tUndo);
        let shot: { width: number; height: number; dataUrl: string } | undefined;
        if (screenshot) {
          const canvas = deps.getCanvas();
          shot = { width: canvas.width, height: canvas.height, dataUrl: canvas.toDataURL("image/png") };
        }
        return {
          ok: true,
          lang: mode,
          opsCount: compiled.undoSteps,
          undid: compiled.undoSteps,
          warnings: compiled.warnings,
          logs: compiled.logs,
          ...(st.ctx ? { state: { name: st.ctx.name, width: st.ctx.width, height: st.ctx.height, layers: st.ctx.layers } } : {}),
          ...(shot ? { screenshot: shot } : {}),
          compileMs: compiled.ms,
          execMs,
          message: `undid ${compiled.undoSteps} step${compiled.undoSteps === 1 ? "" : "s"}`,
        };
      }

      if (mode === "js" && compiled.opsCount === 0) {
        return {
          ok: true,
          lang: mode,
          opsCount: 0,
          warnings: compiled.warnings,
          logs: compiled.logs,
          ...(compiled.value !== undefined ? { value: compiled.value } : {}),
          compileMs: compiled.ms,
          execMs: 0,
          message: "no-op (0 ops)",
        };
      }

      const tExec = performance.now();
      const bodyWithFooter = mode === "js" ? `${compiled.scheme}\n(wmcp-emit-state)` : compiled.scheme;
      const r = await runScriptFu(bodyWithFooter, { timeoutSec });
      const execMs = Math.round(performance.now() - tExec);

      if (!r.ok) {
        // Invalidate cached ctx since partial mutation may have happened before error
        lastCtx = null;
        return {
          ok: false,
          stage: "execute",
          lang: mode,
          opsCount: compiled.opsCount,
          warnings: compiled.warnings,
          logs: compiled.logs,
          compileMs: compiled.ms,
          execMs,
          error: r.error || "Script-Fu execution failed.",
        };
      }

      let state: GimpContextInfo | null = lastCtx;
      if (mode === "js") {
        const parsed = parseStateOutput(r.out, cachedPdb?.layerModeNames);
        lastCtx = parsed.ctx;
        state = parsed.ctx;
      } else {
        lastCtx = null;
      }

      for (const exp of compiled.exports) {
        if (exp.download) {
          try {
            await deps.downloadFile(exp.filename);
          } catch (err) {
            compiled.warnings.push({ message: `Export saved to ${exp.path}, but browser download failed: ${err instanceof Error ? err.message : String(err)}` });
          }
        }
      }

      await waitForRepaint();

      let shot: { width: number; height: number; dataUrl: string } | undefined;
      if (screenshot) {
        const canvas = deps.getCanvas();
        shot = { width: canvas.width, height: canvas.height, dataUrl: canvas.toDataURL("image/png") };
      }

      return {
        ok: true,
        lang: mode,
        opsCount: compiled.opsCount,
        ...(compiled.opsDeduped > 0 ? { opsDeduped: compiled.opsDeduped } : {}),
        warnings: compiled.warnings,
        logs: compiled.logs,
        ...(compiled.value !== undefined ? { value: compiled.value } : {}),
        ...(compiled.exports.length > 0 ? { exports: compiled.exports } : {}),
        ...(mode === "scheme" && r.out ? { output: r.out } : {}),
        ...(state ? { state: { name: state.name, width: state.width, height: state.height, layers: state.layers } } : {}),
        ...(shot ? { screenshot: shot } : {}),
        compileMs: compiled.ms,
        execMs,
        message: `${compiled.opsCount} ops${state ? ` · ${state.layers.length} layers` : ""}`,
      };
    },
  });

  // Register with Chrome's WebMCP API (document.modelContext; fallback to navigator.modelContext)
  const mc: ModelContextLike | undefined =
    (document as unknown as { modelContext?: ModelContextLike }).modelContext ??
    (navigator as unknown as { modelContext?: ModelContextLike }).modelContext;

  let live = false;
  if (mc && typeof mc.registerTool === "function") {
    live = true;
    for (const spec of tools) {
      try {
        void mc.registerTool({
          name: spec.name,
          title: spec.title,
          description: spec.description,
          inputSchema: spec.inputSchema,
          annotations: spec.annotations || {},
          execute: spec.execute,
        });
      } catch (err) {
        console.warn(`[webmcp] registerTool("${spec.name}") failed:`, err);
      }
    }
    console.log(`[webmcp] registered ${tools.length} Code Mode GIMP tools on modelContext`);
  }

  const bridge: GimpWebMcpBridge = {
    get live() {
      return live;
    },
    tools,
    async call(name, input = {}) {
      const spec = toolMap.get(name);
      if (!spec) return { ok: false, error: `Unknown tool: ${name}` };
      return spec.execute(input);
    },
    runScriptFu,
    warmup() {
      // Quietly prime PDB index + Script-Fu once after snapshot restore (shared with fetchLiveState)
      void ensurePdb().catch(() => {});
      void fetchLiveState();
    },
    invalidateCache() {
      lastCtx = null;
      inFlightState = null;
    },
    getPdb: () => ensurePdb(),
  };

  (window as unknown as { __gimpWebMcp?: GimpWebMcpBridge }).__gimpWebMcp = bridge;
  return bridge;
}
