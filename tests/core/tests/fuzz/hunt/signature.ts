/**
 * Root-cause buckets for the fuzz hunt (plan item 3).
 *
 * The nightly soak's signature (`Telemetry.ts`: kind, op, first 80
 * characters of the first message) put at least three different roots
 * under one "numerical-failure" class in December. A bucket key here adds
 * what tells roots apart without depending on the draw:
 *
 *   - the refusal code, else the failing validator rule, else the
 *     normalized message stem;
 *   - the top kernel stack frame (function and file, no line number, so a
 *     bucket survives unrelated edits to the file);
 *   - the engine path (exact, BSP, composer), from the target or the stack.
 *
 * The target is not in the key: one root reached from two fuzzers is one
 * bucket, which lists both. Geometry tags (near-coincident, tiny, far from
 * the origin, sliver, tangent) are read from the case and the messages and
 * reported with the bucket, but are not in the key, since the same root is
 * often reached from both a tiny and a plain draw.
 */
import { createHash } from 'node:crypto';
import { ENTITY_ID_PATTERN } from '../../../../../packages/kernel/src/core/half-edge/EntityId';
import type { HuntEngine, HuntFailure } from './HuntTarget';

/**

 * The parts of a bucket key, kept for the issue text.

 * @internal

 */
export interface BucketKey {
    kind: string;
    op: string;
    /** `code:…`, `rule:…` or `msg:…`. */
    reason: string;
    /** `function@file.ts`, or empty when no kernel frame was found. */
    frame: string;
    engine: HuntEngine | '';
}

/**
 * Normalizes a message: ids, numbers and quoted names go, so two draws
 * that hit the same check read the same.
 * @internal
 */
function normalizeMessage(message: string): string {
    return message
        .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, '<id>')
        .replace(ENTITY_ID_PATTERN, '<id>')
        .replace(/\b(?:face|edge|vertex|half-?edge|shell|loop)\s+<id>/gi, (m) => m.split(/\s+/)[0] + ' <id>')
        .replace(/-?\d+(?:\.\d+)?(?:e[+-]?\d+)?/gi, '<n>')
        .replace(/'[^']*'|"[^"]*"/g, '<s>')
        .replace(/\s+/g, ' ')
        .trim();
}

/**
 * The stem of a message: the normalized text up to its first `(` or `:`
 * after the subject, capped at 80 characters. Detail after a colon is
 * usually instance data ("… at (1.2, 3, 4)").
 * @internal
 */
