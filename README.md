# Commonplace kernel

[![CI](https://github.com/commonplace-technologies/kernel/actions/workflows/ci.yml/badge.svg)](https://github.com/commonplace-technologies/kernel/actions/workflows/ci.yml)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)
[![API reference](https://img.shields.io/badge/docs-API%20reference-informational)](https://commonplace-technologies.github.io/kernel/)

A modeling kernel for architecture based on paper surfaces: flat, ruled and
developable faces that can be cut from sheet and laid flat exactly. It is
written in TypeScript and runs in a browser or in Node, with no native code,
no WebAssembly and no server.

<p align="center"><img width="480" height="480" alt="A square sheet with its fold lines drawn, crumpled by the kernel one rigid fold at a time and then unfolded back to the same flat square" src="https://github.com/user-attachments/assets/e267208e-0d45-49f9-94b4-070c17080833" /></p>

It is a core package, five interop add-ons that read and write other
formats, an add-on for road and rail alignments, and a server that lets
an AI agent use them:

- `@commonplace-technologies/kernel` ([`packages/kernel/src/kernel/`](packages/kernel/README.md)):
  the model, the verbs that edit it, its history, the read side, display
  tessellation, save and load, flat paper patterns, and drawn views of a
  model with hidden lines removed, as SVG or PDF.
- Five interop add-ons. The STEP, IFC and STL readers can run on a web
  worker so the page stays live, report their progress, hand over each
  body as it is built, and be canceled.
  - `@commonplace-technologies/kernel-step`
    ([`packages/kernel-step/src/`](packages/kernel-step/README.md)): STEP reading and
    writing. Import places manufactured parts bought from a catalog
    (fixtures, furniture) in a model for context; export sends parts to
    fabrication.
  - `@commonplace-technologies/kernel-ifc`
    ([`packages/kernel-ifc/src/`](packages/kernel-ifc/README.md)): IFC import. Brings a
    building model from other tools in as context, with its walls, slabs,
    columns and openings as exact solids.
  - `@commonplace-technologies/kernel-fold`
    ([`packages/kernel-fold/src/`](packages/kernel-fold/README.md)): FOLD import and
    export, the format origami software uses for crease patterns and
    folded states.
  - `@commonplace-technologies/kernel-stl`
    ([`packages/kernel-stl/src/`](packages/kernel-stl/README.md)): STL import and
    export. Import recovers the planes, cylinders, cones, spheres and tori
    a triangle mesh came from, and keeps the triangles where no surface
    fits. `paperFit` turns a scanned or sculpted mesh into few
    flat, cylindrical and conical pieces within a gap of it, joined by
    glued seams, ready to lay flat, and reports how far the result stands
    from the mesh.
  - `@commonplace-technologies/kernel-dxf`
    ([`packages/kernel-dxf/src/`](packages/kernel-dxf/README.md)): DXF import and
    export for flat drawings. A paper pattern or a drawn view goes to a
    laser cutter or CNC router with its true arcs, ellipses and splines;
    a drawing read in becomes faces to push into solids.
  - `@commonplace-technologies/kernel-3dm`
    ([`packages/kernel-3dm/src/`](packages/kernel-3dm/README.md)): Rhino
    `.3dm` import and export, on exact NURBS surfaces and curves, through
    McNeel's rhino3dm.
  - `@commonplace-technologies/kernel-3mf`
    ([`packages/kernel-3mf/src/`](packages/kernel-3mf/README.md)): 3MF
    export for 3D printing, each model a named part, with its unit and
    face colors.
  - `@commonplace-technologies/kernel-gltf`
    ([`packages/kernel-gltf/src/`](packages/kernel-gltf/README.md)): glTF
    export (`.glb`) for the web, AR and renderers, in meters with Y up,
    with smooth normals and face colors as materials.
  - `@commonplace-technologies/kernel-obj`
    ([`packages/kernel-obj/src/`](packages/kernel-obj/README.md)): OBJ
    export for viewers, renderers and the web, one group per face, with
    smooth normals and face colors as materials.
  - `@commonplace-technologies/kernel-cityjson`
    ([`packages/kernel-cityjson/src/`](packages/kernel-cityjson/README.md)): CityJSON
    import. A city's buildings and terrain come in as site context, each
    body placed exactly however far it stands from the map's origin.

  Each add-on has a "What to expect" page that says, in plain terms, what
  it reads and writes, what it changes or refuses, and how it is tested:
  [STEP](packages/kernel-step/EXPECTATIONS.md),
  [IFC](packages/kernel-ifc/EXPECTATIONS.md),
  [FOLD](packages/kernel-fold/EXPECTATIONS.md),
  [STL](packages/kernel-stl/EXPECTATIONS.md),
  [DXF](packages/kernel-dxf/EXPECTATIONS.md),
  [3DM](packages/kernel-3dm/EXPECTATIONS.md),
  [3MF](packages/kernel-3mf/EXPECTATIONS.md),
  [glTF](packages/kernel-gltf/EXPECTATIONS.md),
  [OBJ](packages/kernel-obj/EXPECTATIONS.md) and
  [CityJSON](packages/kernel-cityjson/EXPECTATIONS.md).
- `@commonplace-technologies/kernel-civil`
  ([`packages/kernel-civil/src/`](packages/kernel-civil/README.md)): road, rail and
  path alignments as IFC 4.3 states them (straights, arcs and transition
  curves, the vertical profile and cant), evaluated exactly, so a building
  can be designed against its site. It reads LandXML terrain surfaces,
  alignments and survey points
  ([what to expect](packages/kernel-civil/EXPECTATIONS.md)).
- `@commonplace-technologies/kernel-mcp`
  ([`packages/kernel-mcp/src/`](packages/kernel-mcp/README.md)): an MCP server, so an
  agent such as Claude can build a model with the kernel's verbs, look at
  it, check it, and export it as STEP, STL, OBJ or a flat paper pattern.
  It runs from the command line, or as a library inside another host,
  such as a web page.

## Where to start

- [The developer guides and API reference](https://commonplace-technologies.github.io/kernel/): every
  function, type and refusal code the packages export, with the
  guides alongside. Start with
  [Build your own modeler](https://commonplace-technologies.github.io/kernel/documents/Build_your_own_modeler.html).
- [How the kernel works, in plain language](https://commonplace-technologies.github.io/kernel/documents/How_the_kernel_works,_in_plain_language.html):
  what it is and what it is for, with no code. Start here if you will not
  program against it.
- [Build models with an AI agent](https://commonplace-technologies.github.io/kernel/documents/Build_models_with_an_AI_agent.html):
  connect Claude or another agent to the kernel and describe the model you
  want.
- [Testbed](https://commonplace-technologies.github.io/kernel/testbed/):
  try it in your browser. The testbed runs a script against the packages
  and draws the result, with flat patterns beside the model.
- [Kernel chat](https://commonplace-technologies.github.io/kernel-chat/):
  build a model by talking to Claude or another model, with a 3D view
  beside the chat. It runs `kernel-mcp` in your browser; you bring your
  own API key, which stays in your browser and goes only to the model's
  provider.
- [`packages/kernel/README.md`](packages/kernel/README.md): what the kernel is and is
  not, and a first edit.
- [`examples/kernel/`](examples/kernel/README.md): runnable scripts and a
  testbed.
- [`docs/KERNEL_ARCHITECTURE.md`](docs/KERNEL_ARCHITECTURE.md): how the
  packages are laid out and how an edit moves through them.
- [`docs/decisions/`](docs/decisions/README.md): the decision records
  behind the design, such as why faces are paper surfaces, why Booleans
  are exact or refused, and why there are no general blends.
- [`docs/limitations/`](docs/limitations/README.md): what is known not to
  work, each entry with the regression test that pins it.
- [`docs/TESTING_NUMBERS.md`](docs/TESTING_NUMBERS.md): how the kernel is
  tested, in numbers: coverage, planted faults and fuzzing, the weak ones
  included.
- [`test-models/corpus/`](test-models/corpus/README.md): the public CAD
  models the kernel is run against every night, and the record each run
  is held to.
- [`REFERENCES.md`](REFERENCES.md): the published work the kernel builds
  on, and [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md): the code,
  packages, standards and test data it uses that others made.

## Status

Released as 0.2. From 0.3.0 about a hundred names are stable, with the
promise in [Stable and experimental names](docs/kernel/STABILITY.md);
every other name is experimental and can change between releases. On npm as
[`@commonplace-technologies/kernel`](https://www.npmjs.com/package/@commonplace-technologies/kernel),
with interop add-ons for STEP
([`kernel-step`](https://www.npmjs.com/package/@commonplace-technologies/kernel-step)),
IFC ([`kernel-ifc`](https://www.npmjs.com/package/@commonplace-technologies/kernel-ifc)),
FOLD ([`kernel-fold`](https://www.npmjs.com/package/@commonplace-technologies/kernel-fold)),
STL ([`kernel-stl`](https://www.npmjs.com/package/@commonplace-technologies/kernel-stl)),
DXF ([`kernel-dxf`](https://www.npmjs.com/package/@commonplace-technologies/kernel-dxf)),
Rhino 3DM ([`kernel-3dm`](https://www.npmjs.com/package/@commonplace-technologies/kernel-3dm)),
3MF ([`kernel-3mf`](https://www.npmjs.com/package/@commonplace-technologies/kernel-3mf)),
glTF ([`kernel-gltf`](https://www.npmjs.com/package/@commonplace-technologies/kernel-gltf)),
and OBJ ([`kernel-obj`](https://www.npmjs.com/package/@commonplace-technologies/kernel-obj)),
an add-on for road and rail alignments
([`kernel-civil`](https://www.npmjs.com/package/@commonplace-technologies/kernel-civil)),
an add-on that reads CityJSON city models as site context
([`kernel-cityjson`](https://www.npmjs.com/package/@commonplace-technologies/kernel-cityjson)),
and an MCP server for AI agents
([`kernel-mcp`](https://www.npmjs.com/package/@commonplace-technologies/kernel-mcp)).
A new version of all thirteen is released each Friday: see
[`docs/RELEASING.md`](docs/RELEASING.md).

The guides, reference and testbed count visits with Cloudflare Web
Analytics, which sets no cookies, stores nothing in your browser and does
not follow you between visits or other sites. It sees the page you opened,
the site that linked you there, and your browser and country.

Licensed under the Apache License, Version 2.0: see [`LICENSE`](LICENSE).

## Build and test

Node 20 or later.

```sh
npm ci
npm run check:kernel-package   # the package boundary and every package's type check
npm run build:kernel           # dist-kernel/ and one dist-kernel-<name>/ per add-on
npm run test:kernel-package    # the built packages, used as a consumer uses them
npm test                       # the kernel's tests
```

`manifold-3d` in `devDependencies` is a test oracle only: some tests check
a solid's volume against it. No package depends on it, and none
ships WebAssembly.

`npm run example:kernel`, `npm run example:kernel:step` and
`npm run testbed:kernel` run the examples.

Development before publication was private; the history here starts at
publication.
The kernel was built with the help of agentic coding tools, under a test
discipline you can read in the tree: every verb either commits a model the
validator accepts or refuses with a code, and every known limitation is
pinned by a test.
