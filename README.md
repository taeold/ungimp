# ungimp

Run desktop GIMP 2.10 in your browser via [unoci](https://unoci.dev) and [unkernel](https://github.com/pithings/unkernel), with Code Mode [WebMCP](https://github.com/webmachinelearning/webmcp) support.

Live demo: [ungimp.unoci.dev](https://ungimp.unoci.dev)

> Not affiliated with, endorsed by, or sponsored by the GIMP project or the GNOME Foundation. For the official GIMP release, visit https://www.gimp.org/.

## WebMCP

Exposes 4 tools on `document.modelContext` (`inspect`, `search_pdb`, `validate`, `run`) backed by a QuickJS-ng WASM sandbox and GIMP 2.10's 1,075 PDB procedures.

**`chrome-devtools` CLI:**

```bash
npx -y -p chrome-devtools-mcp chrome-devtools start
```

**`chrome-devtools-mcp` MCP server:**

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

## License

GPL-3.0-or-later ([LICENSE](./LICENSE)). See [public/licenses.txt](./public/licenses.txt) for third-party notices and source links.
