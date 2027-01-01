# The Commonplace kernel, for developers

A modeling kernel for architecture based on paper surfaces: flat, ruled and
developable faces that can be cut from sheet and laid flat exactly. It is
thirteen packages, written in TypeScript, that run in a browser or in Node
with no native code and no server:

- `@commonplace-technologies/kernel`: the model, the verbs that edit it,
  its history, the read side, display tessellation, save and load, paper
  patterns and drawn views.
- Ten interop add-ons, each optional:
  `@commonplace-technologies/kernel-step` (STEP: import places
  manufactured parts, such as fixtures and furniture modeled elsewhere, in
  a model for context; export sends parts to fabrication),
  `@commonplace-technologies/kernel-ifc` (IFC import: a building model
  from other tools, as context), `@commonplace-technologies/kernel-fold`
  (FOLD crease patterns and folded states),
  `@commonplace-technologies/kernel-stl` (STL, with the surfaces a
  triangle mesh came from recovered, and `paperFit` from a mesh to paper
  pieces), `@commonplace-technologies/kernel-dxf` (DXF flat drawings,
  in and out), `@commonplace-technologies/kernel-3dm` (Rhino `.3dm`,
  in and out), `@commonplace-technologies/kernel-3mf` (3MF out, for
  3D printing), `@commonplace-technologies/kernel-gltf` (glTF out, for
  the web, AR and renderers), `@commonplace-technologies/kernel-obj`
  (OBJ out, for viewers and renderers) and `@commonplace-technologies/kernel-cityjson`
  (CityJSON import: a city's buildings and terrain, as site context).
- `@commonplace-technologies/kernel-civil`: road, rail and path
  alignments, evaluated exactly.
- `@commonplace-technologies/kernel-mcp`: an MCP server that lets an AI
  agent build models with the same verbs: see
  [Build models with an AI agent](AI_AGENTS.md).

```sh
npm install @commonplace-technologies/kernel
npm install @commonplace-technologies/kernel-step   # STEP interop, optional
```

To run the examples, which import the packages by name, clone the
repository:

```sh
git clone https://github.com/commonplace-technologies/kernel
cd kernel
npm ci
npm run example:kernel        # a curved panel, laid flat
npm run example:kernel:step   # STEP interop
```

These pages are for someone building their own modeler, a viewer, a
fabrication tool or a script on the kernel. For what the kernel is and how
it works without the code, read [How the kernel works, in plain
language](HOW_IT_WORKS.md). From 0.3.0 about a hundred names are stable,
with the promise in [Stable and experimental names](STABILITY.md); every
other name is experimental and can change between releases.

## Guides

| Page | What it covers |
|---|---|
| [How the kernel works, in plain language](HOW_IT_WORKS.md) | What the kernel is, paper surfaces, what it promises and what it is not, with no code. For readers who will not program against it. |
| [Build models with an AI agent](AI_AGENTS.md) | Let an agent such as Claude build, check and export a model from a description, through the kernel's MCP server. No code. |
| [The MCP server, in detail](MCP.md) | The server's contract: protocol, scene and history, replies, refusals, ids as enums, exports, and embedding it in a host. |
| [MCP server: every tool](MCP_TOOLS.md) | Every tool, resource and prompt, with every field: type, default and meaning. Written from the server. |
| [Build your own modeler](BUILD_A_MODELER.md) | The loop a modeler runs: load, draw, display, pick, edit, undo, save. Start here. |
| [Verbs, by example](VERBS.md) | One working snippet per verb family: drawing, pushing a face, the offset modes, revolve, loft, sweep, skin, fillet, erase and patch, the Booleans. |
| [Paper surfaces](PAPER.md) | Developable faces made exactly, laid flat with nothing approximated, thickened and cut; creases, folding, nets, and paper models to print. |
| [Reading the model](QUERY.md) | `query`: faces, edges and vertices by id, surface and curve evaluation, neighbors, picking. |
| [Sections](SECTION.md) | `section`: models cut by a plane, for plans and section drawings: the areas to fill with their holes and exact areas, the faces each outline runs along, lines across open sheets, a strip to keep. |
| [Views](VIEW.md) | `view`: the lines and faces seen from a direction, for drawings: each piece of each edge and silhouette, visible or hidden, with its depth; where each face shows and where its label fits; a cut with its section, a far limit, a strip to keep. |
| [Refusals and `canRun`](REFUSALS.md) | Each verb's refusal codes as a typed union, `refusalCodes`, and `canRun`: whether a verb accepts its operands, before anything is built. |
| [Dry runs](DRY_RUN.md) | `{ dryRun: true }` on every verb: the commit's answer and the frame of the model it would leave, with nothing kept. The preview path. |
| [Move, rotate and scale](TRANSFORM.md) | `planTransform` and `transformEntities`: transforming corners, edges and faces with a live preview, which ids survive a weld or a split, and the refusal codes. |
| [Erase](ERASE.md) | `erase`: deleting vertices, edges and faces, what each kind of id takes with it, and which ids survive. |
| [Moving from 0.1 to 0.2](MIGRATING_0.2.md) | Every name 0.2.0 removes or renames with what to use instead, the `Model` that replaces the mesh, and a small 0.1 host ported. |
| [Stable and experimental names](STABILITY.md) | Which names are stable from 0.3.0, what “stable” promises, and the parts of them that are still experimental. |
| [Save and load](SAVE_AND_LOAD.md) | `saveModel` / `loadModel`, the format version, and what stays stable across a save. |
| [Loading, host hooks and tolerances](LOADING.md) | The lane-free `./core` entry, loading each capability when it is first needed, the refusal and fallback hooks, and the tolerances a host reads and tunes. |
| [Security](SECURITY.md) | How to report a vulnerability, what the kernel does with untrusted input, and which versions are supported. |

## What to expect from each file format

Each interop add-on has a page that says, in plain terms, what it reads
and writes, what it changes or refuses, how it is tested, and the numbers
from its test corpus today:
[STEP](https://github.com/commonplace-technologies/kernel/blob/main/src/kernel-step/EXPECTATIONS.md),
[IFC](https://github.com/commonplace-technologies/kernel/blob/main/src/kernel-ifc/EXPECTATIONS.md),
[FOLD](https://github.com/commonplace-technologies/kernel/blob/main/src/kernel-fold/EXPECTATIONS.md),
[STL](https://github.com/commonplace-technologies/kernel/blob/main/src/kernel-stl/EXPECTATIONS.md),
[DXF](https://github.com/commonplace-technologies/kernel/blob/main/src/kernel-dxf/EXPECTATIONS.md),
[3DM](https://github.com/commonplace-technologies/kernel/blob/main/packages/kernel-3dm/EXPECTATIONS.md),
[3MF](https://github.com/commonplace-technologies/kernel/blob/main/packages/kernel-3mf/EXPECTATIONS.md),
[glTF](https://github.com/commonplace-technologies/kernel/blob/main/packages/kernel-gltf/EXPECTATIONS.md),
[OBJ](https://github.com/commonplace-technologies/kernel/blob/main/packages/kernel-obj/EXPECTATIONS.md),
[LandXML](https://github.com/commonplace-technologies/kernel/blob/main/packages/kernel-civil/EXPECTATIONS.md) and
[CityJSON](https://github.com/commonplace-technologies/kernel/blob/main/packages/kernel-cityjson/EXPECTATIONS.md).

The package README (`packages/kernel/README.md`) has a first edit in a dozen
lines. `examples/kernel/` has runnable scripts and a testbed
(`npm run testbed:kernel`).

## The API reference

```sh
npm run docs:api:kernel
```

writes the generated reference for all thirteen packages to
`docs/api/kernel-reference/` (open its `index.html`). It is built from the
packages' own entries (`packages/kernel/src/kernel/index.ts`, `packages/kernel-step/src/index.ts`
and the rest) and their doc comments, so it lists exactly what a package
user can import.

## Where the kernel stops

The kernel holds geometry and the rules it keeps. Everything about a user
at a screen belongs to the host:

- **Input and intent.** Snapping, guides, typed lengths, tool states,
  selection. The kernel answers geometric questions (the face a ray meets,
  the edge nearest a ray, the point of a surface at `(u, v)`); a host
  decides what the cursor means. The host's own cursor
  logic is not part of these packages.
- **Scenes.** Groups, components, instances and their placements. A
  kernel model is one frame of its own; a host that places it
  transforms rays in and points out.
- **Rendering.** The kernel hands out triangles and polylines with ids; a
  host draws them with whatever it likes (three.js, WebGPU, SVG).
- **Documents.** File naming, storage, sharing and app settings.
  [Save and load](SAVE_AND_LOAD.md) gives a host one model as JSON to store
  as it likes.

## Guarantees a host can lean on

- A verb either commits a model the validator accepts, or refuses with a
  code and a sentence and leaves the model exactly as it was.
- Every committed verb is one undoable step.
- Ids are the kernel's own, survive save and load, and name the same
  entity until an edit splits or erases it.
- Reads never throw: an unknown id or an unanswerable question comes back
  as `null` or `'unknown'`.
- Curved faces and edges are exact. Triangles and polylines are for
  drawing; measurement, picking and unfolding read the surfaces themselves.

The repository's limitations index (`npm run limitations`) lists what is
known not to work, each entry with a regression test.
