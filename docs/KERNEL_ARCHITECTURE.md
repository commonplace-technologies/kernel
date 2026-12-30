# Kernel architecture

How the kernel package is laid out and how an edit moves through it. This is
the map; what the kernel represents and promises (the face kinds, what
"exact" means, the tolerance model, the Boolean engines) is in
the guides in `docs/kernel/`, and why
the package exists is in [ADR-132](decisions/132-kernel-first-release.md).
The decisions behind the design are in [`docs/decisions/`](decisions/README.md).

## Twelve packages, one folder each

The kernel is developed in this repository. Each package is a folder under
`packages/`: its sources in `src/`, its manifest `package.json`. A member
imports only members of its own package and the npm packages its manifest
names; the packages beside the kernel import it by name.

| Package | Entry | Members | Runs with |
|---|---|---|---|
| `@commonplace-technologies/kernel` | `packages/kernel/src/kernel/index.ts` | `packages/kernel/src` | `earcut`, `zod`; its vectors and matrices are its own (`packages/kernel/src/core/math/linear`, ported from three.js); `three` only as an optional peer for the `./three` adapter entry; no WebAssembly or native code |
| `@commonplace-technologies/kernel-step` | `packages/kernel-step/src/index.ts` | `packages/kernel-step/src`; the import code it shares with the other readers is the kernel's | the kernel package (peer), `earcut` |
| `@commonplace-technologies/kernel-ifc` | `packages/kernel-ifc/src/index.ts` | `packages/kernel-ifc/src` | the kernel package (peer), `earcut` |
| `@commonplace-technologies/kernel-fold` | `packages/kernel-fold/src/index.ts` | `packages/kernel-fold/src` | the kernel package (peer), `earcut` |
| `@commonplace-technologies/kernel-stl` | `packages/kernel-stl/src/index.ts` | `packages/kernel-stl/src` | the kernel package (peer), `earcut` |
| `@commonplace-technologies/kernel-dxf` | `packages/kernel-dxf/src/index.ts` | `packages/kernel-dxf/src` | the kernel package (peer) |
| `@commonplace-technologies/kernel-3dm` | `packages/kernel-3dm/src/index.ts` | `packages/kernel-3dm/src` | the kernel package (peer), `rhino3dm` |
| `@commonplace-technologies/kernel-3mf` | `packages/kernel-3mf/src/index.ts` | `packages/kernel-3mf/src` | the kernel package (peer) |
| `@commonplace-technologies/kernel-gltf` | `packages/kernel-gltf/src/index.ts` | `packages/kernel-gltf/src` | the kernel package (peer) |
| `@commonplace-technologies/kernel-obj` | `packages/kernel-obj/src/index.ts` | `packages/kernel-obj/src` | the kernel package (peer) |
| `@commonplace-technologies/kernel-civil` | `packages/kernel-civil/src/index.ts` | its entry, over `packages/kernel/src/core/civil` in the kernel package | the kernel package (peer) |
| `@commonplace-technologies/kernel-cityjson` | `packages/kernel-cityjson/src/index.ts` | `packages/kernel-cityjson/src` | the kernel package (peer) |
| `@commonplace-technologies/kernel-mcp` | `packages/kernel-mcp/src/index.ts` | `packages/kernel-mcp/src` | the kernel, STEP, STL and OBJ packages, `zod` |

`node scripts/kernel/packages.mjs --report` prints the current member
counts and any import that leaves a package. An add-on never bundles a
kernel file: its build sends each import of one to the kernel package, so a
body `readStep` or `readIfc` returns is the kernel's own `HalfEdgeMesh`
class.

The names the packages export are declared in one file each: the
kernel's under `packages/kernel/src/core` (`kernelApi.ts` and the rest),
each other package's in its own `src` (`stepApi.ts`, `ifcApi.ts`,
`foldApi.ts`, `stlApi.ts`, `dxfApi.ts`). Everything else in a member file
is internal, whatever it exports.

## What is in the kernel package

| Directory | What it holds |
|---|---|
| `packages/kernel/src/core/half-edge` | The mesh (`HalfEdgeMesh`: vertices, half-edges, faces, loops, the stored vertex ring), the surface and curve definitions a face and an edge carry, the Euler operators, the builders of each face kind, the imprint of one solid on another, the validator and its rules, tessellation, mass properties |
| `packages/kernel/src/core/math` | Curve and surface evaluation (NURBS, Bézier, rail pairs), the face-face and curve-face intersection solvers, exact sign predicates, the named tolerances (`math/tolerances/`) |
| `packages/kernel/src/core/bsp` | The Booleans: the exact classify-and-select engine (`ExactBoolean.ts`), the BSP engine behind it (`MeshBoolean.ts`) and the re-fit that puts its cut faces back on their surfaces |
| `packages/kernel/src/core/arrangement` | The planar arrangement that turns drawn lines and curves on a face into faces |
| `packages/kernel/src/core/folding` | Creases, bend panels and the rigid fold solver |
| `packages/kernel/src/core/solve` | The least-norm numerics the fold solvers share: the sparse normal solve (minimum degree ordering, sparse Cholesky factor), least-norm Newton-Raphson and projection steps over sparse rows, and the dense rank that counts degrees of freedom |
| `packages/kernel/src/core/civil` | Road and rail alignments: horizontal layouts, vertical profiles and cant, as IFC 4.3 states them |
| `packages/kernel/src/core/spatial` | The spatial index |
| `packages/kernel/src/core/analysis` | Developability, curvature, ruling classification, unfolding and flat patterns |
| `packages/kernel/src/core/verbs` | One file per verb: the edit as a function of a context and parameters |
| `packages/kernel/src/core/commands` | The edit step: commands, the passes that follow one, the postcondition gate, and `MeshHistory` |
| `packages/kernel/src/core/controller`, `packages/kernel/src/core/scene` (a few files each) | The bodies of the draw, erase, merge and Offset verbs, which predate the verbs and keep their older homes |

