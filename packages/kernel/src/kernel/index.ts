// The kernel package's entry (ADR-132; plan 132 steps 4 and 5): the kernel
// sub-barrel the host's own surface is made of, and the kernel's 0.1
// surface (`packages/kernel/src/core/kernelApi.ts`). Every name is experimental in 0.1
// (2026-11-13), whatever its tier in the host.
// `npm run build:kernel` builds it.
// Registers the lazily loaded lanes first: a library user never waits (its first-paint rule).
// `./core` (packages/kernel/src/kernel/core.ts) carries the same names without the registration.
import '../core/kernel';
// Every lazily loaded part, statically (scripts/kernel/all-parts.mjs): this
// entry holds the whole kernel, so `await loadKernel()` at the top level of
// a bundled app never waits on a chunk that imports back from the app's.
import './allParts';
// The same names as `./core` (packages/kernel/src/kernel/core.ts) but its loaders.
export * from '../api/kernel';
export * from './experimental';
