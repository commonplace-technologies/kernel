/**
 * Count the manifold-3d `Manifold` objects alive in the WASM heap, for
 * tests of the composer's frees. Manifolds live in WASM memory, which the
 * garbage collector does not reach, so one not `delete()`d is a leak.
 *
 * `trackManifolds(wasm)` wraps, until `stop()`, the constructor, every
 * static and instance method that returns a `Manifold` (or an array of
 * them), and `delete`: `live()` is how many made since are not freed.
 */
type AnyFn = (...args: unknown[]) => unknown;

/** @internal */
export interface ManifoldTracker {
    /** Manifolds made since tracking began and not yet deleted. */
    live(): number;
    stop(): void;
}

/**
 * Start counting live Manifolds in `wasm` (see the file comment).
 * @internal
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function trackManifolds(wasm: any): ManifoldTracker {
    const Original = wasm.Manifold;
    const alive = new Set<object>();
    const note = (out: unknown): unknown => {
        if (out instanceof Original) alive.add(out as object);
        else if (Array.isArray(out)) for (const o of out) if (o instanceof Original) alive.add(o as object);
        return out;
    };
    const restores: (() => void)[] = [];
    const wrap = (owner: Record<string, unknown>, name: string, around: (fn: AnyFn) => AnyFn) => {
        const fn = owner[name] as AnyFn;
        const had = Object.prototype.hasOwnProperty.call(owner, name);
        owner[name] = around(fn);
        restores.push(() => { if (had) owner[name] = fn; else delete owner[name]; });
    };
    // Instance methods, wrapped on the bound class's prototype (which is
    // not `Original.prototype`: read it off an instance), walking its
    // chain up to Object.
    const probe = Original.cube([1, 1, 1]);
    const bound = Object.getPrototypeOf(probe) as Record<string, unknown>;
    probe.delete();
    const seen = new Set<string>();
    for (let proto: object | null = bound; proto && proto !== Object.prototype; proto = Object.getPrototypeOf(proto)) {
        for (const name of Object.getOwnPropertyNames(proto)) {
            if (name === 'constructor' || seen.has(name)) continue;
            const d = Object.getOwnPropertyDescriptor(proto, name);
            if (!d || typeof d.value !== 'function') continue;
            seen.add(name);
            const target = bound;
            if (name === 'delete') {
                wrap(target, name, (fn) => function (this: object, ...args: unknown[]) {
                    alive.delete(this);
                    return fn.apply(this, args);
                });
            } else {
                wrap(target, name, (fn) => function (this: object, ...args: unknown[]) {
                    return note(fn.apply(this, args));
                });
            }
        }
    }
    // The constructor and the static methods, through a stand-in class.
    const Tracked: object = new Proxy(Original, {
        construct(target, args, newTarget): object {
            return note(Reflect.construct(target, args, newTarget === Tracked ? target : newTarget)) as object;
        },
        get(target, prop, receiver) {
            const value = Reflect.get(target, prop, receiver);
            if (typeof value !== 'function' || prop === 'prototype') return value;
            return (...args: unknown[]) => note((value as AnyFn).apply(target, args));
        },
    });
    wasm.Manifold = Tracked;
    restores.push(() => { wasm.Manifold = Original; });
    return {
        live: () => alive.size,
        stop: () => { for (const r of restores.reverse()) r(); },
    };
}
