import fs from "node:fs";
import { defineConfig, type Plugin } from "vite";

const SNAP_PATH = "/run/user/1000/gimp-warm.snap.gz";

const isolationHeaders = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
};

const proxy = {
  "/unoci": {
    target: "http://127.0.0.1:4181",
    changeOrigin: true,
    rewrite: (p: string) => p.replace(/^\/unoci/, ""),
  },
};

function serveSnapshotPlugin(): Plugin {
  const attach = (server: { middlewares: { use: Function } }) => {
    server.middlewares.use((req: any, res: any, next: any) => {
      const url = (req.url || "").split("?")[0];
      if (url !== "/gimp-warm.snap.gz") return next();
      if (!fs.existsSync(SNAP_PATH)) {
        res.statusCode = 404;
        res.end("snapshot not found");
        return;
      }
      const stat = fs.statSync(SNAP_PATH);
      res.setHeader("Content-Type", "application/octet-stream");
      res.setHeader("Content-Length", String(stat.size));
      res.setHeader("Cache-Control", "public, max-age=3600");
      res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
      res.setHeader("Cross-Origin-Embedder-Policy", "require-corp");
      if (req.method === "HEAD") {
        res.end();
        return;
      }
      fs.createReadStream(SNAP_PATH).pipe(res);
    });
  };
  return {
    name: "serve-gimp-snapshot",
    configureServer: attach,
    configurePreviewServer: attach,
  };
}

export default defineConfig({
  plugins: [serveSnapshotPlugin()],
  optimizeDeps: {
    exclude: [
      "unkernel",
      "unkernel/web",
      "@jitl/quickjs-ng-wasmfile-release-sync",
    ],
  },
  server: {
    headers: isolationHeaders,
    allowedHosts: true,
    proxy,
  },
  preview: {
    headers: isolationHeaders,
    allowedHosts: true,
    proxy,
  },
  build: {
    target: "es2022",
  },
});
