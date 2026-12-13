# Kernel architecture

How the kernel package is laid out and how an edit moves through it. This is
the map; what the kernel represents and promises (the face kinds, what
"exact" means, the tolerance model, the Boolean engines) is in
the guides in `docs/kernel/`, and why
the package exists is in [ADR-132](decisions/132-kernel-first-release.md).
The decisions behind the design are in [`docs/decisions/`](decisions/README.md).

## Two packages, cut out in place

The kernel is developed in this repository. The package is not a directory:
it is a list of member files, `eslint-rules/kernel-package.json`, and a rule
that a member imports only members and the packages the list names.

| Package | Entry | Members | Runs with |
|---|---|---|---|
| `@commonplace-technologies/kernel` | `src/kernel/index.ts` | six whole directories under `src/core` and about 140 named files | `earcut`, `zod`; its vectors and matrices are its own (`src/core/math/linear`, ported from three.js); `three` only as an optional peer for the `./three` adapter entry; no WebAssembly or native code (the host's live composer, on `manifold-3d`, stays outside the package) |
| `@commonplace-technologies/kernel-step` | `src/kernel-step/index.ts` | `src/core/io/step` and the STEP half of `src/core/io/generated-import` | the kernel package (peer), `earcut` |

`node eslint-rules/kernel-package.mjs --report` prints the current member
counts and any import that leaves the package. The STEP package never bundles
a kernel file: its build sends each import of one to the kernel package, so a
body `readStep` returns is the kernel's own `HalfEdgeMesh` class.

The names the packages export are declared in two files, `src/core/kernelApi.ts`
and `src/core/stepApi.ts`. Everything else in a member file is internal,
whatever it exports.

## What is in the kernel package

| Directory | What it holds |
|---|---|
| `src/core/half-edge` | The mesh (`HalfEdgeMesh`: vertices, half-edges, faces, loops, the stored vertex ring), the surface and curve definitions a face and an edge carry, the Euler operators, the builders of each face kind, the imprint of one solid on another, the validator and its rules, tessellation, mass properties |
| `src/core/math` | Curve and surface evaluation (NURBS, Bézier, rail pairs), the face-face and curve-face intersection solvers, exact sign predicates, the named tolerances (`math/tolerances/`) |
| `src/core/bsp` | The Booleans: the exact classify-and-select engine (`ExactBoolean.ts`), the BSP engine behind it (`MeshBoolean.ts`) and the re-fit that puts its cut faces back on their surfaces |
| `src/core/arrangement` | The planar arrangement that turns drawn lines and curves on a face into faces |
| `src/core/folding` | Creases, bend panels and the rigid fold solver |
| `src/core/spatial` | The spatial index |
| `src/core/analysis` | Developability, curvature, ruling classification, unfolding and flat patterns |
| `src/core/verbs` | One file per verb: the edit as a function of a context and parameters |
| `src/core/commands` | The edit step: commands, the passes that follow one, the postcondition gate, and `MeshHistory` |
| `src/core/controller`, `src/core/scene` (a few files each) | The bodies of the draw, erase, merge and Offset verbs, which predate the verbs and still live where the app's tools found them |

Not in the package: the scene graph and component hierarchy, the app's
command manager, the tools, snapping, rendering, storage, and
every import and export format other than STEP. The app's command manager
and the package's `MeshHistory` are two hosts of the same edit step.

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
  functions around a command. `MeshHistory` calls them back to back; the
  app's command manager calls the same three around its own concerns. A
  headless host and the app therefore commit a step the same way.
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

The host has a first-paint budget, so much of the kernel is behind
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

These run in the kernel's own repository:

| Check | What it holds |
|---|---|
| `npm run check:kernel-package` | No member imports a non-member; each package type-checks alone (`config/tsconfig.kernel.json`, `config/tsconfig.kernel-step.json`) |
| `npm run build:kernel`, `npm run test:kernel-package` | Both packages build, install into an empty project, run an edit and a STEP round trip there, and type-check against their shipped declarations |

These run in the source tree, before an export, because they read the
host's files too:

| Check | What it holds |
|---|---|
| The reverse-boundary lint | Host code reaches the mesh's internals only through the seam modules; the allowlist of exceptions can only shrink |
| The API visibility check | Every export is tagged public, experimental or internal, and the entry points carry exactly the tagged names |
| The docs check | The limitations index and the corpus records agree with the files they describe |

## Where to read next

- A running example: [`examples/kernel/`](../examples/kernel/README.md).
- What is known not to work: `npm run limitations`.
- The mesh and its vertex ring: `src/core/half-edge/HalfEdgeMesh.ts`,
  `VertexRing.ts`, and ADR-109.
- The exact Boolean: ADR-118.
