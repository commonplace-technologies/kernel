# @commonplace-technologies/kernel-mcp

An [MCP](https://modelcontextprotocol.io) server for the Commonplace kernel, a
modeling kernel for architecture based on paper surfaces. It lets an AI agent
such as Claude build a model by calling the kernel's verbs as tools, look at
what it made, check it, and save and export it.

```sh
npx @commonplace-technologies/kernel-mcp model.json
```

The model is a file. A file that does not exist yet opens as an empty model and
is written on the first save.

## Add it to Claude

**Claude Code**, in the folder the model should live in:

```sh
claude mcp add kernel -- npx -y @commonplace-technologies/kernel-mcp "$PWD/model.json"
claude "Build a 6 by 4 meter pavilion with a curved roof that bends from flat sheet, then save it."
```

**Claude Desktop**, in `claude_desktop_config.json` (Settings, Developer, Edit Config):

```json
{
  "mcpServers": {
    "kernel": {
      "command": "npx",
      "args": ["-y", "@commonplace-technologies/kernel-mcp", "/absolute/path/to/model.json"]
    }
  }
}
```

Any other MCP host that starts a server as a process works the same way. Add
`--read-only` after the file to let the agent read, look and export, but not
edit.

## What the agent can do

| Tools | What for |
|---|---|
| `make_box`, `make_cylinder`, `draw_line`, `draw_rectangle`, `draw_circle`, `draw_arc`, `draw_curve` | Make solids, profiles, paths and rails |
| `offset` | Push and pull faces, give sheets a thickness, inset outlines |
| `revolve`, `loft`, `sweep`, `skin`, `develop` | Solids and surfaces from profiles; ruled and developable sheets |
| `combine` | Unite, subtract and intersect two bodies |
| `transform_body`, `transform_entities` | Move, turn and copy bodies; move, turn and scale faces, edges and corners |
| `fillet`, `patch`, `erase`, `mark_crease`, `fold`, `delete_body` | Round, fill, remove, crease and fold |
| `model_summary`, `list_faces`, `list_edges`, `describe`, `pick`, `measure` | Find ids, read geometry, measure volume and area, check validity |
| `view` | A picture of the model, so the agent can see what it built |
| `undo`, `redo`, `save`, `set_units` | History and the file |
| `export_model`, `export_paper_pattern` | STEP, STL or OBJ; every face laid flat for cutting, as PDF or SVG |

A model holds named bodies. The Booleans combine two of them, so the agent
builds a cutter in a body of its own and subtracts it. Every edit is one step
of an undo history across all the bodies.

Each edit commits a valid model or is refused with a code and a sentence that
says why, and the model is left as it was. The agent reads the reason and tries
another way. Each edit answers with the ids of the faces, edges and corners it
made, so the agent can name what it just made in the next step.

Coordinates are `[x, y, z]` with Z up, in the model's units: meters unless the
agent sets others. Exports are written beside the model file, never outside
its folder.

## From the repository

To try a change before it is released, run the server from a clone:

```sh
git clone https://github.com/commonplace-technologies/kernel
cd kernel
npm ci
claude mcp add kernel -- npm --prefix "$PWD" run -s mcp -- "$HOME/model.json"
```

## In your own host

The package also exports the server itself, for a host that carries the
messages its own way, such as a web page that runs the server in a worker and
sends the model's replies to an LLM API. The host says where saves and exports
go and how a picture becomes PNG bytes:

```js
import { deflateSync } from 'node:zlib';
import { loadKernel } from '@commonplace-technologies/kernel';
import { createServer, encodePng, Model } from '@commonplace-technologies/kernel-mcp';

await loadKernel();
const model = new Model();
const server = createServer({
    model,
    path: 'model.json',
    editable: true,
    save: async () => { /* store JSON.stringify(model.toFile()) */ },
    writeExport: async (asked, suffix, data) => { /* store data */ return asked ?? `model.${suffix}`; },
    encodePng: async (raster) => encodePng(raster, (raw) => new Uint8Array(deflateSync(raw))),
});
const reply = await server.handle({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
```

The entry imports no Node module. In a browser, `encodePng` can draw the
raster on an `OffscreenCanvas` instead.

## Notes

- Nothing reaches the model file until the agent calls `save`.
- The file is JSON: the bodies by name, each a kernel mesh document
  (`saveMesh`), and the units. A single mesh document saved by `saveMesh`
  opens as the body `main`.
- The server runs on Node 20 or later and uses the kernel and STEP packages
  at its own version.
