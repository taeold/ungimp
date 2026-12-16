import {
  newQuickJSWASMModuleFromVariant,
  newVariant,
  shouldInterruptAfterDeadline,
  type QuickJSWASMModule,
} from "quickjs-emscripten-core";
import releaseSyncVariant from "@jitl/quickjs-ng-wasmfile-release-sync";
import wasmUrl from "@jitl/quickjs-ng-wasmfile-release-sync/wasm?url";
import {
  formatSignature,
  resolveProc,
  suggestProcs,
  toHyphenName,
  toJsName,
  type PdbIndex,
  type PdbProc,
} from "./pdb";

export interface GimpLayerInfo {
  index: number;
  id: number;
  name: string;
  visible: boolean;
  opacity: number;
  width: number;
  height: number;
  mode: number;
  modeName?: string;
  offsetX: number;
  offsetY: number;
  hasAlpha: boolean;
  isText: boolean;
  active: boolean;
}

export interface GimpContextInfo {
  live: boolean;
  imageId?: number;
  name: string;
  width: number;
  height: number;
  foreground: [number, number, number];
  layers: GimpLayerInfo[];
}

export interface ValidationIssue {
  line?: number;
  op?: string;
  message: string;
  suggestions?: string[];
  signature?: string;
}

export interface ExportRequest {
  filename: string;
  path: string;
  download: boolean;
}

export interface CompileResult {
  ok: boolean;
  lang: "js" | "scheme";
  opsCount: number;
  opsDeduped: number;
  undoSteps: number;
  scheme?: string;
  preview?: string;
  opCounts?: Record<string, number>;
  errors: ValidationIssue[];
  warnings: ValidationIssue[];
  logs: string[];
  value?: unknown;
  exports: ExportRequest[];
  contextLive: boolean;
  readsContext: boolean;
  ms: number;
}

interface RefToken {
  $ref: string;
  $kind?: string;
  $idx?: number;
  $lit?: number;
}

interface RecordedPdbOp {
  t: "pdb";
  p: string;
  a: unknown[];
  v: string;
  l?: number;
}

interface RecordedUndoOp {
  t: "undo";
  img: unknown;
  n: number;
  l?: number;
}

type RecordedOp = RecordedPdbOp | RecordedUndoOp;

interface SandboxTape {
  ok: boolean;
  ops: RecordedOp[];
  logs: string[];
  exports: ExportRequest[];
  value?: unknown;
  readsContext: boolean;
  error?: { name: string; message: string; line?: number; stack?: string };
}

const MAX_OPS = 5000;
const DEFAULT_TIMEOUT_MS = 500;
const MEMORY_LIMIT_BYTES = 16 * 1024 * 1024;
const STACK_LIMIT_BYTES = 512 * 1024;

let qjsPromise: Promise<QuickJSWASMModule> | null = null;

export function loadQuickJs(): Promise<QuickJSWASMModule> {
  if (!qjsPromise) {
    const variant = newVariant(releaseSyncVariant, { wasmLocation: wasmUrl });
    qjsPromise = newQuickJSWASMModuleFromVariant(variant).catch((err) => {
      qjsPromise = null;
      throw err;
    });
  }
  return qjsPromise;
}

function sanitizeFilename(raw: string): string {
  const base = String(raw || "export.png").split(/[/\\]/).pop() || "export.png";
  const cleaned = base.replace(/[^A-Za-z0-9._-]/g, "_").replace(/^\.+/, "");
  return cleaned.slice(0, 120) || "export.png";
}

const ALLOWED_EXPORT_EXT = new Set(["png", "jpg", "jpeg", "webp", "xcf", "bmp", "tif", "tiff", "gif"]);

function scmStr(s: string): string {
  return `"${String(s).replace(/\0/g, "").replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\r?\n/g, "\\n").replace(/\t/g, "\\t")}"`;
}

function parseColor(val: unknown): [number, number, number] | null {
  if (typeof val === "string") {
    const hex = val.trim().replace(/^#/, "");
    if (/^[0-9a-fA-F]{6}$/.test(hex)) {
      return [parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16), parseInt(hex.slice(4, 6), 16)];
    }
    if (/^[0-9a-fA-F]{3}$/.test(hex)) {
      return [
        parseInt(hex[0] + hex[0], 16),
        parseInt(hex[1] + hex[1], 16),
        parseInt(hex[2] + hex[2], 16),
      ];
    }
    return null;
  }
  if (Array.isArray(val) && val.length === 3) {
    const r = Number(val[0]);
    const g = Number(val[1]);
    const b = Number(val[2]);
    if (
      typeof val[0] === "number" &&
      typeof val[1] === "number" &&
      typeof val[2] === "number" &&
      Number.isFinite(r) &&
      Number.isFinite(g) &&
      Number.isFinite(b)
    ) {
      return [
        Math.max(0, Math.min(255, Math.round(r))),
        Math.max(0, Math.min(255, Math.round(g))),
        Math.max(0, Math.min(255, Math.round(b))),
      ];
    }
  }
  return null;
}

function isRef(val: unknown): val is RefToken {
  return Boolean(val && typeof val === "object" && !Array.isArray(val) && typeof (val as RefToken).$ref === "string");
}

function isHandleType(t: string): boolean {
  return (
    t === "image" ||
    t === "layer" ||
    t === "channel" ||
    t === "drawable" ||
    t === "item" ||
    t === "selection" ||
    t === "vectors" ||
    t === "display"
  );
}

function isKindAssignable(actual: string | undefined, expected: string): boolean {
  if (!actual || actual === "unknown") return true;
  if (actual === expected) return true;
  if (expected === "float" && (actual === "int32" || actual === "int16" || actual === "int8")) return true;
  if (expected === "drawable") {
    return actual === "layer" || actual === "channel" || actual === "selection";
  }
  if (expected === "item") {
    return actual === "layer" || actual === "channel" || actual === "drawable" || actual === "selection" || actual === "vectors";
  }
  if (expected === "layer" && actual === "drawable") return true;
  if (expected === "channel" && actual === "drawable") return true;
  return false;
}

function fmtNum(n: number): string {
  if (Object.is(n, -0)) return "0";
  if (Number.isInteger(n)) return String(n);
  return String(Number(n.toFixed(6)));
}

function extractUserLine(errObj: unknown): number | undefined {
  if (!errObj || typeof errObj !== "object") return undefined;
  const e = errObj as { stack?: unknown; lineNumber?: unknown; message?: unknown };
  if (typeof e.stack === "string") {
    const m = e.stack.match(/script\.js:(\d+)/);
    if (m) return Math.max(1, Number(m[1]) - 1);
  }
  if (typeof e.lineNumber === "number" && Number.isFinite(e.lineNumber)) {
    return Math.max(1, e.lineNumber - 1);
  }
  if (typeof e.message === "string") {
    const m = e.message.match(/line\s+(\d+)/i);
    if (m) return Math.max(1, Number(m[1]) - 1);
  }
  return undefined;
}

