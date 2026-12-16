import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { createKernel, decodeSnapshot } from "unkernel/node";

const DISTRO_URL =
  process.argv[2] ||
  "http://127.0.0.1:4181/v0/ghcr.io/taeold/ungimp@sha256:fb79f6563e3a32fafee8dff3af64da1a0e7c2bd9f5df7e1d05741235659273ee";
const SNAP_GZ = "/run/user/1000/gimp-warm.snap.gz";
const OUT_JSON = path.resolve(import.meta.dirname, "../public/gimp-pdb.json");

const DBUS_ENV = {
  DBUS_SESSION_BUS_ADDRESS: "unix:path=/tmp/dbus-session",
  DISPLAY: ":0",
  HOME: "/root",
  XDG_RUNTIME_DIR: "/tmp",
};

const t0 = Date.now();
const sec = () => ((Date.now() - t0) / 1000).toFixed(1) + "s";

console.log(`[${sec()}] Restoring snapshot ${SNAP_GZ}...`);
const snap = decodeSnapshot(new Uint8Array(zlib.gunzipSync(fs.readFileSync(SNAP_GZ))));
const vm = await createKernel({
  distro: DISTRO_URL,
  memoryMiB: 512,
  cpus: 1,
  display: { width: 1280, height: 760 },
  restore: snap,
});
console.log(`[${sec()}] Restored.`);

