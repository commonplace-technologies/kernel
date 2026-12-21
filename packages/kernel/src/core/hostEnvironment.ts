/**
 * What the kernel reads from the environment it runs in, in one place.
 *
 * The kernel is published on its own (ADR-132) and runs in a browser, a
 * worker or Node. A few modules resolve a setting from the host at load:
 * whether the kernel's own test suite asked for its self-checks, a Node
 * environment variable a script sets,
 * or a setting the host keeps for it (the host keeps them in its
 * `localStorage`: the cache budget, and the developer keys its Developer
 * panel writes). They read them here, and no other kernel module touches
 * `process` (`tests/core/kernelPackage.guard.test.ts` checks). The kernel
 * reads no browser storage itself: a host that keeps settings registers
 * them with {@link setKernelHostSettings} before the kernel loads (the
 * host's settings), and without one every
 * setting reads as unset.
 *
 * Load-time semantics are unchanged from the per-module reads this
 * replaces: each module still resolves its value once, when it loads.
 * @internal
 */

/** The bits of a host's globals the kernel looks at, typed without Node or DOM types. */
interface HostGlobals {
    process?: { env?: Record<string, string | undefined> };
}

const host = globalThis as unknown as HostGlobals;

/**
 * A Node environment variable, or `undefined` where there is no `process`.
 * @internal
 */
export function hostEnvVar(name: string): string | undefined {
    try {
        return host.process?.env?.[name];
    } catch {
        return undefined;
    }
}

/**
 * The host variable the kernel's own test suite sets (to `1`) to run its
 * self-checks (`vitest.config.ts`).
 * @internal
 */
export const KERNEL_SELF_CHECK_VAR = 'CPT_KERNEL_SELF_CHECK';

/**
 * Whether the kernel runs its self-checks: shadow copies compared after a
 * verb, journal replays checked against a fresh read, errors rethrown
 * that a shipped build reports and survives, and the postcondition gate
 * off by default so a test can look at what an edit wrote. Only the
 * kernel's own test suite turns them on, with {@link KERNEL_SELF_CHECK_VAR}.
 * A test runner alone does not: an application's own Vitest run gets the
 * kernel it ships, gate on.
 * @internal
 */
export const KERNEL_SELF_CHECKS: boolean = hostEnvVar(KERNEL_SELF_CHECK_VAR) === '1';

/**
 * Settings a host keeps for the kernel across sessions.
 * @internal
 */
export interface KernelHostSettings {
    /** A remembered setting (the cache budget), or `null`. */
    get(key: string): string | null;
    /** Remember a setting. */
    set(key: string, value: string): void;
    /** A developer override (`cpt.*`), or `null` where the host does not honor them. */
    developer(key: string): string | null;
}

let settings: KernelHostSettings | null = null;

/**
 * Register the host's settings (`null` forgets them). A module reads its
 * setting once, when it loads, so a host registers before it loads the
 * kernel.
 * @internal
 */
export function setKernelHostSettings(next: KernelHostSettings | null): void {
    settings = next;
}

/**
 * A setting the host keeps, or `null` where it keeps none (or reading it throws).
 * @internal
 */
export function hostSetting(key: string): string | null {
    try {
        return settings?.get(key) ?? null;
    } catch {
        return null;
    }
}

/**
 * Ask the host to remember a setting; nothing where it keeps none.
 * @internal
 */
export function rememberHostSetting(key: string, value: string): void {
    try {
        settings?.set(key, value);
    } catch {
        /* not remembered */
    }
}

/**
 * A developer override, or `null` where the host honors none.
 * @internal
 */
export function developerSetting(key: string): string | null {
    try {
        return settings?.developer(key) ?? null;
    } catch {
        return null;
    }
}