// Pure-JS prelude executed inside QuickJS-ng. Zero host FFI calls during recording.
const SANDBOX_PRELUDE = `
(function () {
  "use strict";
  const init = JSON.parse(globalThis.__GIMP_INIT__);
  delete globalThis.__GIMP_INIT__;

  const MAX_OPS = ${MAX_OPS};
  const C = Object.freeze(init.constants || {});
  const retCounts = init.retCounts || {};
  const rawCtx = init.ctx;

  // Expose GIMP enum constants as top-level globals (e.g. RUN_NONINTERACTIVE, LAYER_MODE_NORMAL)
  for (const [k, v] of Object.entries(C)) {
    if (!(k in globalThis)) {
      Object.defineProperty(globalThis, k, { value: v, enumerable: false, writable: false, configurable: false });
    }
  }

  const ops = [];
  const logs = [];
  const exportsList = [];
  const seenProcs = new Set();
  let varSeq = 0;
  let readsContext = false;

  function captureLine(procKey) {
    if (ops.length > 300 && seenProcs.has(procKey)) return undefined;
    seenProcs.add(procKey);
    const st = new Error().stack || "";
    const m = st.match(/script\\.js:(\\d+)/);
    return m ? Math.max(1, Number(m[1]) - 1) : undefined;
  }

  function makeRef(id, kind, source, idx, lit) {
    const obj = { $ref: id, $kind: kind };
    if (idx !== undefined) obj.$idx = idx;
    if (lit !== undefined) obj.$lit = lit;
    Object.defineProperty(obj, Symbol.toPrimitive, {
      value() {
        throw new TypeError(
          "Cannot use deferred GIMP handle (" + source + ") in JS arithmetic/comparison/string interpolation. " +
          "Scripts are recorded and run in one atomic batch. Read ctx.width/ctx.height/ctx.layers for current info, " +
          "or inspect between two calls to branch on newly computed GIMP values."
        );
      },
    });
    return Object.freeze(obj);
  }

  function isRef(x) {
    return Boolean(x && typeof x === "object" && typeof x.$ref === "string");
  }

  function unwrapDrawable(x) {
    if (x === undefined || x === null) return curDrawable;
    if (isRef(x)) return x;
    if (typeof x === "object" && isRef(x.ref)) return x.ref;
    return x;
  }

  function unwrapImage(x) {
    if (x === undefined || x === null) return curImage;
    if (isRef(x)) return x;
    if (typeof x === "object" && isRef(x.image)) return x.image;
    return x;
  }

  function toHyphen(s) {
    return String(s || "")
      .trim()
      .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
      .replace(/_/g, "-")
      .toLowerCase();
  }

  function checkCap() {
    if (ops.length >= MAX_OPS) {
      throw new RangeError("Exceeded maximum of " + MAX_OPS + " recorded GIMP operations in one script.");
    }
  }

  const RESIZE_PROCS = new Set([
    "gimp-image-scale",
    "gimp-image-crop",
    "gimp-image-resize",
    "gimp-image-resize-to-layers",
    "gimp-image-rotate",
  ]);
  const dimsByRef = new Map();
  let activeDimsKnown = true;

  function recordPdb(name, args, explicitLine) {
    checkCap();
    const v = "__v" + (varSeq++);
    const line = explicitLine !== undefined ? explicitLine : captureLine(name);
    ops.push({ t: "pdb", p: String(name), a: Array.from(args), v, l: line });
    const hyp = toHyphen(name);
    if (RESIZE_PROCS.has(hyp)) {
      const target = args[0];
      if (isRef(target)) {
        if (target.$ref === "__img") activeDimsKnown = false;
        dimsByRef.delete(target.$ref);
      } else {
        activeDimsKnown = false;
        dimsByRef.clear();
      }
    }
    const rCount = Object.prototype.hasOwnProperty.call(retCounts, hyp) ? retCounts[hyp] : 1;
    if (rCount === 0) return undefined;
    if (rCount === 1) return makeRef(v, "unknown", name);
    const out = [];
    for (let i = 0; i < rCount; i++) {
      out.push(makeRef(v, "unknown", name + "[" + i + "]", i));
    }
    return out;
  }

  function getImgDims(img, line) {
    if (isRef(img)) {
      if (img.$ref === "__img" && activeDimsKnown) {
        readsContext = true;
        return [rawCtx.width, rawCtx.height];
      }
      const cached = dimsByRef.get(img.$ref);
      if (cached) return cached;
      const pair = [recordPdb("gimp-image-width", [img], line), recordPdb("gimp-image-height", [img], line)];
      dimsByRef.set(img.$ref, pair);
      return pair;
    }
    return [recordPdb("gimp-image-width", [img], line), recordPdb("gimp-image-height", [img], line)];
  }

  function flattenPoints(points, label, minPts) {
    if (!Array.isArray(points)) throw new TypeError(label + " points must be an array of [x, y] pairs or flat numbers");
    const flat = [];
    for (const pt of points) {
      if (Array.isArray(pt)) {
        if (pt.length < 2) throw new TypeError("Each point must have [x, y]");
        flat.push(pt[0], pt[1]);
      } else {
        flat.push(pt);
      }
    }
    if (flat.length < minPts * 2 || flat.length % 2 !== 0) {
      throw new RangeError(label + " requires at least " + minPts + " [x, y] coordinates");
    }
    return flat;
  }

  const activeImageRef = makeRef("__img", "image", "ctx.image");
  const activeDrawableRef = makeRef("__drw", "drawable", "ctx.drawable");
  let curImage = activeImageRef;
  let curDrawable = activeDrawableRef;

  const layersArr = (rawCtx.layers || []).map((ly, i) => {
    const ref = rawCtx.live && typeof ly.id === "number"
      ? makeRef("__ly_" + i, "layer", "ctx.layers[" + i + "]", undefined, ly.id)
      : makeRef("__ly_" + i, "layer", "ctx.layers[" + i + "]");
    return Object.freeze({ ...ly, ref });
  });

  const ctx = {};
  Object.defineProperties(ctx, {
    image: { enumerable: true, get: () => activeImageRef },
    drawable: { enumerable: true, get: () => activeDrawableRef },
    live: { enumerable: true, get: () => Boolean(rawCtx.live) },
    name: { enumerable: true, get: () => { readsContext = true; return rawCtx.name; } },
    width: { enumerable: true, get: () => { readsContext = true; return rawCtx.width; } },
    height: { enumerable: true, get: () => { readsContext = true; return rawCtx.height; } },
    foreground: { enumerable: true, get: () => { readsContext = true; return rawCtx.foreground.slice(); } },
    layers: { enumerable: true, get: () => { readsContext = true; return layersArr.slice(); } },
  });
  Object.freeze(ctx);

  const pdb = new Proxy(Object.create(null), {
    get(_target, prop) {
      if (typeof prop !== "string") return undefined;
      if (prop === "then" || prop === "toJSON") return undefined;
      return function (...args) {
        return recordPdb(prop, args);
      };
    },
  });

  function numOpt(v, fallback, label) {
    if (v === undefined) return fallback;
    if (typeof v !== "number" || !Number.isFinite(v)) {
      throw new TypeError(label + " must be a finite number");
    }
    return v;
  }

  function sanitizeName(raw) {
    const base = String(raw || "export.png").split(/[/\\\\]/).pop() || "export.png";
    const cleaned = base.replace(/[^A-Za-z0-9._-]/g, "_").replace(/^\\.+/, "");
    return cleaned.slice(0, 120) || "export.png";
  }

  const gimp = Object.freeze({
    pdb(name, ...args) {
      return recordPdb(name, args);
    },

    layer(indexOrName) {
      readsContext = true;
      if (typeof indexOrName === "number") {
        const hit = layersArr[indexOrName];
        if (!hit) throw new RangeError("Layer index " + indexOrName + " out of range (have " + layersArr.length + ")");
        return hit.ref;
      }
      if (typeof indexOrName === "string") {
        const low = indexOrName.toLowerCase();
        const hit = layersArr.find((l) => l.name.toLowerCase() === low);
        if (!hit) throw new RangeError('Layer not found: "' + indexOrName + '"');
        return hit.ref;
      }
      throw new TypeError("gimp.layer(indexOrName) expects a number index or string name");
    },

    activeLayer() {
      return curDrawable;
    },

    newImage(width, height, bgColor = "#ffffff") {
      const line = captureLine("gimp.newImage");
      const w = Math.max(1, Math.round(numOpt(width, 960, "width")));
      const h = Math.max(1, Math.round(numOpt(height, 600, "height")));
      const img = recordPdb("gimp-image-new", [w, h, C.RGB ?? 0], line);
      const layer = recordPdb("gimp-layer-new", [img, w, h, C.RGBA_IMAGE ?? 1, "Background", 100, C.LAYER_MODE_NORMAL ?? 28], line);
      recordPdb("gimp-image-insert-layer", [img, layer, 0, 0], line);
      if (bgColor === "transparent") {
        recordPdb("gimp-drawable-fill", [layer, C.FILL_TRANSPARENT ?? 3], line);
      } else {
        recordPdb("gimp-context-set-background", [bgColor], line);
        recordPdb("gimp-drawable-fill", [layer, C.FILL_BACKGROUND ?? 1], line);
      }
      recordPdb("gimp-display-new", [img], line);
      if (isRef(img)) dimsByRef.set(img.$ref, [w, h]);
      curImage = img;
      curDrawable = layer;
      return { image: img, layer };
    },

    newLayer(name = "Layer", opts = {}) {
      const line = captureLine("gimp.newLayer");
      const img = unwrapImage(opts.image);
      const dims = (opts.width === undefined || opts.height === undefined) ? getImgDims(img, line) : null;
      const w = opts.width !== undefined ? Math.max(1, Math.round(numOpt(opts.width, 1, "width"))) : dims[0];
      const h = opts.height !== undefined ? Math.max(1, Math.round(numOpt(opts.height, 1, "height"))) : dims[1];
      const opacity = Math.max(0, Math.min(100, numOpt(opts.opacity, 100, "opacity")));
      const mode = opts.mode !== undefined ? opts.mode : (C.LAYER_MODE_NORMAL ?? 28);
      const pos = Math.round(numOpt(opts.position, 0, "position"));
      const layer = recordPdb("gimp-layer-new", [img, w, h, C.RGBA_IMAGE ?? 1, String(name), opacity, mode], line);
      recordPdb("gimp-image-insert-layer", [img, layer, 0, pos], line);
      const fill = opts.fill === null ? "none" : (opts.fill || (opts.color ? "color" : "transparent"));
      if (fill === "none") {
        // Leave initial buffer untouched (saves 1 op when immediately filling the whole layer)
      } else if (fill === "white") {
        recordPdb("gimp-drawable-fill", [layer, C.FILL_WHITE ?? 2], line);
      } else if (fill === "black") {
        recordPdb("gimp-context-set-background", [[0, 0, 0]], line);
        recordPdb("gimp-drawable-fill", [layer, C.FILL_BACKGROUND ?? 1], line);
      } else if (fill === "color") {
        recordPdb("gimp-context-set-background", [opts.color ?? "#ffffff"], line);
        recordPdb("gimp-drawable-fill", [layer, C.FILL_BACKGROUND ?? 1], line);
      } else if (fill === "transparent") {
        recordPdb("gimp-drawable-fill", [layer, C.FILL_TRANSPARENT ?? 3], line);
      } else {
        throw new TypeError('gimp.newLayer fill must be "transparent", "white", "black", "color", or "none"');
      }
      if (opts.active === true) {
        recordPdb("gimp-image-set-active-layer", [img, layer], line);
      }
      if (opts.active !== false) {
        curDrawable = layer;
      }
      return layer;
    },

    setLayer(layer, opts = {}) {
      const line = captureLine("gimp.setLayer");
      const ly = unwrapDrawable(layer);
      const img = unwrapImage(opts.image);
      if (typeof opts.name === "string") recordPdb("gimp-item-set-name", [ly, opts.name], line);
      if (typeof opts.visible === "boolean") recordPdb("gimp-item-set-visible", [ly, opts.visible ? 1 : 0], line);
      if (opts.opacity !== undefined) recordPdb("gimp-layer-set-opacity", [ly, Math.max(0, Math.min(100, numOpt(opts.opacity, 100, "opacity")))], line);
      if (opts.mode !== undefined) recordPdb("gimp-layer-set-mode", [ly, opts.mode], line);
      if (opts.offsetX !== undefined || opts.offsetY !== undefined) {
        recordPdb("gimp-layer-set-offsets", [ly, Math.round(numOpt(opts.offsetX, 0, "offsetX")), Math.round(numOpt(opts.offsetY, 0, "offsetY"))], line);
      }
      if (opts.active === true) {
        recordPdb("gimp-image-set-active-layer", [img, ly], line);
        curDrawable = ly;
      }
      return ly;
    },

    fg(color) {
      recordPdb("gimp-context-set-foreground", [color], captureLine("gimp.fg"));
    },

    bg(color) {
      recordPdb("gimp-context-set-background", [color], captureLine("gimp.bg"));
    },

    selectRect(x, y, w, h, op = C.CHANNEL_OP_REPLACE ?? 2, image) {
      recordPdb("gimp-image-select-rectangle", [unwrapImage(image), op, x, y, w, h], captureLine("gimp.selectRect"));
    },

    selectEllipse(x, y, w, h, op = C.CHANNEL_OP_REPLACE ?? 2, image) {
      recordPdb("gimp-image-select-ellipse", [unwrapImage(image), op, x, y, w, h], captureLine("gimp.selectEllipse"));
    },

    selectPolygon(points, op = C.CHANNEL_OP_REPLACE ?? 2, image) {
      const line = captureLine("gimp.selectPolygon");
      const flat = flattenPoints(points, "gimp.selectPolygon", 3);
      recordPdb("gimp-image-select-polygon", [unwrapImage(image), op, flat.length, flat], line);
    },

    selectNone(image) {
      recordPdb("gimp-selection-none", [unwrapImage(image)], captureLine("gimp.selectNone"));
    },

    selectInvert(image) {
      recordPdb("gimp-selection-invert", [unwrapImage(image)], captureLine("gimp.selectInvert"));
    },

    selectFeather(radius, image) {
      recordPdb("gimp-selection-feather", [unwrapImage(image), radius], captureLine("gimp.selectFeather"));
    },

    fill(layer, color) {
      const line = captureLine("gimp.fill");
      const drw = unwrapDrawable(layer);
      if (color !== undefined) recordPdb("gimp-context-set-foreground", [color], line);
      recordPdb("gimp-drawable-edit-fill", [drw, C.FILL_FOREGROUND ?? 0], line);
    },

    stroke(layer, width = 2, color) {
      const line = captureLine("gimp.stroke");
      const drw = unwrapDrawable(layer);
      if (color !== undefined) recordPdb("gimp-context-set-foreground", [color], line);
      recordPdb("gimp-context-set-stroke-method", [C.STROKE_LINE ?? 0], line);
      recordPdb("gimp-context-set-line-width", [width], line);
      recordPdb("gimp-drawable-edit-stroke-selection", [drw], line);
    },

    rect(layer, x, y, w, h, opts = {}) {
      const line = captureLine("gimp.rect");
      const img = unwrapImage(opts.image);
      const drw = unwrapDrawable(layer);
      const op = opts.op !== undefined ? opts.op : (C.CHANNEL_OP_REPLACE ?? 2);
      if (opts.radius && opts.radius > 0) {
        recordPdb("gimp-image-select-round-rectangle", [img, op, x, y, w, h, opts.radius, opts.radius], line);
      } else {
        recordPdb("gimp-image-select-rectangle", [img, op, x, y, w, h], line);
      }
      if (opts.feather && opts.feather > 0) recordPdb("gimp-selection-feather", [img, opts.feather], line);
      if (opts.fill !== undefined) {
        recordPdb("gimp-context-set-foreground", [opts.fill], line);
        recordPdb("gimp-drawable-edit-fill", [drw, C.FILL_FOREGROUND ?? 0], line);
      }
      if (opts.stroke !== undefined) {
        recordPdb("gimp-context-set-foreground", [opts.stroke], line);
        recordPdb("gimp-context-set-stroke-method", [C.STROKE_LINE ?? 0], line);
        recordPdb("gimp-context-set-line-width", [numOpt(opts.strokeWidth, 2, "strokeWidth")], line);
        recordPdb("gimp-drawable-edit-stroke-selection", [drw], line);
      }
      if (opts.keepSelection !== true) recordPdb("gimp-selection-none", [img], line);
    },

    ellipse(layer, x, y, w, h, opts = {}) {
      const line = captureLine("gimp.ellipse");
      const img = unwrapImage(opts.image);
      const drw = unwrapDrawable(layer);
      const op = opts.op !== undefined ? opts.op : (C.CHANNEL_OP_REPLACE ?? 2);
      recordPdb("gimp-image-select-ellipse", [img, op, x, y, w, h], line);
      if (opts.feather && opts.feather > 0) recordPdb("gimp-selection-feather", [img, opts.feather], line);
      if (opts.fill !== undefined) {
        recordPdb("gimp-context-set-foreground", [opts.fill], line);
        recordPdb("gimp-drawable-edit-fill", [drw, C.FILL_FOREGROUND ?? 0], line);
      }
      if (opts.stroke !== undefined) {
        recordPdb("gimp-context-set-foreground", [opts.stroke], line);
        recordPdb("gimp-context-set-stroke-method", [C.STROKE_LINE ?? 0], line);
        recordPdb("gimp-context-set-line-width", [numOpt(opts.strokeWidth, 2, "strokeWidth")], line);
        recordPdb("gimp-drawable-edit-stroke-selection", [drw], line);
      }
      if (opts.keepSelection !== true) recordPdb("gimp-selection-none", [img], line);
    },

    polygon(layer, points, opts = {}) {
      const line = captureLine("gimp.polygon");
      const img = unwrapImage(opts.image);
      const drw = unwrapDrawable(layer);
      const op = opts.op !== undefined ? opts.op : (C.CHANNEL_OP_REPLACE ?? 2);
      const flat = flattenPoints(points, "gimp.polygon", 3);
      recordPdb("gimp-image-select-polygon", [img, op, flat.length, flat], line);
      if (opts.feather && opts.feather > 0) recordPdb("gimp-selection-feather", [img, opts.feather], line);
      if (opts.fill !== undefined) {
        recordPdb("gimp-context-set-foreground", [opts.fill], line);
        recordPdb("gimp-drawable-edit-fill", [drw, C.FILL_FOREGROUND ?? 0], line);
      }
      if (opts.stroke !== undefined) {
        recordPdb("gimp-context-set-foreground", [opts.stroke], line);
        recordPdb("gimp-context-set-stroke-method", [C.STROKE_LINE ?? 0], line);
        recordPdb("gimp-context-set-line-width", [numOpt(opts.strokeWidth, 2, "strokeWidth")], line);
        recordPdb("gimp-drawable-edit-stroke-selection", [drw], line);
      }
      if (opts.keepSelection !== true) recordPdb("gimp-selection-none", [img], line);
    },

    circle(layer, cx, cy, r, opts = {}) {
      return gimp.ellipse(layer, cx - r, cy - r, r * 2, r * 2, opts);
    },

    paint(layer, points, opts = {}) {
      const line = captureLine("gimp.paint");
      const drw = unwrapDrawable(layer);
      const flat = flattenPoints(points, "gimp.paint", 2);
      if (opts.color !== undefined) recordPdb("gimp-context-set-foreground", [opts.color], line);
      if (opts.brush !== undefined) recordPdb("gimp-context-set-brush", [String(opts.brush)], line);
      else recordPdb("gimp-context-set-brush", ["2. Hardness 075"], line);
      recordPdb("gimp-context-set-brush-size", [numOpt(opts.size, 16, "size")], line);
      if (opts.opacity !== undefined) recordPdb("gimp-context-set-opacity", [opts.opacity], line);
      recordPdb("gimp-paintbrush-default", [drw, flat.length, flat], line);
      if (opts.opacity !== undefined && opts.opacity !== 100) recordPdb("gimp-context-set-opacity", [100], line);
    },

    gradient(layer, x1, y1, x2, y2, fromColor, toColor, opts = {}) {
      const line = captureLine("gimp.gradient");
      const drw = unwrapDrawable(layer);
      recordPdb("gimp-context-set-foreground", [fromColor], line);
      if (toColor === null || toColor === undefined || toColor === "transparent") {
        recordPdb("gimp-context-set-gradient-fg-transparent", [], line);
      } else {
        recordPdb("gimp-context-set-background", [toColor], line);
        recordPdb("gimp-context-set-gradient-fg-bg-rgb", [], line);
      }
      const gtype = opts.type !== undefined ? opts.type : (C.GRADIENT_LINEAR ?? 0);
      const offset = numOpt(opts.offset, 0, "offset");
      const dither = opts.dither === false ? 0 : 1;
      if (opts.opacity !== undefined) recordPdb("gimp-context-set-opacity", [opts.opacity], line);
      recordPdb("gimp-drawable-edit-gradient-fill", [drw, gtype, offset, 0, 1, 0.2, dither, x1, y1, x2, y2], line);
      if (opts.opacity !== undefined && opts.opacity !== 100) recordPdb("gimp-context-set-opacity", [100], line);
    },

    text(str, x, y, opts = {}) {
      const line = captureLine("gimp.text");
      const img = unwrapImage(opts.image);
      const size = numOpt(opts.size, 42, "size");
      const font = String(opts.font || "DejaVu Sans Bold");
      const color = opts.color !== undefined ? opts.color : "#ffffff";
      recordPdb("gimp-context-set-foreground", [color], line);
      const tl = recordPdb("gimp-text-fontname", [img, -1, x, y, String(str), 0, 1, size, C.PIXELS ?? 0, font], line);
      if (opts.name) recordPdb("gimp-item-set-name", [tl, String(opts.name)], line);
      else recordPdb("gimp-item-set-name", [tl, String(str).slice(0, 40)], line);
      if (opts.letterSpacing !== undefined) {
        recordPdb("gimp-text-layer-set-letter-spacing", [tl, numOpt(opts.letterSpacing, 0, "letterSpacing")], line);
      }
      if (opts.lineSpacing !== undefined) {
        recordPdb("gimp-text-layer-set-line-spacing", [tl, numOpt(opts.lineSpacing, 0, "lineSpacing")], line);
      }
      const alignMap = { left: C.TEXT_JUSTIFY_LEFT ?? 0, right: C.TEXT_JUSTIFY_RIGHT ?? 1, center: C.TEXT_JUSTIFY_CENTER ?? 2, fill: C.TEXT_JUSTIFY_FILL ?? 3 };
      const needBox = opts.boxWidth !== undefined || opts.boxHeight !== undefined || (opts.align && opts.align !== "left");
      if (needBox) {
        const bw = opts.boxWidth !== undefined ? numOpt(opts.boxWidth, 100, "boxWidth") : getImgDims(img, line)[0];
        const lineCount = String(str).split("\\n").length;
        const bh = opts.boxHeight !== undefined ? numOpt(opts.boxHeight, 60, "boxHeight") : Math.ceil(size * 1.6 * lineCount + size * 0.6);
        recordPdb("gimp-text-layer-resize", [tl, bw, bh], line);
      }
      if (opts.align !== undefined) {
        const j = typeof opts.align === "number" ? opts.align : alignMap[String(opts.align).toLowerCase()];
        if (j === undefined) throw new TypeError('gimp.text align must be "left", "center", "right", or "fill"');
        recordPdb("gimp-text-layer-set-justification", [tl, j], line);
      }
      if (opts.opacity !== undefined) recordPdb("gimp-layer-set-opacity", [tl, opts.opacity], line);
      if (opts.active !== false) curDrawable = tl;
      return tl;
    },

    blur(layer, rx, ry = rx, opts = {}) {
      const line = captureLine("gimp.blur");
      const img = unwrapImage(opts.image);
      const drw = unwrapDrawable(layer);
      recordPdb("plug-in-gauss", [1, img, drw, rx, ry, 1], line);
    },

    undo(steps = 1, image) {
      checkCap();
      const n = Math.max(1, Math.min(20, Math.round(numOpt(steps, 1, "steps"))));
      ops.push({ t: "undo", img: unwrapImage(image), n, l: captureLine("gimp.undo") });
    },

    export(filename, opts = {}) {
      const line = captureLine("gimp.export");
      const img = unwrapImage(opts.image);
      const safe = sanitizeName(filename);
      const ext = (safe.split(".").pop() || "").toLowerCase();
      if (!safe.includes(".") || !["png", "jpg", "jpeg", "webp", "xcf", "bmp", "tif", "tiff", "gif"].includes(ext)) {
        throw new TypeError("gimp.export only allows image extensions (.png, .jpg, .webp, .xcf, .bmp, .tif, .gif)");
      }
      const outPath = "/work/" + safe;
      const dup = recordPdb("gimp-image-duplicate", [img], line);
      const merged = recordPdb("gimp-image-merge-visible-layers", [dup, C.CLIP_TO_IMAGE ?? 1], line);
      recordPdb("gimp-file-save", [1, dup, merged, outPath, outPath], line);
      recordPdb("gimp-image-delete", [dup], line);
      exportsList.push({ filename: safe, path: outPath, download: Boolean(opts.download) });
      return outPath;
    },

    flush() {
      recordPdb("gimp-displays-flush", [], captureLine("gimp.flush"));
    },
  });

  function formatLogArg(v) {
    if (isRef(v)) return "<ref:" + v.$ref + ">";
    if (typeof v === "string") return v;
    if (v === null || v === undefined || typeof v === "number" || typeof v === "boolean") return String(v);
    try {
      return JSON.stringify(v, (_k, x) => (isRef(x) ? "<ref:" + x.$ref + ">" : x));
    } catch {
      return "[unserializable]";
    }
  }

  const consoleObj = Object.freeze({
    log(...args) {
      if (logs.length >= 50) return;
      logs.push(args.map(formatLogArg).join(" ").slice(0, 240));
    },
    warn(...args) {
      consoleObj.log("[warn]", ...args);
    },
    error(...args) {
      consoleObj.log("[error]", ...args);
    },
  });

  function safeCloneValue(v, depth = 0) {
    if (depth > 8) return "[max depth]";
    if (v === undefined || v === null || typeof v === "boolean" || typeof v === "number" || typeof v === "string") return v;
    if (isRef(v)) return { $ref: v.$ref };
    if (Array.isArray(v)) return v.slice(0, 100).map((x) => safeCloneValue(x, depth + 1));
    if (typeof v === "object") {
      const out = {};
      let count = 0;
      for (const [k, val] of Object.entries(v)) {
        if (count++ >= 50) break;
        out[k] = safeCloneValue(val, depth + 1);
      }
      return out;
    }
    return String(v);
  }

  globalThis.__GIMP_OUT__ = "";
  globalThis.__GIMP_RUN__ = function () {
    const fn = globalThis.__GIMP_USER_FN__;
    delete globalThis.__GIMP_USER_FN__;
    function finish(payload) {
      globalThis.__GIMP_OUT__ = JSON.stringify(payload);
    }
    try {
      const p = fn(gimp, pdb, ctx, C, consoleObj);
      Promise.resolve(p).then(
        (value) => finish({ ok: true, ops, logs, exports: exportsList, readsContext, value: safeCloneValue(value) }),
        (err) => {
          const stack = err && typeof err.stack === "string" ? err.stack : "";
          const m = stack.match(/script\\.js:(\\d+)/);
          finish({
            ok: false,
            ops,
            logs,
            exports: exportsList,
            readsContext,
            error: {
              name: (err && err.name) || "Error",
              message: (err && err.message) || String(err),
              line: m ? Math.max(1, Number(m[1]) - 1) : undefined,
              stack: stack.slice(0, 600),
            },
          });
        }
      );
    } catch (err) {
      const stack = err && typeof err.stack === "string" ? err.stack : "";
      const m = stack.match(/script\\.js:(\\d+)/);
      finish({
        ok: false,
        ops,
        logs,
        exports: exportsList,
        readsContext,
        error: {
          name: (err && err.name) || "Error",
          message: (err && err.message) || String(err),
          line: m ? Math.max(1, Number(m[1]) - 1) : undefined,
          stack: stack.slice(0, 600),
        },
      });
    }
  };
})();
`;

