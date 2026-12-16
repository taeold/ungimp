# ungimp

Unofficial demo running unmodified GIMP 2.10.38 ARM64 Linux binaries (with selected optional plugins omitted for size) locally in the browser via [unoci](https://unoci.dev) and [unkernel](https://github.com/pithings/unkernel), with Code Mode [WebMCP](https://github.com/webmachinelearning/webmcp) support backed by QuickJS-ng WASM.

Live demo: https://ungimp.unoci.dev

Not affiliated with, endorsed by, or sponsored by the GIMP project or the GNOME Foundation. For the official GIMP release, visit https://www.gimp.org/.

## WebMCP (Code Mode)

Exposes 4 tools on `document.modelContext` (`inspect`, `search_pdb`, `validate`, `run`) over GIMP 2.10's 1,075 installed PDB procedures.

`https://ungimp.unoci.dev` includes a Chrome WebMCP Origin Trial token, so Chrome 149+ exposes `document.modelContext` automatically without needing `--enable-features=WebMCP`.

**Via `chrome-devtools` CLI (zero WebMCP flags needed):**
```bash
npx -y -p chrome-devtools-mcp chrome-devtools start
```

**Via `chrome-devtools-mcp` MCP server:**
```json
{
  "mcpServers": {
    "chrome-devtools": {
      "command": "npx",
      "args": [
        "-y",
        "chrome-devtools-mcp@latest",
        "--categoryExperimentalWebmcp"
      ]
    }
  }
}
```

## Licenses

Licensed under GNU GPL-3.0-or-later ([LICENSE](./LICENSE)). See [public/licenses.txt](./public/licenses.txt) for third-party notices and corresponding source links (GIMP 2.10.38, `unkernel`, Alpine 3.21, and `quickjs-ng`).