const scm = `
(define (j-esc s p)
  (let ((n (string-length s)))
    (display (integer->char 34) p)
    (let loop ((i 0))
      (if (< i n)
        (let* ((ch (string-ref s i))
               (c (char->integer ch)))
          (cond
            ((= c 34) (display (integer->char 92) p) (display (integer->char 34) p))
            ((= c 92) (display (integer->char 92) p) (display (integer->char 92) p))
            ((= c 10) (display (integer->char 92) p) (display "n" p))
            ((= c 13) (display (integer->char 92) p) (display "r" p))
            ((= c 9) (display (integer->char 92) p) (display "t" p))
            ((< c 32) (display " " p))
            (else (display ch p)))
          (loop (+ i 1)))))
    (display (integer->char 34) p)))

(define (j-str s p)
  (j-esc (if (string? s) s "") p))

(define (as-list xs)
  (cond ((vector? xs) (vector->list xs))
        ((list? xs) xs)
        ((pair? xs) xs)
        (else '())))

  (let* ((out (open-output-file "/tmp/pdb-dump.jsonl"))
       (q (gimp-procedural-db-query "" "" "" "" "" "" ""))
       (names (cadr q))
       (sep (string (integer->char 9))))

  ; Emit PDB arg type enum verification line
  (display "TYPES" out)
  (for-each (lambda (pair)
              (display sep out)
              (display (car pair) out)
              (display "=" out)
              (display (cdr pair) out))
    (list
      (cons "int32" PDB-INT32)
      (cons "int16" PDB-INT16)
      (cons "int8" PDB-INT8)
      (cons "float" PDB-FLOAT)
      (cons "string" PDB-STRING)
      (cons "int32array" PDB-INT32ARRAY)
      (cons "int16array" PDB-INT16ARRAY)
      (cons "int8array" PDB-INT8ARRAY)
      (cons "floatarray" PDB-FLOATARRAY)
      (cons "stringarray" PDB-STRINGARRAY)
      (cons "color" PDB-COLOR)
      (cons "item" PDB-ITEM)
      (cons "display" PDB-DISPLAY)
      (cons "image" PDB-IMAGE)
      (cons "layer" PDB-LAYER)
      (cons "channel" PDB-CHANNEL)
      (cons "drawable" PDB-DRAWABLE)
      (cons "selection" PDB-SELECTION)
      (cons "colorarray" PDB-COLORARRAY)
      (cons "vectors" PDB-VECTORS)
      (cons "parasite" PDB-PARASITE)
      (cons "status" PDB-STATUS)))
  (newline out)

  ; Emit all uppercase global integer/number constants from oblist if available
  (if (defined? 'oblist)
    (for-each (lambda (bucket)
                (for-each (lambda (entry)
                            (let ((sym (if (pair? entry) (car entry) entry)))
                              (if (symbol? sym)
                                (let ((sn (symbol->string sym)))
                                  (if (and (> (string-length sn) 1)
                                           (let ((c0 (char->integer (string-ref sn 0))))
                                             (and (>= c0 65) (<= c0 90)))
                                           (not (string=? sn "EOF"))
                                           (not (string=? sn "F"))
                                           (defined? sym))
                                    (let ((v (eval sym)))
                                      (if (and (number? v) (integer? v))
                                        (begin
                                          (display "CONST" out) (display sep out)
                                          (display sn out) (display sep out)
                                          (display v out) (newline out)))))))))
                          bucket))
              (oblist)))

  ; Emit fonts, brushes, gradients & patterns
  (for-each
    (lambda (spec)
      (let* ((tag (car spec))
             (res (cdr spec))
             (cnt (car res))
             (lst (as-list (cadr res))))
        (display tag out) (display sep out) (display cnt out)
        (let loop ((items lst) (k 0))
          (if (and (pair? items) (< k 300))
            (begin (display sep out) (j-str (car items) out) (loop (cdr items) (+ k 1)))))
        (newline out)))
    (list
      (cons "FONTS" (gimp-fonts-get-list ""))
      (cons "BRUSHES" (gimp-brushes-get-list ""))
      (cons "GRADIENTS" (gimp-gradients-get-list ""))
      (cons "PATTERNS" (gimp-patterns-get-list ""))))

  ; Emit every PDB procedure as compact TSV+JSON-escaped fields
  (let loop ((items (as-list names)))
    (if (pair? items)
      (let* ((nm (car items))
             (info (gimp-procedural-db-proc-info nm))
             (blurb (list-ref info 0))
             (ptype (list-ref info 5))
             (nargs (list-ref info 6))
             (nvals (list-ref info 7)))
        (display "PROC" out) (display sep out)
        (j-str nm out) (display sep out)
        (display ptype out) (display sep out)
        (j-str blurb out) (display sep out)
        (display "[" out)
        (let aloop ((a 0))
          (if (< a nargs)
            (let ((arg (gimp-procedural-db-proc-arg nm a)))
              (if (> a 0) (display "," out))
              (display "[" out)
              (display (car arg) out) (display "," out)
              (j-str (cadr arg) out) (display "," out)
              (j-str (caddr arg) out)
              (display "]" out)
              (aloop (+ a 1)))))
        (display "]" out) (display sep out)
        (display "[" out)
        (let vloop ((v 0))
          (if (< v nvals)
            (let ((val (gimp-procedural-db-proc-val nm v)))
              (if (> v 0) (display "," out))
              (display "[" out)
              (display (car val) out) (display "," out)
              (j-str (cadr val) out)
              (display "]" out)
              (vloop (+ v 1)))))
        (display "]" out)
        (newline out)
        (loop (cdr items)))))

  (close-output-port out)
  (let ((d (open-output-file "/tmp/pdb-dump.done")))
    (display "ok" d)
    (close-output-port d)))
`;

const prep = await vm.exec(
  "sh",
  ["-c", "rm -f /tmp/pdb-dump.jsonl /tmp/pdb-dump.done && cat > /tmp/pdb-dump.scm && wc -l < /tmp/gimp.log 2>/dev/null || echo 0"],
  { user: "root", input: scm }
);
const logStart = Number(prep.stdout.trim()) || 0;
console.log(`[${sec()}] Calling BatchRun (logStart=${logStart})...`);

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
    'string:(load "/tmp/pdb-dump.scm")',
  ],
  { user: "root", env: DBUS_ENV }
);
if (dbus.exitCode !== 0) {
  console.error("dbus-send failed:", dbus.stderr || dbus.stdout);
  await vm.stop();
  process.exit(1);
}

