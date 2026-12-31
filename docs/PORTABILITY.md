# Portability: the seams that keep a native core cheap

The kernel is TypeScript and ships no WebAssembly or native code
([ADR-037](decisions/037-kernel-in-typescript.md), [ADR-132](decisions/132-kernel-first-release.md)). This page
records what keeps a later port of its core, to Rust compiled to
WebAssembly or to a native library a C++ or Python host links, a
translation rather than a redesign, and what a port would still have to
decide. It is the working list for ADR-037's hedge; nothing here moves code
out of TypeScript.

## What is already in place

| Seam | Where | What it gives a port |
|---|---|---|
| A pure boundary | `packages/kernel/src/core/half-edge/KernelHost.ts`, `eslint-rules/kernel-boundary.json` | Kernel code takes and returns plain data. It imports no host, no UI and, from `three`, only math value types (`KERNEL_THREE_VALUE_TYPES`), each of which marshals as an array of numbers. |
| One writer of topology | `packages/kernel/src/core/half-edge/LinkSplice.ts`, `scripts/kernel/ratchets/link-writes.mjs` | Every write to a half-edge's `next`, `prev`, `twin`, `vertex`, `rotationNext`, `radialNext` or `face`, a vertex's `halfEdge` and a face's loops is counted; writes outside the half-edge folder are held at zero. A port that stores links as index arrays changes these primitives, not their callers. |
| A stored vertex ring | `VertexRing.ts` (ADR-109) | Walks around a vertex read one stored link (`ringNext`), not a chain of twins and nexts, so a walk is the same index arithmetic in any layout. |
| Rare fields apart | `KernelJournal.ts` (`_rare`) | Fields most entities never set live in one side record, not a slot on every entity: the shape a column layout's side tables take. |
| Results into the caller's buffers | `SurfaceEvalInto.ts`, `basisInto` (`NurbsCore.ts`), `nurbsSurfacePointInto` (`importNurbs.ts`) | The hottest evaluators write into vectors or a `Float64Array` the caller owns. A leaf of that shape moves behind a WebAssembly call with no objects crossing the boundary. |
| Engine-independent rounding | `packages/kernel/src/core/math/hypot.ts` and its lint rule | See below. |

## Arithmetic a port must reproduce

The exact predicates ([ADR-083](decisions/083-exact-predicates-and-scale-relative-tolerances.md))
decide the same way on every machine because `+`, `-`, `*`, `/` and
`Math.sqrt` are IEEE 754 operations, rounded to nearest, in every
ECMAScript engine and in Rust and C++. Three things are not fixed by the
language:

1. **`Math.hypot`.** ECMAScript leaves its rounding to the engine. The
   kernel calls `hypot2` and `hypot3` instead: V8's algorithm written out
   (each magnitude scaled by the largest, the squares summed with Kahan
   compensated summation, the root scaled back), equal to V8's
   `Math.hypot` to the bit (`hypot.test.ts`), in any engine and in a
   port. A lint rule refuses `Math.hypot` of two or three numbers in
   the kernel and the packages beside it.
2. **The transcendental functions** (`sin`, `cos`, `tan`, `atan`,
   `atan2`, `asin`, `acos`, `cbrt`, `exp`, `expm1`, `log`, `log1p`,
   `log2`, `log10`, `sinh`, `cosh`, `asinh`; about 1,000 calls in the
   kernel and the packages beside it). ECMAScript leaves their results to
   each engine, and engines differ in the last bit: on 184,616 arguments
   sampled from the kernel's own tests, JavaScriptCore (Safari) and V8
   (Chrome) disagreed on 4.8%, and V8 in Node 22 and Node 24 on 0.5%. That reached
   decisions: with every result moved by one unit in the last place,
   between one and four of 1,799 integration and Boolean tests gave
   another answer (Booleans where solids only just touch). The kernel
   calls its own: `packages/kernel/src/core/math/fdlibm.ts`, a port of
   fdlibm in plain arithmetic, the same to the bit in every engine and in
   a port to another language, and within one unit in the last place of
   the true value (`fdlibm.test.ts`). A lint rule refuses the engine's
   versions in the kernel and the packages beside it, which reach these
   as `libm` from the `./step-support` entry. The nightly last-bit check
   (`npm run test:last-bit`) runs the integration and Boolean suites with
   every one of their results moved by one unit, so a new decision that
   turns on the last bit shows up in Node, whichever engine it would have
   differed in. Not yet covered: `Math.pow` and the `**` operator with an
   exponent other than 2 (about 60 sites; `x ** 2` is `x * x` in every
   engine measured).
