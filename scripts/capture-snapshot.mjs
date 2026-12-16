import fs from "node:fs";
import zlib from "node:zlib";
import { createKernel, decodeSnapshot, encodeSnapshot, frameToPpm } from "unkernel/node";

const DISTRO_URL =
  process.argv[2] ||
  "http://127.0.0.1:4181/v0/ghcr.io/taeold/ungimp@sha256:fb79f6563e3a32fafee8dff3af64da1a0e7c2bd9f5df7e1d05741235659273ee";
const OUT_GZ = "/run/user/1000/gimp-warm.snap.gz";
const W = 1280;
const H = 760;
const MEM_MIB = 512;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now();
const sec = () => ((Date.now() - t0) / 1000).toFixed(1) + "s";

console.log(`[${sec()}] Booting ${DISTRO_URL} (${W}x${H}, ${MEM_MIB} MiB, kwfb /dev/fb0, no gpu)...`);
const vm = await createKernel({
  distro: DISTRO_URL,
  memoryMiB: MEM_MIB,
  cpus: 1,
  display: { width: W, height: H },
  // No `gpu: true` so kwfb (/dev/fb0) is used — live snapshots work!
});
console.log(`[${sec()}] Linux booted.`);

// Launch gimp-run detached using setsid + nohup so it survives vm.exec exit
await vm.exec(
  "sh",
  [
    "-c",
    "nohup setsid /usr/local/bin/gimp-run </dev/null >/tmp/gimp.log 2>&1 & sleep 0.5",
  ],
  { user: "root" }
);
console.log(`[${sec()}] Spawned detached gimp-run. Waiting for canvas.png to render...`);

function analyzeFrame(f) {
  if (!f || !f.data) return { whitePct: 0, nonFlatPct: 0 };
  const d = f.data;
  const r0 = d[0], g0 = d[1], b0 = d[2];
  const step = Math.max(4, ((d.length / 2048) | 0) & ~3);
  let white = 0, nonFlat = 0, total = 0;
  for (let i = 0; i < d.length; i += step) {
    total++;
    const r = d[i], g = d[i + 1], b = d[i + 2];
    if (r > 235 && g > 235 && b > 235) white++;
    if (Math.abs(r - r0) + Math.abs(g - g0) + Math.abs(b - b0) > 36) nonFlat++;
  }
  return { whitePct: (white / total) * 100, nonFlatPct: (nonFlat / total) * 100 };
}

let ready = false;
for (let i = 0; i < 120; i++) {
  await sleep(1500);
  const f = vm.frame();
  const { whitePct, nonFlatPct } = analyzeFrame(f);
  const bytesRead = ((vm.stats().block?.bytesRead ?? 0) / 1048576).toFixed(1);
  if (i % 3 === 0 || whitePct > 10) {
    console.log(`[${sec()}] read=${bytesRead} MiB nonFlat=${nonFlatPct.toFixed(1)}% white=${whitePct.toFixed(1)}%`);
  }
  if (i === 12 && nonFlatPct < 1) {
    const log = await vm.exec("sh", ["-c", "echo '=== PS ==='; ps; echo '=== GIMP.LOG ==='; cat /tmp/gimp.log 2>/dev/null || true"], { user: "root" });
    console.log(log.stdout);
  }
  // White canvas.png (960x600 at 66.7% = 640x400) is ~26% of 1280x760 pixels
  if (whitePct > 18 && nonFlatPct > 25) {
    console.log(`[${sec()}] GIMP canvas detected! Settling 3s...`);
    await sleep(3000);
    ready = true;
    break;
  }
}

if (!ready) {
  const log = await vm.exec("sh", ["-c", "cat /tmp/gimp.log /tmp/Xorg.log 2>/dev/null | tail -n 60"], { user: "root" });
  console.error("Timed out waiting for GIMP canvas! Log:\n" + log.stdout);
  await vm.stop();
  process.exit(1);
}

// Save a PPM preview right before snapshotting
const fBefore = vm.frame();
if (fBefore) fs.writeFileSync("/dev/shm/snap-before.ppm", frameToPpm(fBefore));

// Select Paintbrush (press P = KEY_P = 25) right before snapshot? Skip for now, verify clean restore first
console.log(`[${sec()}] Taking snapshot (stop: true)...`);
const tSnap = Date.now();
const snap = await vm.snapshot({ stop: true });
const raw = encodeSnapshot(snap);
const gz = zlib.gzipSync(raw, { level: 6 });
fs.writeFileSync(OUT_GZ, gz);
console.log(
  `[${sec()}] Snapshot saved in ${Date.now() - tSnap}ms! raw=${(raw.length / 1048576).toFixed(1)} MiB, gzip=${(gz.length / 1048576).toFixed(1)} MiB -> ${OUT_GZ}`
);
console.log("Snapshot header disks:", JSON.stringify(snap.disks));
console.log("Snapshot memory64:", snap.memory64, "cpus:", snap.cpus, "fingerprint:", snap.fingerprint);

// Immediate restore benchmark in Node!
console.log(`[${sec()}] Testing restore from gzipped snapshot...`);
const tRes = Date.now();
const restoredSnap = decodeSnapshot(new Uint8Array(zlib.gunzipSync(fs.readFileSync(OUT_GZ))));
const vm2 = await createKernel({
  distro: DISTRO_URL,
  memoryMiB: MEM_MIB,
  cpus: 1,
  display: { width: W, height: H },
  restore: restoredSnap,
});
const restoreMs = Date.now() - tRes;
await sleep(300);
const fAfter = vm2.frame();
console.log(`[${sec()}] RESTORED in ${restoreMs}ms! frame=${fAfter ? fAfter.width + "x" + fAfter.height : "null"}`, analyzeFrame(fAfter));
if (fAfter) fs.writeFileSync("/dev/shm/snap-after.ppm", frameToPpm(fAfter));

// Verify exec still works on the restored VM!
const echo = await vm2.exec("sh", ["-c", "ps -o pid,comm | grep -E 'gimp|Xorg|openbox'"], { user: "root" });
console.log("Running processes after restore:\n" + echo.stdout);
await vm2.stop();
