/**
 * Shrinks a failing hunt case while it stays in its bucket (plan item 4).
 *
 * Two passes, repeated until neither changes the case or the budget runs
 * out:
 *
 *   1. Drop steps. Every array of objects in the case (a step list) loses
 *      chunks, halves first, then quarters, down to single items (ddmin).
 *   2. Simplify parameters. Every number is tried at simpler values in
 *      order: 0, 1, -1, its integer, its nearest power of ten, its half,
 *      the integers halfway and one step toward 0, and itself at 1 to 3
 *      significant digits. Every `true` is tried as
 *      `false`. A value is kept when the case still fails in the same
 *      bucket and the value is simpler (`complexity`).
 *
 * The test is "same bucket", not "still fails": a smaller case that fails
 * for another reason is a different finding, not a smaller copy of this one.
 */

/** How simple a number reads: 0 < ±1 < integers < short decimals < the rest. */
function complexity(x: number): number {
    if (x === 0) return 0;
    const a = Math.abs(x);
    if (a === 1) return 1;
    const sign = x < 0 ? 0.5 : 0;
    if (Number.isInteger(x)) return 2 + Math.log10(a + 1) / 10 + sign;
    const digits = significantDigits(x);
    return 3 + digits + Math.abs(Math.log10(a)) / 100 + sign;
}

function significantDigits(x: number): number {
    for (let d = 1; d <= 17; d++) if (Number(x.toPrecision(d)) === x) return d;
    return 17;
}

/** The simpler values to try for `x`, simplest first, all simpler than `x`. */
function candidates(x: number): number[] {
    const out: number[] = [0, 1, -1, Math.round(x), Math.trunc(x)];
    if (x !== 0) {
        const a = Math.abs(x);
        out.push(Math.sign(x) * 10 ** Math.round(Math.log10(a)));
        out.push(x / 2);
        // Integers (sizes, counts, indices) walk toward 0.
        out.push(Math.trunc(x / 2), Math.trunc(x) - Math.sign(x));
        for (let d = 1; d <= 3; d++) out.push(Number(x.toPrecision(d)));
    }
    const cx = complexity(x);
    const seen = new Set<number>();
    return out
        .filter((c) => Number.isFinite(c) && c !== x && !seen.has(c) && (seen.add(c), true))
        .filter((c) => complexity(c) < cx)
        .sort((p, q) => complexity(p) - complexity(q));
}

type Path = (string | number)[];

function getAt(root: unknown, path: Path): unknown {
    let v: unknown = root;
    for (const k of path) v = (v as Record<string | number, unknown>)[k];
    return v;
}

function setAt<T>(root: T, path: Path, value: unknown): T {
    if (path.length === 0) return value as T;
    const copy = structuredClone(root) as Record<string | number, unknown>;
    let v = copy;
    for (let i = 0; i < path.length - 1; i++) v = v[path[i]] as Record<string | number, unknown>;
    v[path[path.length - 1]] = value;
    return copy as T;
}

/** Paths to every array whose items are all objects (step lists), outermost first. */
function stepListPaths(value: unknown, path: Path = [], out: Path[] = []): Path[] {
    if (Array.isArray(value)) {
        if (value.length > 0 && value.every((v) => v !== null && typeof v === 'object' && !Array.isArray(v))) out.push(path);
        value.forEach((v, i) => stepListPaths(v, [...path, i], out));
    } else if (value && typeof value === 'object') {
        for (const [k, v] of Object.entries(value)) stepListPaths(v, [...path, k], out);
    }
    return out;
}

/** Paths to every number and every `true`, in document order. */
function leafPaths(value: unknown, path: Path = [], out: Path[] = []): Path[] {
    if (typeof value === 'number' && Number.isFinite(value)) out.push(path);
    else if (value === true) out.push(path);
    else if (Array.isArray(value)) value.forEach((v, i) => leafPaths(v, [...path, i], out));
    else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) leafPaths(v, [...path, k], out);
    return out;
}

/** @internal */
export interface ShrinkOptions {
    /** Wall-clock budget in milliseconds. */
    budgetMs: number;
    /** Cap on case runs. */
    maxRuns?: number;
}

/** @internal */
export interface ShrinkResult<Case> {
    case: Case;
    /** Case runs spent. */
    runs: number;
    /** Steps dropped and parameters simplified. */
    dropped: number;
    simplified: number;
    /** True when the budget ended it before a fixed point. */
    outOfBudget: boolean;
}

/**
 * Shrinks `start`, which must satisfy `sameBucket`. `sameBucket` runs a
 * candidate and says whether it still fails in the bucket being shrunk.
 * @internal
 */
export async function shrinkCase<Case>(
    start: Case,
    sameBucket: (c: Case) => boolean | Promise<boolean>,
    opts: ShrinkOptions,
): Promise<ShrinkResult<Case>> {
    const deadline = Date.now() + opts.budgetMs;
    const maxRuns = opts.maxRuns ?? Number.POSITIVE_INFINITY;
    let current = structuredClone(start);
    let runs = 0;
    let dropped = 0;
    let simplified = 0;
    const outOfBudget = () => Date.now() > deadline || runs >= maxRuns;
    const tryCase = async (c: Case): Promise<boolean> => {
        runs++;
        try {
            return await sameBucket(c);
        } catch {
            return false;
        }
    };

    for (let changed = true; changed && !outOfBudget();) {
        changed = false;

        // 1. Drop steps (ddmin over each step list, outermost first).
        for (const path of stepListPaths(current)) {
            const found = getAt(current, path);
            if (!Array.isArray(found)) continue;
            let list: unknown[] = found;
            for (let chunk = Math.max(1, Math.floor(list.length / 2)); chunk >= 1 && !outOfBudget(); chunk = Math.floor(chunk / 2)) {
                for (let at = 0; at < list.length && !outOfBudget();) {
                    const shorter: unknown[] = [...list.slice(0, at), ...list.slice(at + chunk)];
                    const next = setAt(current, path, shorter);
                    if (await tryCase(next)) {
                        dropped += list.length - shorter.length;
                        current = next;
                        list = shorter;
                        changed = true;
                    } else {
                        at += chunk;
                    }
                }
            }
        }

        // 2. Simplify each number and each `true`.
        for (const path of leafPaths(current)) {
            if (outOfBudget()) break;
            const value = getAt(current, path);
            const tries = value === true ? [false] : candidates(value as number);
            for (const c of tries) {
                if (outOfBudget()) break;
                const next = setAt(current, path, c);
                if (await tryCase(next)) {
                    current = next;
                    simplified++;
                    changed = true;
                    break;
                }
            }
        }
    }
    return { case: current, runs, dropped, simplified, outOfBudget: outOfBudget() };
}