function emitAndValidateArg(
  val: unknown,
  expectedType: string,
  argName: string,
  proc: PdbProc,
  line: number | undefined,
  varTypes: Map<string, string[]>,
  usedRefs: Set<string>,
  errors: ValidationIssue[],
  warnings: ValidationIssue[],
  warnedKeys: Set<string>
): string {
  const pushErr = (message: string) => {
    if (errors.length < 25) {
      errors.push({ line, op: proc.n, message: `${proc.n} arg "${argName}" (${expectedType}): ${message}`, signature: formatSignature(proc) });
    }
  };
  const pushWarn = (key: string, message: string) => {
    if (warnedKeys.has(key) || warnings.length >= 20) return;
    warnedKeys.add(key);
    warnings.push({ line, op: proc.n, message: `${proc.n} arg "${argName}": ${message}` });
  };

  if (isRef(val)) {
    if (typeof val.$lit === "number" && Number.isFinite(val.$lit)) {
      if (!isKindAssignable(val.$kind, expectedType)) {
        pushErr(`expected ${expectedType}, got ${val.$kind} handle`);
      }
      return String(val.$lit);
    }
    usedRefs.add(val.$ref);
    if (val.$ref === "__drw") usedRefs.add("__img");
    if (val.$ref.startsWith("__ly_")) usedRefs.add("__img");

    let actualKind = val.$kind === "unknown" ? undefined : val.$kind;
    const retTypes = varTypes.get(val.$ref);
    if (retTypes) {
      const idx = val.$idx ?? 0;
      if (idx < retTypes.length) actualKind = retTypes[idx];
    }
    if (actualKind && !isKindAssignable(actualKind, expectedType)) {
      pushErr(`expected ${expectedType}, got ${actualKind} handle`);
    }
    if (val.$idx !== undefined) {
      return val.$idx === 0 ? `(car ${val.$ref})` : val.$idx === 1 ? `(cadr ${val.$ref})` : `(list-ref ${val.$ref} ${val.$idx})`;
    }
    if (retTypes && retTypes.length === 1) {
      return `(car ${val.$ref})`;
    }
    return val.$ref;
  }

  if (val === undefined || val === null) {
    pushErr(`got ${String(val)}`);
    return "0";
  }

  switch (expectedType) {
    case "int32":
    case "int16":
    case "int8": {
      if (typeof val === "boolean") return val ? "1" : "0";
      if (typeof val !== "number" || !Number.isFinite(val)) {
        pushErr(`expected integer, got ${typeof val}`);
        return "0";
      }
      if (!Number.isInteger(val)) {
        pushWarn(`${proc.n}:${argName}:round`, `fractional value ${val} rounded to ${Math.round(val)}`);
        return String(Math.round(val));
      }
      return String(val);
    }
    case "float": {
      if (typeof val !== "number" || !Number.isFinite(val)) {
        pushErr(`expected number, got ${typeof val}`);
        return "0";
      }
      return fmtNum(val);
    }
    case "string": {
      if (typeof val !== "string") {
        pushErr(`expected string, got ${typeof val}`);
        return '""';
      }
      return scmStr(val);
    }
    case "color": {
      const rgb = parseColor(val);
      if (!rgb) {
        pushErr('expected hex string ("#rrggbb" or "#rgb") or [r, g, b] array (0-255)');
        return "(list 0 0 0)";
      }
      return `(list ${rgb[0]} ${rgb[1]} ${rgb[2]})`;
    }
    case "floatarray":
    case "int32array":
    case "int16array":
    case "int8array": {
      if (!Array.isArray(val)) {
        pushErr(`expected array of numbers, got ${typeof val}`);
        return "(list->vector '())";
      }
      const isInt = expectedType !== "floatarray";
      const items: string[] = [];
      for (let i = 0; i < val.length; i++) {
        const el = val[i];
        if (typeof el !== "number" || !Number.isFinite(el)) {
          pushErr(`element [${i}] must be a finite number`);
          return "(list->vector '())";
        }
        items.push(isInt ? String(Math.round(el)) : fmtNum(el));
      }
      return `(list->vector (list ${items.join(" ")}))`;
    }
    case "stringarray": {
      if (!Array.isArray(val)) {
        pushErr(`expected array of strings, got ${typeof val}`);
        return "'()";
      }
      const items: string[] = [];
      for (let i = 0; i < val.length; i++) {
        if (typeof val[i] !== "string") {
          pushErr(`element [${i}] must be a string`);
          return "'()";
        }
        items.push(scmStr(val[i]));
      }
      return `(list ${items.join(" ")})`;
    }
    default: {
      if (isHandleType(expectedType)) {
        // Allow numeric GIMP IDs (e.g. -1 for new drawable in gimp-text-fontname, 0 for root parent)
        if (typeof val === "number" && Number.isInteger(val)) {
          return String(val);
        }
        pushErr(`expected ${expectedType} handle (or integer ID), got ${typeof val}`);
        return "-1";
      }
      if (typeof val === "string") return scmStr(val);
      if (typeof val === "number" && Number.isFinite(val)) return fmtNum(val);
      if (typeof val === "boolean") return val ? "1" : "0";
      pushErr(`unsupported argument value for type ${expectedType}`);
      return "0";
    }
  }
}