for (let i = 0; i < 360; i++) {
  const chk = await vm.exec(
    "sh",
    [
      "-c",
      `if [ -f /tmp/pdb-dump.done ]; then echo DONE; elif tail -n +$((${logStart} + 1)) /tmp/gimp.log | grep -q "batch command experienced an execution error"; then echo ERR; tail -n +$((${logStart} + 1)) /tmp/gimp.log | tail -n 10; else wc -l < /tmp/pdb-dump.jsonl 2>/dev/null || echo 0; fi`,
    ],
    { user: "root" }
  );
  const out = chk.stdout.trim();
  if (out === "DONE") {
    console.log(`[${sec()}] Dump finished!`);
    break;
  }
  if (out.startsWith("ERR")) {
    console.error(`[${sec()}] Script-Fu error:\n${out}`);
    await vm.stop();
    process.exit(1);
  }
  if (i % 6 === 0) console.log(`[${sec()}] lines=${out}`);
  await new Promise((r) => setTimeout(r, 500));
}

const raw = await vm.exec("cat", ["/tmp/pdb-dump.jsonl"], { user: "root", maxBuffer: 32 * 1024 * 1024 });
await vm.stop();

const text = raw.stdout;
if (!text.trim()) {
  console.error("Empty dump!");
  process.exit(1);
}

const typeMap = {};
const constants = {};
let fonts = [];
let brushes = [];
let gradients = [];
let patterns = [];
const procs = [];

for (const line of text.split("\n")) {
  if (!line) continue;
  const parts = line.split("\t");
  const tag = parts[0];
  if (tag === "TYPES") {
    for (const kv of parts.slice(1)) {
      const [k, v] = kv.split("=");
      if (k && v !== undefined) typeMap[Number(v)] = k;
    }
  } else if (tag === "CONST") {
    const name = parts[1];
    const val = Number(parts[2]);
    if (name && Number.isFinite(val)) constants[name] = val;
  } else if (tag === "FONTS") {
    fonts = parts.slice(2).map((s) => JSON.parse(s));
  } else if (tag === "BRUSHES") {
    brushes = parts.slice(2).map((s) => JSON.parse(s));
  } else if (tag === "GRADIENTS") {
    gradients = parts.slice(2).map((s) => JSON.parse(s));
  } else if (tag === "PATTERNS") {
    patterns = parts.slice(2).map((s) => JSON.parse(s));
  } else if (tag === "PROC") {
    try {
      const name = JSON.parse(parts[1]);
      const ptype = Number(parts[2]);
      const blurb = JSON.parse(parts[3]);
      const argsRaw = JSON.parse(parts[4]);
      const valsRaw = JSON.parse(parts[5]);
      // Skip temporary/internal-only procedures if any (ptype 3 = TEMPORARY)
      if (ptype === 3) continue;
      // Compact format: [name, blurb, [[typeCode, argName, argDesc], ...], [[typeCode, valName], ...]]
      const args = argsRaw.map(([t, an, ad]) => [typeMap[t] || `t${t}`, an, ad || ""]);
      const vals = valsRaw.map(([t, vn]) => [typeMap[t] || `t${t}`, vn]);
      procs.push({ n: name, b: blurb.slice(0, 320), a: args, r: vals });
    } catch (e) {
      console.warn("Failed to parse PROC line:", line.slice(0, 160), e.message);
    }
  }
}

procs.sort((a, b) => a.n.localeCompare(b.n));
const sortedConstants = Object.fromEntries(Object.entries(constants).sort(([a], [b]) => a.localeCompare(b)));

const payload = {
  gimp: "2.10",
  types: typeMap,
  fonts,
  brushes,
  gradients,
  patterns,
  constants: sortedConstants,
  procs,
};

fs.mkdirSync(path.dirname(OUT_JSON), { recursive: true });
const json = JSON.stringify(payload);
fs.writeFileSync(OUT_JSON, json);
const gzSize = zlib.gzipSync(json).length;
console.log(
  `[${sec()}] Wrote ${OUT_JSON}: ${procs.length} procs, ${Object.keys(sortedConstants).length} constants, ${fonts.length} fonts, ${brushes.length} brushes (${(json.length / 1024).toFixed(1)} KB raw, ${(gzSize / 1024).toFixed(1)} KB gzip)`
);
