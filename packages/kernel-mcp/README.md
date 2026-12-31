# @commonplace-technologies/kernel-mcp

An [MCP](https://modelcontextprotocol.io) server for the Commonplace kernel, a
modeling kernel for architecture based on paper surfaces. It lets an AI agent
such as Claude build a scene by calling the kernel's verbs as tools, look at
what it made, check it, and save and export it.

```sh
npx @commonplace-technologies/kernel-mcp scene.json
```

The scene is a file. A file that does not exist yet opens as an empty scene and
is written on the first save.

## Add it to Claude

**Claude Code**, in the folder the scene should live in:

```sh
claude mcp add kernel -- npx -y @commonplace-technologies/kernel-mcp "$PWD/scene.json"
claude "Build a 6 by 4 meter pavilion with a curved roof that bends from flat sheet, then save it."
```

**Claude Desktop**, in `claude_desktop_config.json` (Settings, Developer, Edit Config):

```json
{
  "mcpServers": {
    "kernel": {
      "command": "npx",
      "args": ["-y", "@commonplace-technologies/kernel-mcp", "/absolute/path/to/scene.json"]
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
| `unite`, `subtract`, `intersect` | Booleans between two models: `model` becomes the result, `other` stays |
| `transform_model`, `transform_entities` | Move, turn and copy models; move, turn and scale faces, edges and corners |
| `mirror` | Reflect bodies across a plane, or add their mirror images |
| `fillet`, `patch`, `erase`, `mark_crease`, `fold`, `delete_model` | Round, fill, remove, crease and fold |
| `scene_summary`, `list_faces`, `list_edges`, `describe`, `pick`, `measure` | Find ids, read geometry, measure volume and area, check validity |
| `view` | A picture of the scene, so the agent can see what it built |
| `undo`, `redo`, `save`, `set_units` | History and the file |
| `export_scene`, `export_paper_pattern` | STEP, STL or OBJ; every face laid flat for cutting, as PDF or SVG |

A scene holds named models. A Boolean reads two of them and changes only
`model`, so the agent builds a cutter in a model of its own, subtracts it, and
deletes the cutter when it is done with it. Every edit is one step of an undo
history across all the models.

The tools speak the kernel's language. A tool that runs one kernel verb has
the verb's name, or a plain one for it (`erase`, `offset`, `fold`), and its
fields have the names of the verb's operands (`entityIds`, `hostFaceId`,
`firstRailEdgeId`); a test holds them to it.

Each edit commits a valid model or is refused, and the model is left as it
was. A refusal comes back as the kernel gives it: a `code` to branch on, a
`message` that says why, and a `kind` that says where the reason lies
(`operands`, `reference`, `geometry`, `loading` or `internal`). The agent
reads the reason and tries another way. Each edit answers with the ids of the
faces, edges and corners it made, what became of the faces it changed
(`became`), and the kernel's notices, each with its code, so the agent can
name what it just made in the next step. Every edit also takes
`dryRun: true`, which asks whether it would run and changes nothing.

Refusals the scene makes itself have codes of their own: `unknown-model`,
`model-exists`, `same-operand`, `nothing-to-undo`, `nothing-to-redo` and
`empty` (nothing to export).

Started with `--id-enums`, the server lists the ids that exist now as an
`enum` on every id field, and tells the client the tool list changed after
each edit, so a client that decodes against the schema can only name a face,
edge or vertex that exists. It is off by default, because the lists grow with
the scene.

Coordinates are `[x, y, z]` with Z up, in the scene's units: meters unless the
agent sets others. Exports are written beside the scene file, never outside
its folder.

Every tool and field, and the server's whole contract, are in
[MCP_TOOLS.md](https://github.com/commonplace-technologies/kernel/blob/main/docs/kernel/MCP_TOOLS.md) and
[MCP.md](https://github.com/commonplace-technologies/kernel/blob/main/docs/kernel/MCP.md).

## From the repository

To try a change before it is released, run the server from a clone:

```sh
git clone https://github.com/commonplace-technologies/kernel
cd kernel
npm ci
claude mcp add kernel -- npm --prefix "$PWD" run -s mcp -- "$HOME/scene.json"
```

## In your own host

The package also exports the server itself, for a host that carries the
messages its own way, such as a web page that runs the server in a worker and
sends the server's replies to an LLM API. The host says where saves and exports
go and how a picture becomes PNG bytes:

```js
import { deflateSync } from 'node:zlib';
import { loadKernel } from '@commonplace-technologies/kernel';
import { createServer, encodePng, Scene } from '@commonplace-technologies/kernel-mcp';

await loadKernel();
const scene = new Scene();
const server = createServer({
    scene,
    path: 'scene.json',
    editable: true,
    save: async () => { /* store JSON.stringify(scene.toFile()) */ },
    writeExport: async (asked, suffix, data) => { /* store data */ return asked ?? `scene.${suffix}`; },
    encodePng: async (raster) => encodePng(raster, (raw) => new Uint8Array(deflateSync(raw))),
});
const reply = await server.handle({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
```

The entry imports no Node module. In a browser, `encodePng` can draw the
raster on an `OffscreenCanvas` instead.

## Notes

- Nothing reaches the scene file until the agent calls `save`.
- The file is JSON: the models by name, each as the kernel's `saveModel`
  writes it, and the units. A single model saved by `saveModel` opens as the
  model `main`. A file written before models were named so (version 1, whose
  models are under `bodies`) still opens.
- The server runs on Node 20 or later and uses the kernel and STEP packages
  at its own version.
