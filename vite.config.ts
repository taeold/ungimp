import { defineConfig } from "vite";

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

export default defineConfig({
  optimizeDeps: {
    exclude: ["unkernel", "unkernel/web"],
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
