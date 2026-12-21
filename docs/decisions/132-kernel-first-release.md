# ADR-132: The kernel is its own package, released under Apache-2.0

**Status:** Accepted 2026-11-12. Restated 2026-11-28: the kernel is
presented as a modeling kernel for architecture based on paper surfaces,
not as a general B-rep kernel. Amended 2026-12-09: the kernel's vector
types are its own, and `three` is optional.

## Context

The kernel was developed inside a larger codebase, with its files beside an
application's. Nothing stopped a kernel file from importing application
code, and some did. A kernel that others can build on has to stand alone,
and has to promise less than its internals expose.

What sets this kernel apart is what it is for: architecture built from
sheet, with flat, ruled and developable faces kept exact and laid flat for
cutting, and every edit exact or refused with a reason. It is not a
mechanical CAD kernel and is not positioned against one. Its soundness is
tested on public CAD corpora, with OpenCASCADE as the reference for Boolean
volumes, as evidence rather than as a headline. STEP is for interchange:
reading manufactured catalog parts into a model for context, and writing
parts out for fabrication.

## Decision

1. **The kernel is released as its own package, under Apache-2.0.**
2. **Each package is a folder with its own manifest.** The kernel's
   sources are `packages/kernel/src`, and its committed
   `packages/kernel/package.json` names the npm packages it may use. A
   member imports only members and those packages, and nothing from
   `three` outside the optional `./three` adapter entry. A guard test holds
   this at zero leaks, and CI type-checks the members on their own.
   (Amended 2026-12-21; the package was a list of member files kept apart
   from the folders, while the kernel's sources lived inside a host
   application.)
3. **No WebAssembly or native code in the package.** A host that wants a
   live mesh composer registers its own.
4. **The kernel's vectors and matrices are its own.** `packages/kernel/src/core/math/linear`
   is a port of three.js r181's math classes with the arithmetic
   unchanged, so results match three to the bit. `three` is an optional
   peer dependency, imported only by the `./three` entry, which converts
   the kernel's values to three's classes and builds three.js geometry
   from a tessellation. (Amended 2026-12-09; it was a required peer
   dependency.)
5. **The public surface is operations and ids, not structure.** Half-edge
   pointers (`next`, `twin`, `rotationNext`) are internal. Queries, verbs
   with typed refusals, Booleans, tessellation, validation and the file
   format are what is offered. Everything starts as experimental, with
   semantic versioning from 0.x.
6. **STEP reading and writing is a second package**, an add-on that depends
   on the kernel package and never bundles a copy of it.

## Consequences

- The kernel builds, tests and publishes without any application.
- A kernel change that would need an application fails the guard. The fix
  is a hook the host fills.
- An app that draws with three.js carries the kernel's 37 KB of math
  beside three's; every other app saves three's 246 KB and its install.
- Names and signatures can change between 0.x releases. The public API is
  checked against a recorded surface, so a change is deliberate.

## In the code

`packages/kernel/package.json`, `scripts/kernel/packages.mjs`,
`packages/kernel/src/core/kernelApi.ts`, `packages/kernel-step/src/stepApi.ts`,
[`docs/KERNEL_ARCHITECTURE.md`](../KERNEL_ARCHITECTURE.md).
