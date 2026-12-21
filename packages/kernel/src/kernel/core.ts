// The kernel package's lane-free entry, `@commonplace-technologies/kernel/core`:
// the same names as the package's main entry
// (`packages/kernel/src/kernel/index.ts`), without registering the lazily loaded lanes, so a
// host with a first-paint budget (the host, its first-paint rule) can use
// the public API on its first frame and load each capability when a tool
// first needs it, with the public loaders (`loadEditLane`, `loadRadialRing`,
// … or `loadKernel()` for all). Until a capability has loaded, a verb that
// needs it refuses with its `…-not-loaded` code (docs/kernel/LOADING.md).
export * from '../api/kernel';
export * from './experimental';
export * from './loaders';