export async function compileAndValidateJs(
  code: string,
  pdb: PdbIndex,
  ctx: GimpContextInfo,
  opts: { timeoutMs?: number; undoGroup?: boolean; preserveContext?: boolean; fullPreview?: boolean } = {}
): Promise<CompileResult> {
  const t0 = performance.now();
  const timeoutMs = Math.max(50, Math.min(3000, opts.timeoutMs ?? DEFAULT_TIMEOUT_MS));
  const qjs = await loadQuickJs();

  const runtime = qjs.newRuntime();
  runtime.setMemoryLimit(MEMORY_LIMIT_BYTES);
  runtime.setMaxStackSize(STACK_LIMIT_BYTES);
  const deadline = Date.now() + timeoutMs;
  runtime.setInterruptHandler(shouldInterruptAfterDeadline(deadline));

  const vm = runtime.newContext();
  let tape: SandboxTape | null = null;

  try {
    const initPayload = JSON.stringify({
      ctx,
      constants: pdb.jsConstants,
      retCounts: pdb.retCounts,
    });
    const initHandle = vm.newString(initPayload);
    vm.setProp(vm.global, "__GIMP_INIT__", initHandle);
    initHandle.dispose();

    const preludeRes = vm.evalCode(SANDBOX_PRELUDE, "prelude.js");
    if (preludeRes.error) {
      const dumped = vm.dump(preludeRes.error);
      preludeRes.error.dispose();
      return {
        ok: false,
        lang: "js",
        opsCount: 0,
        opsDeduped: 0,
        undoSteps: 0,
        errors: [{ message: `Sandbox prelude error: ${dumped?.message || String(dumped)}` }],
        warnings: [],
        logs: [],
        exports: [],
        contextLive: ctx.live,
        readsContext: false,
        ms: Math.round(performance.now() - t0),
      };
    }
    preludeRes.value.dispose();

    const wrapped = `globalThis.__GIMP_USER_FN__ = async function(gimp, pdb, ctx, C, console) {"use strict";\n${code}\n};`;
    const compileRes = vm.evalCode(wrapped, "script.js");
    if (compileRes.error) {
      const dumped = vm.dump(compileRes.error);
      compileRes.error.dispose();
      const line = extractUserLine(dumped);
      const name = (dumped && dumped.name) || "SyntaxError";
      const message = (dumped && dumped.message) || String(dumped);
      return {
        ok: false,
        lang: "js",
        opsCount: 0,
        opsDeduped: 0,
        undoSteps: 0,
        errors: [{ line, message: `${name}: ${message}` }],
        warnings: [],
        logs: [],
        exports: [],
        contextLive: ctx.live,
        readsContext: false,
        ms: Math.round(performance.now() - t0),
      };
    }
    compileRes.value.dispose();

    const runRes = vm.evalCode("__GIMP_RUN__()", "runtime.js");
    if (runRes.error) {
      const dumped = vm.dump(runRes.error);
      runRes.error.dispose();
      const isTimeout = Date.now() >= deadline || String(dumped?.message || dumped).includes("interrupted");
      return {
        ok: false,
        lang: "js",
        opsCount: 0,
        opsDeduped: 0,
        undoSteps: 0,
        errors: [
          {
            line: extractUserLine(dumped),
            message: isTimeout ? `Script timed out after ${timeoutMs}ms (possible infinite loop).` : String(dumped?.message || dumped),
          },
        ],
        warnings: [],
        logs: [],
        exports: [],
        contextLive: ctx.live,
        readsContext: false,
        ms: Math.round(performance.now() - t0),
      };
    }
    runRes.value.dispose();

    if (runtime.hasPendingJob()) {
      const jr = runtime.executePendingJobs(1000);
      if (jr.error) {
        const dumped = vm.dump(jr.error);
        jr.error.dispose();
        const isTimeout = Date.now() >= deadline || String(dumped?.message || dumped).includes("interrupted");
        return {
          ok: false,
          lang: "js",
          opsCount: 0,
          opsDeduped: 0,
          undoSteps: 0,
          errors: [
            {
              line: extractUserLine(dumped),
              message: isTimeout ? `Script timed out after ${timeoutMs}ms (possible infinite loop).` : String(dumped?.message || dumped),
            },
          ],
          warnings: [],
          logs: [],
          exports: [],
          contextLive: ctx.live,
          readsContext: false,
          ms: Math.round(performance.now() - t0),
        };
      }
      if (runtime.hasPendingJob()) {
        return {
          ok: false,
          lang: "js",
          opsCount: 0,
          opsDeduped: 0,
          undoSteps: 0,
          errors: [{ message: "Script exceeded async step limit (1000 pending jobs)." }],
          warnings: [],
          logs: [],
          exports: [],
          contextLive: ctx.live,
          readsContext: false,
          ms: Math.round(performance.now() - t0),
        };
      }
    }

    const outHandle = vm.getProp(vm.global, "__GIMP_OUT__");
    const outStr = vm.typeof(outHandle) === "string" ? vm.getString(outHandle) : "";
    outHandle.dispose();

    if (!outStr) {
      return {
        ok: false,
        lang: "js",
        opsCount: 0,
        opsDeduped: 0,
        undoSteps: 0,
        errors: [{ message: "Script returned an unresolved Promise (no async I/O is available inside the sandbox)." }],
        warnings: [],
        logs: [],
        exports: [],
        contextLive: ctx.live,
        readsContext: false,
        ms: Math.round(performance.now() - t0),
      };
    }

    tape = JSON.parse(outStr) as SandboxTape;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      lang: "js",
      opsCount: 0,
      opsDeduped: 0,
      undoSteps: 0,
      errors: [{ message: msg.includes("interrupted") ? `Script timed out after ${timeoutMs}ms.` : msg }],
      warnings: [],
      logs: [],
      exports: [],
      contextLive: ctx.live,
      readsContext: false,
      ms: Math.round(performance.now() - t0),
    };
  } finally {
    vm.dispose();
    runtime.dispose();
  }

  if (!tape.ok && tape.error) {
    return {
      ok: false,
      lang: "js",
      opsCount: tape.ops.length,
      opsDeduped: 0,
      undoSteps: 0,
      errors: [{ line: tape.error.line, message: `${tape.error.name}: ${tape.error.message}` }],
      warnings: [],
      logs: tape.logs,
      exports: [],
      contextLive: ctx.live,
      readsContext: tape.readsContext,
      ms: Math.round(performance.now() - t0),
    };
  }

  // Validate every recorded op against GIMP's real PDB schema & emit TinyScheme
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];
  const warnedKeys = new Set<string>();
  const CONTEXT_SLOT: Record<string, string> = {
    "gimp-context-set-foreground": "fg",
    "gimp-context-set-background": "bg",
    "gimp-context-set-opacity": "opacity",
    "gimp-context-set-brush": "brush",
    "gimp-context-set-brush-size": "brush-size",
    "gimp-context-set-stroke-method": "stroke-method",
    "gimp-context-set-line-width": "line-width",
    "gimp-context-set-feather": "feather",
    "gimp-context-set-gradient": "gradient",
    "gimp-context-set-gradient-fg-bg-rgb": "gradient",
    "gimp-context-set-gradient-fg-transparent": "gradient",
  };

  const varTypes = new Map<string, string[]>();
  const usedRefs = new Set<string>();
  const ctxState = new Map<string, string>();
  const procTally = new Map<string, number>();
  const stmts: Array<{ bind?: string; expr: string }> = [];
  let undoSteps = 0;
  let pdbOpCount = 0;
  let opsDeduped = 0;
  let hasExplicitUndoGroup = false;
  let hasExplicitContextPush = false;
  let hasFlush = false;

  for (const op of tape.ops) {
    if (op.t === "undo") {
      undoSteps += op.n;
      continue;
    }

    if (op.t !== "pdb") continue;
    pdbOpCount++;

    const proc = resolveProc(pdb, op.p);
    if (!proc) {
      if (errors.length < 25) {
        const suggestions = suggestProcs(pdb, op.p, 5);
        errors.push({
          line: op.l,
          op: op.p,
          message: `Unknown GIMP procedure "${op.p}". Call search_pdb to look up exact names.`,
          ...(suggestions.length > 0 ? { suggestions: suggestions.map((s) => `pdb.${toJsName(s)}`) } : {}),
        });
      }
      continue;
    }

    if (proc.n === "gimp-image-undo-group-start" || proc.n === "gimp-image-undo-group-end") hasExplicitUndoGroup = true;
    if (proc.n === "gimp-context-push" || proc.n === "gimp-context-pop") hasExplicitContextPush = true;
    if (proc.n === "gimp-displays-flush") hasFlush = true;

    if (proc.b && proc.b.toLowerCase().includes("deprecated")) {
      const wk = `${proc.n}:deprecated`;
      if (!warnedKeys.has(wk)) {
        warnedKeys.add(wk);
        warnings.push({ line: op.l, op: proc.n, message: `${proc.n}: ${proc.b}` });
      }
    }

    let args = op.a;
    // Ergonomic convenience: auto-prepend RUN_NONINTERACTIVE (1) if omitted on plugins
    const expectsRunMode = proc.a.length > 0 && proc.a[0][1] === "run-mode" && proc.a[0][0] === "int32";
    if (expectsRunMode && args.length === proc.a.length - 1) {
      const first = args[0];
      const secondType = proc.a[1]?.[0];
      const looksLikeRunMode = typeof first === "number" && (first === 0 || first === 1 || first === 2) && secondType !== "int32";
      if (!looksLikeRunMode) {
        args = [1, ...args];
        const wk = `${proc.n}:run-mode`;
        if (!warnedKeys.has(wk)) {
          warnedKeys.add(wk);
          warnings.push({
            line: op.l,
            op: proc.n,
            message: `${proc.n}: omitted run-mode; auto-inserted RUN_NONINTERACTIVE (1).`,
          });
        }
      }
    }

    if (args.length !== proc.a.length) {
      if (errors.length < 25) {
        errors.push({
          line: op.l,
          op: proc.n,
          message: `${proc.n} expects ${proc.a.length} arg${proc.a.length === 1 ? "" : "s"}, got ${args.length}.`,
          signature: formatSignature(proc),
        });
      }
      continue;
    }

    // Warn on unknown font/brush strings (soft warning since GIMP falls back gracefully)
    if (proc.n === "gimp-text-fontname" && typeof args[9] === "string" && pdb.schema.fonts.length > 0) {
      if (!pdb.schema.fonts.includes(args[9])) {
        const wk = `font:${args[9]}`;
        if (!warnedKeys.has(wk)) {
          warnedKeys.add(wk);
          warnings.push({
            line: op.l,
            op: proc.n,
            message: `Font "${args[9]}" is not in installed fonts (${pdb.schema.fonts.slice(0, 6).join(", ")}…). GIMP may substitute another font.`,
          });
        }
      }
    }
    if (proc.n === "gimp-context-set-brush" && typeof args[0] === "string" && pdb.schema.brushes.length > 0) {
      if (!pdb.schema.brushes.includes(args[0])) {
        const wk = `brush:${args[0]}`;
        if (!warnedKeys.has(wk)) {
          warnedKeys.add(wk);
          warnings.push({
            line: op.l,
            op: proc.n,
            message: `Brush "${args[0]}" is not in installed brushes (e.g. "2. Hardness 075").`,
          });
        }
      }
    }

    const emittedArgs: string[] = [];
    for (let i = 0; i < proc.a.length; i++) {
      const [aType, aName] = proc.a[i];
      emittedArgs.push(emitAndValidateArg(args[i], aType, aName, proc, op.l, varTypes, usedRefs, errors, warnings, warnedKeys));
    }

    const retTypes = proc.r.map(([t]) => t);
    varTypes.set(op.v, retTypes);

    const callExpr = emittedArgs.length > 0 ? `(${proc.n} ${emittedArgs.join(" ")})` : `(${proc.n})`;

    // Deduplicate redundant context setters and back-to-back gimp-selection-none calls
    if (
      proc.n === "gimp-context-push" ||
      proc.n === "gimp-context-pop" ||
      proc.n === "gimp-context-set-defaults" ||
      proc.n.startsWith("plug-in-") ||
      proc.n.startsWith("file-")
    ) {
      ctxState.clear();
    } else if (proc.n === "gimp-selection-none") {
      if (ctxState.get("sel") === callExpr) {
        opsDeduped++;
        continue;
      }
      ctxState.set("sel", callExpr);
    } else if (
      proc.n.startsWith("gimp-image-select-") ||
      proc.n.startsWith("gimp-selection-") ||
      proc.n.startsWith("gimp-by-color-select")
    ) {
      ctxState.delete("sel");
    } else {
      const slot = CONTEXT_SLOT[proc.n];
      if (slot && retTypes.length === 0) {
        if (ctxState.get(slot) === callExpr) {
          opsDeduped++;
          continue;
        }
        ctxState.set(slot, callExpr);
      }
    }

    procTally.set(proc.n, (procTally.get(proc.n) || 0) + 1);
    stmts.push({ bind: retTypes.length > 0 ? op.v : undefined, expr: callExpr });
  }

  if (undoSteps > 0 && pdbOpCount > 0) {
    errors.push({
      op: "gimp.undo",
      message: "Call gimp.undo() in its own run() call (GIMP 2.10 does not expose undo inside the PDB, so it triggers native Ctrl+Z).",
    });
  }

  if (errors.length > 0) {
    return {
      ok: false,
      lang: "js",
      opsCount: stmts.length,
      opsDeduped,
      undoSteps: 0,
      errors,
      warnings,
      logs: tape.logs,
      exports: [],
      contextLive: ctx.live,
      readsContext: tape.readsContext,
      ms: Math.round(performance.now() - t0),
    };
  }

  // Emit flat (let ((vars #f)...) (set! ...) ...) for O(1) TinyScheme stack depth even at 5,000 ops.
  const decls: string[] = [];
  const body: string[] = [];
  const usesActiveImg = usedRefs.has("__img");
  if (usesActiveImg) {
    decls.push("(__img #f)");
    body.push("(set! __img (wmcp-active-img))");
  }
  if (usedRefs.has("__drw")) {
    decls.push("(__drw #f)");
    body.push("(set! __drw (car (gimp-image-get-active-drawable __img)))");
  }
  for (const ref of usedRefs) {
    const m = ref.match(/^__ly_(\d+)$/);
    if (m) {
      decls.push(`(${ref} #f)`);
      body.push(`(set! ${ref} (aref (cadr (gimp-image-get-layers __img)) ${m[1]}))`);
    }
  }
  for (const st of stmts) {
    if (st.bind && usedRefs.has(st.bind)) {
      decls.push(`(${st.bind} #f)`);
    }
  }

  const wrapCtx = opts.preserveContext !== false && !hasExplicitContextPush && stmts.length > 0;
  const wrapUndo = opts.undoGroup !== false && usesActiveImg && !hasExplicitUndoGroup && stmts.length > 0;
  if (wrapCtx) body.push("(gimp-context-push)");
  if (wrapUndo) body.push("(gimp-image-undo-group-start __img)");
  for (const st of stmts) {
    if (st.bind && usedRefs.has(st.bind)) body.push(`(set! ${st.bind} ${st.expr})`);
    else body.push(st.expr);
  }
  if (wrapUndo) body.push("(gimp-image-undo-group-end __img)");
  if (wrapCtx) body.push("(gimp-context-pop)");
  if (!hasFlush && stmts.length > 0) body.push("(gimp-displays-flush)");

  let scheme = "#t";
  if (body.length > 0) {
    scheme = decls.length > 0
      ? `(let (${decls.join(" ")})\n  ${body.join("\n  ")})`
      : `(begin\n  ${body.join("\n  ")})`;
  }
  const previewLines = scheme.split("\n");
  const maxPreview = opts.fullPreview ? 400 : 18;
  const preview =
    undoSteps > 0
      ? `; native Ctrl+Z x${undoSteps}`
      : previewLines.length > maxPreview
        ? [...previewLines.slice(0, maxPreview - 2), `  ; ... (${previewLines.length - (maxPreview - 2)} more lines)`].join("\n")
        : scheme;

  const opCounts =
    procTally.size > 0
      ? Object.fromEntries([...procTally.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 12))
      : undefined;

  // Double-check exports filenames are safe image extensions
  const exports = tape.exports
    .map((e) => {
      const fn = sanitizeFilename(e.filename);
      const ext = (fn.split(".").pop() || "").toLowerCase();
      if (!fn.includes(".") || !ALLOWED_EXPORT_EXT.has(ext)) return null;
      return { filename: fn, path: `/work/${fn}`, download: e.download };
    })
    .filter((e): e is ExportRequest => e !== null);

  return {
    ok: true,
    lang: "js",
    opsCount: undoSteps > 0 ? undoSteps : stmts.length,
    opsDeduped,
    undoSteps,
    scheme,
    preview,
    ...(opCounts ? { opCounts } : {}),
    errors: [],
    warnings,
    logs: tape.logs,
    ...(tape.value !== undefined ? { value: tape.value } : {}),
    exports,
    contextLive: ctx.live,
    readsContext: tape.readsContext,
    ms: Math.round(performance.now() - t0),
  };
}