export function messageStem(message: string): string {
    const n = normalizeMessage(message);
    // "Face <id>: ruled surface railA <id> not in mesh" keeps what follows
    // the subject; a later "(…)" or ": …" is detail.
    const subject = /^(?:face|edge|vertex|half-?edge|shell|loop|mesh)\s+<id>\s*:\s*/i.exec(n);
    const head = subject ? subject[0] : '';
    const rest = n.slice(head.length);
    const cut = rest.search(/\s\(|:\s/);
    if (cut <= 0) return (head + rest).slice(0, 80);
    // A short tail of plain words after the colon is a verdict, not instance
    // data ("not paper: ruled none" vs "not paper: ruled measured" are two
    // causes), so it stays; a tail with numbers, ids or names is detail.
    const tail = /^:\s([a-z][a-z -]{0,29})$/i.exec(rest.slice(cut));
    return (head + rest.slice(0, cut) + (tail ? `: ${tail[1]}` : '')).slice(0, 80);
}

/**

 * A refusal code in a message, e.g. `bake/unsupported-input`, `offset.carve-not-exact`.

 * @internal

 */
export function refusalCodeOf(messages: string[]): string | undefined {
    for (const m of messages) {
        const hit = /\b([a-z][a-z0-9-]*[./][a-z][a-z0-9-]+(?:[./][a-z0-9-]+)?)\b/.exec(m);
        if (hit && /-/.test(hit[1]) && !/\.(?:ts|js|mjs)$/.test(hit[1])) return hit[1];
    }
    return undefined;
}

/**

 * A validator rule number named in a message ("rule 25", "rule 36b").

 * @internal

 */
export function ruleOf(messages: string[]): string | undefined {
    for (const m of messages) {
        const hit = /\brule\s*(\d+[a-z]?)\b/i.exec(m);
        if (hit) return hit[1];
    }
    return undefined;
}

const HARNESS_FILE = /\/tests\/fuzz\/|\/node_modules\/|node:internal|\/vitest\//;

/**
 * The first stack frame in kernel source (a package's `src/`, or `src/core/` where a host keeps the kernel; test harness left
 * out), as `function@File.ts`; empty when there is none.
 * @internal
 */
export function topKernelFrame(stack: string | undefined): string {
    if (!stack) return '';
    for (const line of stack.split('\n')) {
        const m = /^\s*at\s+(?:(.+?)\s+\()?(.+?):\d+:\d+\)?\s*$/.exec(line);
        if (!m) continue;
        const file = m[2];
        if (!/\/packages\/kernel[\w-]*\/src\/|\/src\/core\//.test(file) || HARNESS_FILE.test(file)) continue;
        const base = file.slice(file.lastIndexOf('/') + 1);
        const fn = (m[1] ?? '<anonymous>').replace(/^(?:async\s+|new\s+)/, '').replace(/^Object\./, '');
        return `${fn}@${base}`;
    }
    return '';
}

/**

 * The engine a stack went through, when it names one.

 * @internal

 */
function engineOfStack(stack: string | undefined): HuntEngine | '' {
    if (!stack) return '';
    if (/ExactBoolean|exactBoolean/.test(stack)) return 'exact';
    if (/MeshBoolean|BspTree|LazyBspTree|ClipToHalfSpaces/.test(stack)) return 'bsp';
    if (/[Cc]omposer/.test(stack)) return 'composer';
    return '';
}

/**

 * The bucket key of a failure.

 * @internal

 */
export function bucketKey(f: HuntFailure): BucketKey {
    const code = f.code ?? refusalCodeOf(f.errors);
    const rule = f.rule ?? ruleOf(f.errors);
    const reason = code ? `code:${code}` : rule ? `rule:${rule}` : `msg:${messageStem(f.errors[0] ?? '')}`;
    return {
        kind: f.kind,
        op: f.op,
        reason,
        frame: topKernelFrame(f.stack),
        engine: f.engine ?? engineOfStack(f.stack),
    };
}

/**

 * A stable 10-hex id for a bucket key.

 * @internal

 */
export function bucketId(key: BucketKey): string {
    const text = [key.kind, key.op, key.reason, key.frame, key.engine].join('|');
    return createHash('sha1').update(text).digest('hex').slice(0, 10);
}

/** Every finite number in a JSON value. */
function numbersOf(value: unknown, out: number[] = []): number[] {
    if (typeof value === 'number' && Number.isFinite(value)) out.push(value);
    else if (Array.isArray(value)) for (const v of value) numbersOf(v, out);
    else if (value && typeof value === 'object') for (const v of Object.values(value)) numbersOf(v, out);
    return out;
}

/**
 * Geometry tags for a failing case: what the numbers in it and the
 * messages say about the configuration. Reported, not keyed.
 * @internal
 */
export function geometryTags(c: unknown, f: HuntFailure): string[] {
    const tags = new Set<string>();
    for (const x of numbersOf(c)) {
        const a = Math.abs(x);
        if (a > 0 && a < 1e-4) tags.add('near-coincident');
        if (a >= 1e4) tags.add('far-from-origin');
    }
    const text = f.errors.join(' ').toLowerCase();
    if (/sliver|zero-area|zero area|too thin|degenerate/.test(text)) tags.add('sliver');
    if (/tangen/.test(text)) tags.add('tangent');
    if (/coincident|overlap|lies on/.test(text)) tags.add('coincident');
    return [...tags].sort();
}
