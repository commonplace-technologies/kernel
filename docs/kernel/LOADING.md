---
title: "Loading, host hooks and tolerances"
---

# Loading, host hooks and tolerances

The kernel loads most of itself on demand: solvers, evaluators, the exact
Boolean and the validator's later rules each sit in a part of their own. A
host with no load-time budget (a script, a server, a test) imports the
package's main entry and awaits `loadKernel()` once. A host that draws a
first frame against a budget (a modeler in a browser) imports the
lane-free entry instead and loads each capability when a tool first needs
it. This page covers both, the hooks a host installs to hear about
refusals the kernel makes on its own, and the tolerances a host reads and
tunes.

## The entries

| Entry | What importing it does |
|---|---|
| `@commonplace-technologies/kernel` | Holds the whole kernel: every part the kernel otherwise loads on demand is imported statically, and the edit lane and the command passes register as it loads. `await loadKernel()` then loads nothing over the network, so it is safe at the top level of a bundled app. |
| `@commonplace-technologies/kernel/core` | The same names, registering nothing and holding no part. A name imported from here costs that name and what it imports. |
| `@commonplace-technologies/kernel/math` | The vector, matrix and box classes the kernel computes with (`Vector3`, `Matrix4`, `Box3`, …). Registers nothing. |

The main entry and `./core` export the same names, and the same objects: a
model made through one is a model to the other. The per-capability loaders
are deprecated on the main entry, which needs none, and stay on `./core`. Only what loads with the entry
differs.

```ts
// First frame: the model and the read side, nothing else.
import { Model, query, loadEditLane } from '@commonplace-technologies/kernel/core';

const model = new Model();
// When the browser is first idle, or before the first edit or document read:
await loadEditLane();
```

The package's manifest lists precisely which files run for their effects
(`sideEffects`), so a bundler that honors it keeps only what the names a
host imports reach. Bundled by Rollup or Vite, importing `Model`
from `./core` keeps 0.28 MB up front, against 2.64 MB for the same import
from the main entry, which holds the whole kernel (minified, measured by
`npm run test:kernel-package`). esbuild keeps every listed file that the
import graph reaches, used or not, so under it `./core` is lighter than
the main entry, but not by much.

A part loaded from `./core` is a chunk of its own in a bundled app, and it
imports back from the chunk that holds the rest of the kernel. So with
`./core`, call a loader from a function or an event handler, not with a
top-level `await` in the module that imports the kernel: under Rollup or
Vite that module's chunk is the one the part imports back from, and an
`await` there waits for itself. The main entry has no such parts.

## Loading

`loadKernel()` loads every part. Loading twice is harmless; a load that
fails rejects, and the next call retries it. From then on nothing waits.

For a host that loads as it goes, each capability has its own loader,
which loads once however many callers it has, resolves to nothing, and
retries on the next call after a failure. Each `…Loaded()` reader says
whether that load has landed.

| Loader | Reader | What it loads | Before it loads |
|---|---|---|---|
| `loadEditLane()` | `editLaneLoaded()` | The edit lane and command passes: validation, repair, merge, every modeling operation an edit or a document read runs. | A verb refuses with `threw`; `loadModel` throws `EditLaneNotLoaded`. Await it before the first edit or document read. Not needed after importing the main entry. |
| `loadRadialRing()` | | The radial ring's checker and copier (validator rules 29 and 30, where three or more faces meet an edge). | Loaded with the edit lane. A reading of the rings beside it is not available yet. |
| `loadCurveEvaluator()` | `curveEvaluatorLoaded()` | Exact evaluation of developed arcs, trimmed rails and the curves a patch carries. | A verb that must evaluate such a curve refuses with its own loading code (`revolve`: `curve-evaluator-loading`; `refusalCodes(verb)` lists each verb's); a read returns `null`; display draws the curve on its fallback. |
| `loadImprint()` | `imprintLoaded()` | The imprint (the step that cuts every face a committed edit crosses) and its curve and face intersection solvers; it loads the curve evaluator too. | A verb asked to imprint awaits it. |
| `loadSweepAlongPath()` | `sweepAlongPathLoaded()` | `sweep` of a profile along a path of edges. | The verb awaits it. |
| `loadCurvedOffset()` | `curvedOffsetLoaded()` | What `offset` needs to push or drill a curved face: the trimmed-rail sweep, the drill and the exact Boolean they compose with. | `offset` awaits it. Rejects in a build that holds it out (`curvedOffsetHeld()`), and `offset` then refuses such a push with a reason. |
| `loadMassProperties()` | | `query(model).massProperties()`. | The read returns `null` and starts the load. |
| `loadUnfolding()` | | `query(model).develop()` and `.unfold()`. | The reads return `null` and start the load. |
| `loadReplayStep()` | | In-place undo and redo, started by the first history. | Undo and redo restore a step's state whole: the same result, slower on a large model. |
| `loadGeometryClass()` | `geometryClassLoaded()` | The surface analysis: surface and edge type, and the curvature map's samples. | The tessellation's `surfaceClass`, `edgeClass` and `curvatureSamples` read `null`. |
| `loadSurfaceArea()` | `surfaceAreaLoaded()` | The true area of a face, integrated on its surface. | `kernelQuery(mesh).massProperties({ faceIds })` reads a face's area on its own surface once it has loaded. |

## The check after each edit

Every verb checks the model after its step and rolls the step back when
the model would be left invalid: the verb comes back with `error.code`
`postcondition-refused`, the broken rules in `error.violations`, and the
model as it was. The check is on by default.

On a model too large to check within its time budget, a step is not
checked; it commits, and its result carries the warning notice
`postcondition-skipped`. Read both from the verb's result.

## Tolerances

`toleranceContext` holds the user-facing tolerances: the weld (`linear`),
the angle and the pick apertures. A host scales `linear` to its model
with `contextLinearTolerance(scale, fallback, rel)`, where `scale` is the
model's diagonal (`scaleFor(points)`).

`KERNEL_TOLERANCES` holds the kernel's own defaults, frozen, for a host
that derives bands of its own (snapping, display, typed input) that must
agree with the kernel's: the weld and planarity ratios, the linear and
parameter resolutions, the zero-vector length, the face-planarity band,
the tangent-parallelism angle, the curve-split inset and the defaults of
`toleranceContext`.

Each model has its own tolerances: its weld and two ratios. Set and read
them on the model:

```ts
import { KERNEL_TOLERANCES, Model, configureTolerances, toleranceSettings } from '@commonplace-technologies/kernel/core';

const model = new Model();
configureTolerances(model, { weld: 0.0004, linearRatio: 2e-6 }); // { weld: 0.0004, linearRatio: 2e-6, planarityRatio: 0.01 }
toleranceSettings(model);                                         // the same
configureTolerances(model, KERNEL_TOLERANCES);                    // the ratios back to their defaults
```

Other models keep theirs. A value that is not a finite positive number is
ignored. A change applies to the model's next edit; it does not re-weld
or re-check the model. Every other tolerance is the kernel's and is not
configurable.

The forms without a model (`configureTolerances(settings)`,
`toleranceSettings()`) and the weld on `toleranceContext` are
deprecated. They set every model, those with tolerances of their own
included, and a new model reads them until it is given its own.
