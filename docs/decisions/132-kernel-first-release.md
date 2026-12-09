# ADR-132: The kernel is its own package, released under Apache-2.0

**Status:** Accepted 2026-11-12. Restated 2026-11-28: the kernel is
presented as a modeling kernel for architecture based on paper surfaces,
not as a general B-rep kernel.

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
2. **The package is defined by a list, not a directory.**
   `eslint-rules/kernel-package.json` names its member files and the npm
   packages it may use. A member imports only members and those packages,
   and from `three` only math value types. A guard test holds this at zero
   leaks, and CI type-checks the members on their own.
3. **No WebAssembly or native code in the package.** A host that wants a
   live mesh composer registers its own.
4. **`three` is a peer dependency.**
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
- Names and signatures can change between 0.x releases. The public API is
  checked against a recorded surface, so a change is deliberate.

## In the code

`eslint-rules/kernel-package.json`, `eslint-rules/kernel-package.mjs`,
`src/core/kernelApi.ts`, `src/core/stepApi.ts`,
[`docs/KERNEL_ARCHITECTURE.md`](../KERNEL_ARCHITECTURE.md).
