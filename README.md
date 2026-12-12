# Commonplace kernel

[![CI](https://github.com/commonplace-technologies/kernel/actions/workflows/ci.yml/badge.svg)](https://github.com/commonplace-technologies/kernel/actions/workflows/ci.yml)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)
[![API reference](https://img.shields.io/badge/docs-API%20reference-informational)](https://commonplace-technologies.github.io/kernel/)

A modeling kernel for architecture based on paper surfaces: flat, ruled and
developable faces that can be cut from sheet and laid flat exactly. It is
written in TypeScript and runs in a browser or in Node, with no native code,
no WebAssembly and no server.

<p align="center"><img width="480" height="480" alt="A square sheet with its fold lines drawn, crumpled by the kernel one rigid fold at a time and then unfolded back to the same flat square" src="https://github.com/user-attachments/assets/e267208e-0d45-49f9-94b4-070c17080833" /></p>

It is two packages, and a server that lets an AI agent use them:

- `@commonplace-technologies/kernel` ([`src/kernel/`](src/kernel/README.md)):
  the model, the verbs that edit it, its history, the read side, display
  tessellation, save and load.
- `@commonplace-technologies/kernel-step`
  ([`src/kernel-step/`](src/kernel-step/README.md)): STEP reading and
  writing, an interop add-on. Import places manufactured parts bought from a
  catalog (fixtures, furniture) in a model for context; export sends parts to
  fabrication.
- `@commonplace-technologies/kernel-mcp`
  ([`src/kernel-mcp/`](src/kernel-mcp/README.md)): an MCP server, so an
  agent such as Claude can build a model with the kernel's verbs, look at
  it, check it, and export it as STEP, STL, OBJ or a flat paper pattern.

## Where to start

- [The developer guides and API reference](https://commonplace-technologies.github.io/kernel/): every
  function, type and refusal code the two packages export, with the
  guides alongside. Start with
  [Build your own modeler](https://commonplace-technologies.github.io/kernel/documents/Build_your_own_modeler.html).
- [How the kernel works, in plain language](https://commonplace-technologies.github.io/kernel/documents/How_the_kernel_works,_in_plain_language.html):
  what it is and what it is for, with no code. Start here if you will not
  program against it.
- [Build models with an AI agent](https://commonplace-technologies.github.io/kernel/documents/Build_models_with_an_AI_agent.html):
  connect Claude or another agent to the kernel and describe the model you
  want.
- [Testbed](https://commonplace-technologies.github.io/kernel/testbed/):
  try it in your browser. The testbed runs a script against both packages
  and draws the result, with flat patterns beside the model.
  The guides, reference and testbed count visits with Cloudflare Web
  Analytics, which sets no cookies, stores nothing in your browser and
  does not follow you between visits or other sites. It sees the page you
  opened, the site that linked you there, and your browser and country.
- [`src/kernel/README.md`](src/kernel/README.md): what the kernel is and is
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
- [`test-models/corpus/`](test-models/corpus/README.md): the public CAD
  models the kernel is run against every night, and the record each run
  is held to.
- [`REFERENCES.md`](REFERENCES.md): the published work the kernel builds
  on, and [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md): the code,
  packages, standards and test data it uses that others made.

## Status

Released as 0.1, and experimental: names and signatures can change
between releases. On npm as
[`@commonplace-technologies/kernel`](https://www.npmjs.com/package/@commonplace-technologies/kernel),
with interop add-ons for STEP
([`kernel-step`](https://www.npmjs.com/package/@commonplace-technologies/kernel-step)),
IFC ([`kernel-ifc`](https://www.npmjs.com/package/@commonplace-technologies/kernel-ifc)),
FOLD ([`kernel-fold`](https://www.npmjs.com/package/@commonplace-technologies/kernel-fold)),
STL ([`kernel-stl`](https://www.npmjs.com/package/@commonplace-technologies/kernel-stl))
and DXF ([`kernel-dxf`](https://www.npmjs.com/package/@commonplace-technologies/kernel-dxf)),
and an MCP server for AI agents
([`kernel-mcp`](https://www.npmjs.com/package/@commonplace-technologies/kernel-mcp)).
A new version of all seven is released each Friday: see
[`docs/RELEASING.md`](docs/RELEASING.md).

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