export function validateScheme(code: string, pdb: PdbIndex, ctxLive: boolean): CompileResult {
  const t0 = performance.now();
  const src = String(code || "");
  const errors: ValidationIssue[] = [];
  const warnings: ValidationIssue[] = [];
  const stack: number[] = [];
  let line = 1;
  let inStr = false;
  let inComment = false;
  let opsCount = 0;

  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === "\n") {
      line++;
      inComment = false;
      i++;
      continue;
    }
    if (inComment) {
      i++;
      continue;
    }
    if (inStr) {
      if (ch === "\\") {
        i += 2;
        continue;
      }
      if (ch === '"') inStr = false;
      i++;
      continue;
    }
    if (ch === ";") {
      inComment = true;
      i++;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      i++;
      continue;
    }
    if (ch === "#" && src[i + 1] === "\\") {
      i += 3;
      continue;
    }
    if (ch === "(") {
      stack.push(line);
      // Peek head symbol
      let j = i + 1;
      while (j < src.length && /\s/.test(src[j])) j++;
      let k = j;
      while (k < src.length && !/[\s()";]/.test(src[k])) k++;
      const head = src.slice(j, k);
      if (/^(gimp|plug-in|script-fu|file)-/.test(head)) {
        opsCount++;
        const hyp = toHyphenName(head);
        if (!pdb.byName.has(hyp)) {
          const suggestions = suggestProcs(pdb, head, 4);
          errors.push({
            line,
            op: head,
            message: `Unknown GIMP procedure "${head}".`,
            ...(suggestions.length > 0 ? { suggestions } : {}),
          });
        }
      }
      i++;
      continue;
    }
    if (ch === ")") {
      if (stack.length === 0) {
        errors.push({ line, message: "Unmatched closing parenthesis ')'." });
      } else {
        stack.pop();
      }
      i++;
      continue;
    }
    i++;
  }

  if (inStr) errors.push({ line, message: "Unterminated string literal." });
  if (stack.length > 0) {
    errors.push({ line: stack[stack.length - 1], message: `Unclosed opening parenthesis '(' (${stack.length} remaining).` });
  }

  return {
    ok: errors.length === 0,
    lang: "scheme",
    opsCount,
    opsDeduped: 0,
    undoSteps: 0,
    scheme: src,
    preview: src.split("\n").slice(0, 16).join("\n"),
    errors,
    warnings,
    logs: [],
    exports: [],
    contextLive: ctxLive,
    readsContext: false,
    ms: Math.round(performance.now() - t0),
  };
}