3. **Iteration order.** `Map` and `Set` iterate in insertion order, and
   some tie-breaks compare entity id strings. A port keeps insertion
   order where the kernel iterates a map, and the same id order.

## Memory layout: measured, and where it pays

ADR-037's 2026-10-21 amendment names struct-of-arrays storage, entities
as rows of typed arrays addressed by integer, as the route to a smaller
mesh and the first step of any port. Two measurements bound what it buys
today.

- **Entity storage is not where the garbage is.** A sampling heap
  profile of the NIST corpus run (11 STEP parts read, cut and pushed,
  2026-12-09) put under 0.5% of the bytes allocated in half-edge
  entities. Young-generation (scavenge) collection took 15% of the run's
  time, and what fed it was short-lived values in the numeric evaluators:
  points and vectors returned by curve and surface reads, the argument
  arrays `Math.hypot` makes, closures and iterators in inner loops.
- **Columns behind the object API save little.** A prototype
  (2026-11-25) stored entities in typed-array columns behind the current
  API, a handle object per entity: it saved 7–24% of the entity heap,
  and walking every face loop took 1.5–2× as long. The bare
  struct-of-arrays bound needs slot-based reads (`next[h]`) in the
  readers, an API change for every caller. Column storage stays deferred
  (owner decision, 2026-11-25) until a model's entity heap limits a real
  session.

So the change that paid on its own was in the evaluators, not the
entities:

| NIST corpus, 4 processes | Before | After |
|---|---:|---:|
| Bytes allocated (sampled) | 271 GB | 147 GB |
| Young-generation collections (NIST and DeepCAD) | 27,787 | 22,582 |
| Collection time (NIST and DeepCAD, all processes) | 101.8 s | 95.1 s |
| Results | | the same: every model saved after every corpus step hashes identically (NIST and DeepCAD) |

What changed: `hypot2` / `hypot3` at 391 call sites (about four times
faster than `Math.hypot`, nothing allocated); scratch vectors in the
segment-crossing test the validator runs on every pair of nearby edges;
the Gauss–Newton surface projection and the readers' NURBS inversion
reading into scratch; the import oracle's golden-section edge distance
and its de Casteljau rows allocation-free.

Run time moved less than allocation did (about 2% of process time),
because a scavenge's cost follows the objects that survive it, not the
ones that die. For a host on Node, a larger young generation is worth
more: `--max-semi-space-size=64` cut the NIST run from 138 s to 116 s and
its collection share from 15% to 8%. A browser sizes its own young
generation; there, allocating less is the only lever.

## What a port still has to decide

- **Entity identity.** Entities are objects compared with `===` and used
  as `WeakMap` keys (caches, the journal); ids are strings with a
  per-session tag. A port gives entities integer slots and keeps the
  persistent ids in a side table.
- **Value types.** Kernel values are `three` `Vector3`s at run time; the
  published API takes a structural, read-only `Vector3Like`. A port maps
  both to three doubles.
- **Threads.** The kernel runs on one thread. Work that would split
  (face-pair intersection in a Boolean, per-face tessellation, per-body
  import) needs flat, shareable buffers, and in a browser,
  `SharedArrayBuffer`, which needs the page cross-origin isolated
  (ADR-037, 2026-10-18 amendment).
