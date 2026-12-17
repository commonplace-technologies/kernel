# Kernel architecture

How the kernel package is laid out and how an edit moves through it. This is
the map; what the kernel represents and promises (the face kinds, what
"exact" means, the tolerance model, the Boolean engines) is in
the guides in `docs/kernel/`, and why
the package exists is in [ADR-132](decisions/132-kernel-first-release.md).
The decisions behind the design are in [`docs/decisions/`](decisions/README.md).

## Eight packages, cut out in place

The kernel is developed in this repository. A package is not a directory:
it is a list of member files, `eslint-rules/kernel-package.json`, and a rule
that a member imports only members and the packages the list names.

| Package | Entry | Members | Runs with |
|---|---|---|---|
| `@commonplace-technologies/kernel` | `src/kernel/index.ts` | seven whole directories under `src/core` and about 180 named files | `earcut`, `zod`; its vectors and matrices are its own (`src/core/math/linear`, ported from three.js); `three` only as an optional peer for the `./three` adapter entry; no WebAssembly or native code |
| `@commonplace-technologies/kernel-step` | `src/kernel-step/index.ts` | `src/core/io/step` and the STEP half of `src/core/io/generated-import` | the kernel package (peer), `earcut` |
| `@commonplace-technologies/kernel-ifc` | `src/kernel-ifc/index.ts` | `src/core/io/ifc` | the kernel package (peer), `earcut` |
| `@commonplace-technologies/kernel-fold` | `src/kernel-fold/index.ts` | `src/core/io/fold` | the kernel package (peer), `earcut` |
| `@commonplace-technologies/kernel-stl` | `src/kernel-stl/index.ts` | `src/core/io/stl` | the kernel package (peer), `earcut` |
| `@commonplace-technologies/kernel-dxf` | `src/kernel-dxf/index.ts` | `src/core/io/dxf-file` | the kernel package (peer) |
| `@commonplace-technologies/kernel-civil` | `src/kernel-civil/index.ts` | its entry, over `src/core/civil` in the kernel package | the kernel package (peer) |
| `@commonplace-technologies/kernel-mcp` | `src/kernel-mcp/index.ts` | `src/kernel-mcp` | the kernel and STEP packages, `zod` |

`node eslint-rules/kernel-package.mjs --report` prints the current member
counts and any import that leaves a package. An add-on never bundles a
kernel file: its build sends each import of one to the kernel package, so a
body `readStep` or `readIfc` returns is the kernel's own `HalfEdgeMesh`
class.

The names the packages export are declared in one file each under
`src/core` (`kernelApi.ts`, `stepApi.ts`, `ifcApi.ts`, `foldApi.ts`,
`stlApi.ts`, `dxfApi.ts`, and the rest). Everything else in a member file
is internal, whatever it exports.

## What is in the kernel package

| Directory | What it holds |
|---|---|
| `src/core/half-edge` | The mesh (`HalfEdgeMesh`: vertices, half-edges, faces, loops, the stored vertex ring), the surface and curve definitions a face and an edge carry, the Euler operators, the builders of each face kind, the imprint of one solid on another, the validator and its rules, tessellation, mass properties |
| `src/core/math` | Curve and surface evaluation (NURBS, Bézier, rail pairs), the face-face and curve-face intersection solvers, exact sign predicates, the named tolerances (`math/tolerances/`) |
| `src/core/bsp` | The Booleans: the exact classify-and-select engine (`ExactBoolean.ts`), the BSP engine behind it (`MeshBoolean.ts`) and the re-fit that puts its cut faces back on their surfaces |
| `src/core/arrangement` | The planar arrangement that turns drawn lines and curves on a face into faces |
| `src/core/folding` | Creases, bend panels and the rigid fold solver |
| `src/core/solve` | The least-norm numerics the fold solvers share: the sparse normal solve (minimum degree ordering, sparse Cholesky factor), least-norm Newton-Raphson and projection steps over sparse rows, and the dense rank that counts degrees of freedom |
| `src/core/civil` | Road and rail alignments: horizontal layouts, vertical profiles and cant, as IFC 4.3 states them |
| `src/core/spatial` | The spatial index |
| `src/core/analysis` | Developability, curvature, ruling classification, unfolding and flat patterns |
| `src/core/verbs` | One file per verb: the edit as a function of a context and parameters |
| `src/core/commands` | The edit step: commands, the passes that follow one, the postcondition gate, and `MeshHistory` |
| `src/core/controller`, `src/core/scene` (a few files each) | The bodies of the draw, erase, merge and Offset verbs, which predate the verbs and keep their older homes |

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

- **The context.** `meshVerbContext(mesh)` pairs a mesh with a `MeshHistory`.
  A verb reads the mesh it edits and the history it commits to from the
  context, and nothing else: no scene, no selection, no global.
- **One command per verb.** A mesh verb's whole change is one closure run as
  one `SnapshotCommand`, so one undo takes back one verb.
- **The step is shared.** `src/core/commands/MeshStep.ts` holds the three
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

`src/core/verbs/VerbCore.ts` is this whole section in code (`runVerb`,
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
- Use the verbs. A verb awaits what it needs before it runs. The bare
  functions (`meshUnion`, `meshDifference`, `meshIntersection`, deprecated)
  do not: called before the exact engine has loaded they run on the BSP
  engine alone.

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

The functions `meshUnion`, `meshDifference` and `meshIntersection` run the
same way: the exact engine first, then the BSP engine with the re-fit. They
take the same `exactOnly`, and `exactFirst: false` for the BSP engine
alone. They are deprecated in favor of the verbs and leave the package in
0.2.0.


## How the boundary is kept

These run on every pull request:

| Check | What it holds |
|---|---|
| `npm run check:kernel-package` | No member imports a non-member; each package type-checks alone (one `config/tsconfig.kernel*.json` per package) |
| `npm run build:kernel`, `npm run test:kernel-package` | Every package builds, installs into an empty project, runs there (an edit, a STEP round trip, a read through each add-on, the MCP server's tools) and type-checks against its shipped declarations |
| `npm run check:api` | Every export is tagged public, experimental or internal, the entry points carry exactly the tagged names, and the public surface matches the frozen record |
| `npm run check:ratchets` | File sizes, export tags, import cycles and the other health numbers do not grow past their baselines |
| `npm run check:docs` | The limitations index agrees with the files it describes, and the text is in American spelling |

## Where to read next

- A running example: [`examples/kernel/`](../examples/kernel/README.md).
- What is known not to work: `npm run limitations`.
- The mesh and its vertex ring: `src/core/half-edge/HalfEdgeMesh.ts`,
  `VertexRing.ts`, and ADR-109.
- The exact Boolean: ADR-118.
