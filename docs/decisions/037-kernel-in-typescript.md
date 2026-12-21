# ADR-037: The kernel is written in TypeScript

**Status:** Accepted 2026-05-12. Amended 2026-10-18 (native embedding
added as a trigger; parallel work starts from a profile) and 2026-10-21
(memory layout is measured, and struct-of-arrays storage in TypeScript is
the route to it).

## Context

A geometry kernel that runs in a browser invites the question of porting it
to Rust or C++ compiled to WebAssembly. The usual reasons are speed (native
numeric loops run two to three times faster than a JavaScript engine's),
memory safety, predictable pauses, and making the code harder to read.

Against that: the test suite is a larger asset than the kernel source, and
a port would have to carry it across a language boundary credibly. The
kernel's API was still moving. Its known limitations would have to be
ported with their workarounds rather than fixed. And the measured
bottlenecks were not in the language: the first one found was in the undo
path, which is a data-structure problem.

## Decision

1. **The kernel stays in TypeScript.** It runs unchanged in a browser and
   in Node, with no native code and no WebAssembly.
2. **The kernel boundary is pure.** Kernel code takes plain data and
   returns plain data. It does not import an application, a UI framework
   or a renderer, and from `three` it takes only math value types. A lint
   enforces this.
3. **WebAssembly only where a profile proves it.** A leaf computation with
   a narrow interface may move to compiled code if a profile of a real
   session shows it dominates the time. Synthetic benchmarks do not
   qualify. None has qualified so far.
4. **A full port is reconsidered only if a trigger fires:** kernel
   operations (not rendering or undo) dominate a real profile at realistic
   sizes; the API holds still for two quarters; the team grows beyond one
   critical-path developer; a host needs the kernel as a native library
   and cannot run a JavaScript engine.

## Consequences

- The kernel runs anywhere JavaScript does. Its arithmetic is IEEE 754
  with round-to-nearest, fixed by the language standard, so exact
  predicates decide the same way on every machine
  ([ADR-083](083-exact-predicates-and-scale-relative-tolerances.md)).
- Memory and speed work happens in TypeScript: typed-array storage, fewer
  allocations in hot evaluators, and a sparse Cholesky factorization,
  after a minimum degree ordering, for the fold solver.
- Reading the source is easy. That is fine: the source is published under
  Apache-2.0 ([ADR-132](132-kernel-first-release.md)).

## The portability seams

What keeps a later port of the core a translation rather than a redesign
(the pure boundary, the one writer of topology, results written into the
caller's buffers, rounding fixed where the language leaves it to the
engine), what a port must still decide, and the memory-layout
measurements are kept in [`docs/PORTABILITY.md`](../PORTABILITY.md).

## In the code

`packages/kernel/src/core/half-edge/KernelHost.ts` (the boundary),
`eslint-rules/kernel-package.json` and `eslint-rules/kernel-boundary.json`
(what members may import).