Not in the kernel package: a host's scene graph and component hierarchy,
its tools, snapping, rendering and storage, and every file format, each of
which is an add-on. A host's own command manager and the package's
`MeshHistory` can be two hosts of the same edit step.

## An edit, end to end

```
verb(ctx, params)
  load      the lazy parts the verb needs
  check     the operands; a bad one is a refusal, not a throw
  execute   one command on ctx.commandManager
              beginMeshStep    baseline for the gate, state of derived geometry
              command.execute  the mutation
              finishMeshStep   shell orientation, derived geometry follows, curves reconciled
              gateMeshStep     the validator on the result; a new violation undoes the step
  imprint   where the verb asks, what it made is imprinted on what it touches
  result    { ok, value, created, removed, notices } or { ok: false, error: { code, message } }
```

- **The context.** A verb's subject is a `Model`, which carries its mesh
  and its `MeshHistory`. A verb reads the mesh it edits and the history it
  commits to from the model, and nothing else: no scene, no selection, no
  global.
- **One command per verb.** A mesh verb's whole change is one closure run as
  one `SnapshotCommand`, so one undo takes back one verb.
- **The step is shared.** `packages/kernel/src/core/commands/MeshStep.ts` holds the three
  functions around a command. `MeshHistory` calls them back to back; a
  host's own command manager can call the same three around its own
  concerns, and then commits a step the same way `MeshHistory` does.
- **The gate.** After the passes, the validator runs on the result. A step
  that introduces a violation the mesh did not already have is undone and
  reported as a refusal. `setMeshPostconditionGate(true)` turns it on in a
  host; it compares against a baseline so that a mesh that arrived invalid
  can still be edited.
- **The result.** A refusal is a value: `error.code` is from a maintained
  list and `error.message` is a sentence. `created` and `removed` are the
  entity ids the step added and took away.

`packages/kernel/src/core/verbs/VerbCore.ts` is this whole section in code (`runVerb`,
`runMeshVerb`).

## Loading

A host may have a first-paint budget, so much of the kernel is behind
dynamic imports: the curved-face builders, the intersection solvers, the
exact Boolean engine, the radial-ring operations. Each has a memoized loader
(`loadExactBooleanEngine`, `loadCommitImprint`, …) and a synchronous
accessor that returns `null` until the load has resolved.

Two rules follow for a host of the package:

- Await `loadKernel()` once before the first edit. It loads the parts that
  register themselves when loaded.
- Use the verbs. A verb awaits what it needs before it runs.

The test setup under vitest preloads several of these, so a test can pass
where a bare host would take a different path. The clean-consumer check
(`npm run test:kernel-package`) is the one that runs as a bare host does.

## Booleans

A package Boolean (`unite`, `subtract`, `intersect`) runs the exact engine
first. Where that refuses, the BSP engine runs and each cut curved face is
re-fitted to the surface it came from. The verb's value says which engine
answered (`engine`) and how many faces were left as flat facets (`faceted`).
With `exactOnly: true` the verb refuses (`exact-refused`) where the exact
engine refuses, and the BSP engine does not run.


## How the boundary is kept

These run on every pull request:

| Check | What it holds |
|---|---|
| `npm run check:kernel-package` | No member imports a non-member; each package type-checks alone, as a TypeScript project of its own (`packages/<name>/tsconfig.json`) |
| `npm run build:kernel`, `npm run test:kernel-package` | Every package builds, installs into an empty project, runs there (an edit, a STEP round trip, a read through each add-on, the MCP server's tools) and type-checks against its shipped declarations |
| `npm run check:api` | Every export is tagged public, experimental or internal, the entry points carry exactly the tagged names, and the public surface matches the frozen record |
| `npm run check:ratchets` | File sizes, export tags, import cycles and the other health numbers do not grow past their baselines |
| `npm run check:docs` | The limitations index agrees with the files it describes, and the text is in American spelling |

## Where to read next

- A running example: [`examples/kernel/`](../examples/kernel/README.md).
- What is known not to work: `npm run limitations`.
- The mesh and its vertex ring: `packages/kernel/src/core/half-edge/HalfEdgeMesh.ts`,
  `VertexRing.ts`, and ADR-109.
- The exact Boolean: ADR-118.
