/**
 * The kernel's lazily loaded parts, in one registry.
 *
 * A part of the kernel the host keeps off its first paint (a solver, an
 * evaluator, a rule, a verb's step) is loaded by `import()` the first time
 * something needs it, and a synchronous reader of it (`*OrNull()`,
 * `*Loaded()`) sees `null` until then. Every such part is declared here
 * with {@link kernelPart}, so `loadKernel()` can load all of them: a host
 * without a first-paint budget awaits it once and no reader ever sees a
 * part still loading. Before this registry
 * `loadKernel()` named ten loaders by hand and missed the rest.
 *
 * A part declares itself when its owning module evaluates. A part only
 * another part's module declares appears once that module has loaded, so
 * {@link loadKernelParts} loads until no part is left unloaded.
 *
 * `packages/kernel/src/core/kernelPart.test.ts` checks that every `import()` in a
 * kernel member sits in a declared part, and
 * `packages/kernel/src/core/kernelLoad.bareHost.test.ts` that a bare host (no test-setup
 * preloads) has none unloaded after `await loadKernel()`.
 * @internal
 */

/**
 * A lazily loaded part: call it to load (once; overlapping callers share
 * the load, and a rejected load is forgotten so the next call retries).
 * @internal
 */
export interface KernelPart<T> {
    (): Promise<T>;
    /** The name the registry lists it by. */
    readonly partName: string;
    /** Whether it has loaded (registered what its readers read). */
    loaded(): boolean;
}

const parts = new Map<string, KernelPart<unknown>>();

/** The modules the main entry holds statically (`holdKernelParts`). */
const held: object[] = [];

/**
 * Hold modules the kernel otherwise loads with `import()` (the package's
 * main entry, `packages/kernel/src/kernel/allParts.ts`). A call, not a bare import: a
 * bundler drops a bare import of a module with no top-level effect, and
 * the `import()` would then still split it into a chunk of its own.
 * @internal
 */
export function holdKernelParts(modules: readonly object[]): void {
    held.push(...modules);
}

/**
 * Declare a lazily loaded part of the kernel and get its memoized loader.
 * `isLoaded` says whether the part's readers see it, for a part whose
 * module registers itself; by default a part is loaded once its load has
 * resolved. A part loaded once whose `isLoaded` reads false again (a test
 * unregistered it) loads again on the next call. Declaring a name again
 * (a module evaluated again under a test runner) replaces the earlier
 * declaration.
 * @internal
 */
export function kernelPart<T>(name: string, load: () => Promise<T>, isLoaded?: () => boolean): KernelPart<T> {
    let inflight: Promise<T> | null = null;
    let resolved = false;
    const part = (() => {
        // Loaded once but no longer registered (a test reset it): load again.
        if (resolved && !part.loaded()) {
            inflight = null;
            resolved = false;
        }
        inflight ??= load().then(
            (value) => {
                resolved = true;
                return value;
            },
            (err: unknown) => {
                inflight = null;
                throw err;
            },
        );
        return inflight;
    }) as KernelPart<T>;
    Object.defineProperty(part, 'partName', { value: name });
    part.loaded = isLoaded ?? (() => resolved);
    parts.set(name, part as KernelPart<unknown>);
    return part;
}

/**
 * The names of the declared parts that have not loaded, sorted.
 * @internal
 */
export function unloadedKernelParts(): string[] {
    return [...parts.values()].filter((p) => !p.loaded()).map((p) => p.partName).sort();
}

/**
 * The names of every declared part, sorted.
 * @internal
 */
export function kernelPartNames(): string[] {
    return [...parts.keys()].sort();
}

/**
 * Load every declared part, and the parts their modules declare, until
 * none is left unloaded. Rejects with the first failed load, or when a
 * round of loads leaves the same parts unloaded (a part whose load
 * resolves without registering what it reads), naming them.
 * @internal
 */
export async function loadKernelParts(): Promise<void> {
    let before = '';
    for (;;) {
        const pending = [...parts.values()].filter((p) => !p.loaded());
        if (pending.length === 0) return;
        const names = pending.map((p) => p.partName).sort().join(', ');
        if (names === before) throw new Error(`Kernel parts loaded but not registered: ${names}`);
        before = names;
        await Promise.all(pending.map((p) => p()));
    }
}
