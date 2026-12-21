/**
 * The tolerance-straddling cases: two solids placed a known multiple of a
 * named tolerance away from coincidence, tangency or parallelism, then one
 * verb across the gap. Most of the verb soak's finds sat just past a
 * tolerance (a 1e-6 jitter, a 1.5e-6 push, a 2e-6 wall beside a 4.3e-6
 * weld); random draws on a grid land there rarely. Here every case lands
 * there on purpose: each tolerance the kernel names
 * (`describeToleranceModel`), at 0, 0.5, 1, 2 and 10 times its value, on
 * each side (apart and overlapping).
 *
 * A case is plain JSON: its `steps` are verb fuzzer steps
 * (`VerbFuzzer.ts`) whose `nudge`, `grow`, `twist` and `extra` carry the
 * gap, so a shrinker can drop steps and shrink numbers without knowing
 * what they mean. The rest of a case says what it straddles, for a report.
 * @internal
 */
import * as fc from 'fast-check';
import { describeToleranceModel, type ToleranceEntry } from '../../../../../packages/kernel/src/core/ToleranceModel';
import type { VerbStep } from './VerbFuzzer';

/**
 * How a tolerance's value turns into a gap: a length in model units
 * (`length`), a fraction of the operands' size (`relative`, the
 * scale-relative tolerances and every dimensionless ratio), or a turn in
 * radians (`angle`).
 * @internal
 */
export type StraddleKind = 'length' | 'relative' | 'angle';

/**
 * One tolerance value to straddle, and the names that share it.
 * @internal
 */
export interface StraddleTolerance {
    kind: StraddleKind;
    value: number;
    /** `<layer>/<key>` of every tolerance with this kind and value. */
    names: string[];
}

/**
 * The multiples of a tolerance a feature is placed at: on it, inside it,
 * at it, just past it, well past it.
 * @internal
 */
const MULTIPLES = [0, 0.5, 1, 2, 10] as const;

/** Values outside this range are not gaps a model can hold (below float64 at the model's size) or are not near-miss tolerances. */
const LOWEST = 1e-15;
const HIGHEST = 0.05;

/** A dimensionless tolerance whose name says it compares directions. */
const ANGLE_NAME = /parallel|angle|angular|sin|dot|cos|align|tangent|turn|twist/i;
/** A tolerance on a squared quantity. */
const SQUARED_NAME = /sq$|_sq|sinsq|lengthsq/i;

/** How `entry`'s value becomes a gap, or `null` when it does not. */
function kindOf(entry: ToleranceEntry): StraddleKind | null {
    if (entry.key === 'TINY' || entry.key === 'REFERENCE_SIZE') return null;
    if (entry.dimension === 'length') return 'length';
    if (entry.dimension === 'angle') return 'angle';
    if (entry.dimension && entry.dimension !== 'none') return null;
    return ANGLE_NAME.test(entry.key) ? 'angle' : 'relative';
}

/**
 * Every tolerance the kernel names, grouped by kind and value: the
 * basis, the user's settings, the kernel's table, the scale-relative
 * ratios and the named constants (`describeToleranceModel`). A squared
 * tolerance is straddled at its root. Sorted by kind, then value.
 * @internal
 */
export function straddleTolerances(): StraddleTolerance[] {
    const groups = new Map<string, StraddleTolerance>();
    for (const entry of describeToleranceModel()) {
        const kind = kindOf(entry);
        if (!kind) continue;
        const value = SQUARED_NAME.test(entry.key) ? Math.sqrt(entry.value) : entry.value;
        if (!(value >= LOWEST && value <= HIGHEST)) continue;
        const key = `${kind}:${value}`;
        const g = groups.get(key) ?? { kind, value, names: [] };
        g.names.push(`${entry.layer}/${entry.key}`);
        groups.set(key, g);
    }
    const order: StraddleKind[] = ['length', 'relative', 'angle'];
    return [...groups.values()].sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || a.value - b.value);
}

/**
 * Where two solids meet:
 * - `face`: B beside A, face to face, B's face offset to cover part of A's;
 * - `corner`: B on A's far corner, corner to corner;
 * - `edge`: B along A's far vertical edge, edge to edge;
 * - `tangent`: a cylinder whose wall touches A's side along a line;
 * - `coaxial`: a cylinder inside another of the same axis, radii a gap apart;
 * - `axis`: two cylinders of one radius whose axes are a gap apart;
 * - `pull-to-face`: A's side pulled to stop a gap short of B's facing side;
 * - `push-to-plane`: A's top pushed down to a gap off the plane of B's lower top.
 * An `angle` tolerance turns B instead (`twist-face`: B face to face with A,
 * turned; `twist-stack`: B on A's top, turned).
 * @internal
 */
export type StraddleTemplate = 'face' | 'corner' | 'edge' | 'tangent' | 'coaxial' | 'axis' | 'pull-to-face' | 'push-to-plane' | 'twist-face' | 'twist-stack';

/**
 * What runs across the gap: a Boolean of A with B (each in a mesh of its
 * own), or both made as loose shells in one mesh (`same-mesh`) and A's
 * side then pulled into B.
 * @internal
 */
export type StraddleVerb = 'unite' | 'subtract' | 'intersect' | 'same-mesh';

/** @internal */
const LENGTH_TEMPLATES: readonly StraddleTemplate[] = ['face', 'corner', 'edge', 'tangent', 'coaxial', 'axis', 'pull-to-face', 'push-to-plane'];
/** @internal */
const ANGLE_TEMPLATES: readonly StraddleTemplate[] = ['twist-face', 'twist-stack'];
/** @internal */
const STRADDLE_VERBS: readonly StraddleVerb[] = ['unite', 'subtract', 'intersect', 'same-mesh'];

/**
 * One case: what it straddles, and the steps that build and cut it.
 * @internal
 */
export interface StraddleCase {
    tolerance: string;
    kind: StraddleKind;
    value: number;
    multiple: number;
    /** +1: the gap opens the solids apart; -1: they overlap by it. */
    sign: 1 | -1;
    template: StraddleTemplate;
    verb: StraddleVerb;
    /** The gap in model units, or the turn in radians. */
    gap: number;
    steps: VerbStep[];
}

/** The grid step of the verb fuzzer, in model units. */
const GRID = 0.5;
/** A's box, 4 grid steps a side (2 units): the operands' size a `relative` tolerance is taken of. */
const SIZE = 4;
/** The diagonal of A's box, model units. */
const DIAGONAL = Math.sqrt(3) * SIZE * GRID;

/** A box in a mesh of its own, or the root's. */
const box = (root: boolean, at: [number, number, number], size: [number, number, number], nudge?: [number, number, number], twist?: number): VerbStep =>
    ({ op: 'box', root, at, size, turn: 0, jitter: 0, ...(nudge ? { nudge } : {}), ...(twist ? { twist } : {}) });
const cylinder = (root: boolean, at: [number, number, number], radius: number, height: number, nudge?: [number, number, number], grow?: number): VerbStep =>
    ({ op: 'cylinder', root, at, radius, height, axis: 0, wedge: 0, jitter: 0, ...(nudge ? { nudge } : {}), ...(grow ? { grow } : {}) });

/**
 * The two solids of `template`, `gap` apart (model units, or radians for
 * a twist), A first: in meshes of their own, or both in the root's.
 */
function place(template: StraddleTemplate, gap: number, root: boolean): VerbStep[] {
    const A = box(root, [0, 0, 0], [SIZE, SIZE, SIZE]);
    switch (template) {
        case 'face': return [A, box(root, [SIZE, 1, 1], [SIZE, SIZE, SIZE], [gap, 0, 0])];
        case 'corner': return [A, box(root, [SIZE, SIZE, SIZE], [SIZE, SIZE, SIZE], [gap, gap, gap])];
        case 'edge': return [A, box(root, [SIZE, SIZE, 1], [SIZE, SIZE, 2], [gap, gap, 0])];
        // Radius 4 grid steps is 1 unit: its axis at x = 3 puts its wall on A's side at x = 2.
        case 'tangent': return [A, cylinder(root, [SIZE + 2, 2, 1], SIZE, 2, [gap, 0, 0])];
        // Radius 2 grid steps is 0.5; grown by 0.5 less the gap, the inner wall is the gap inside the outer.
        case 'coaxial': return [cylinder(root, [2, 2, 0], SIZE, SIZE), cylinder(root, [2, 2, 1], 2, 2, undefined, 0.5 - gap)];
        case 'axis': return [cylinder(root, [2, 2, 0], SIZE, SIZE), cylinder(root, [2, 2, 1], SIZE, 2, [gap, 0, 0])];
        // B one grid step away; A's side pulled by that step less the gap.
        case 'pull-to-face': return [A, box(root, [SIZE + 1, 0, 0], [SIZE, SIZE, SIZE]), { op: 'push', face: 0, steps: 1, reach: 0, facing: [1, 0, 0], extra: -gap }];
        // B half as tall; A's top pushed down to B's top's plane, short of it by the gap.
        case 'push-to-plane': return [A, box(root, [SIZE, 0, 0], [SIZE, SIZE, SIZE / 2]), { op: 'push', face: 0, steps: -2, reach: 0, facing: [0, 0, 1], extra: gap }];
        case 'twist-face': return [A, box(root, [SIZE, 1, 0], [SIZE, SIZE, SIZE], undefined, gap)];
        case 'twist-stack': return [A, box(root, [1, 1, SIZE], [SIZE / 2, SIZE / 2, SIZE / 2], undefined, gap)];
    }
}

/**
 * The case for one tolerance at one multiple, side, template and verb.
 * @internal
 */
export function straddleCase(t: StraddleTolerance, multiple: number, sign: 1 | -1, template: StraddleTemplate, verb: StraddleVerb): StraddleCase {
    const unit = t.kind === 'relative' ? t.value * DIAGONAL : t.value;
    const gap = sign * multiple * unit;
    const root = verb === 'same-mesh';
    const steps = place(template, gap, root);
    if (verb === 'same-mesh') {
        // A's side, pulled a grid step into whatever lies beyond it.
        steps.push({ op: 'push', face: 0, steps: 1, reach: 0, facing: [1, 0, 0] });
    } else {
        // A is the first mesh of its own; B the other solid.
        steps.push({ op: 'combine', kind: verb, a: 0, b: 0 });
    }
    return { tolerance: t.names.join(' '), kind: t.kind, value: t.value, multiple, sign, template, verb, gap, steps };
}

/**
 * Every case, in a fixed order: each tolerance, each multiple (0 once, on
 * no side), each side, each template of its kind, each verb.
 * @internal
 */
export function straddleCases(tolerances: readonly StraddleTolerance[] = straddleTolerances()): StraddleCase[] {
    const out: StraddleCase[] = [];
    for (const t of tolerances) {
        const templates = t.kind === 'angle' ? ANGLE_TEMPLATES : LENGTH_TEMPLATES;
        for (const multiple of MULTIPLES) {
            for (const sign of multiple === 0 ? [1 as const] : [1 as const, -1 as const]) {
                for (const template of templates) {
                    for (const verb of STRADDLE_VERBS) out.push(straddleCase(t, multiple, sign, template, verb));
                }
            }
        }
    }
    return out;
}

/**
 * A random case, for a hunt: a tolerance (each kind and value equally
 * likely), a multiple, a side, a template and a verb.
 * @internal
 */
export function arbStraddleCase(tolerances: readonly StraddleTolerance[] = straddleTolerances()): fc.Arbitrary<StraddleCase> {
    return fc.record({
        t: fc.constantFrom(...tolerances),
        multiple: fc.constantFrom(...MULTIPLES),
        sign: fc.constantFrom(1 as const, -1 as const),
        pick: fc.nat({ max: 1 << 16 }),
        verb: fc.constantFrom(...STRADDLE_VERBS),
    }).map(({ t, multiple, sign, pick, verb }) => {
        const templates = t.kind === 'angle' ? ANGLE_TEMPLATES : LENGTH_TEMPLATES;
        return straddleCase(t, multiple, sign, templates[pick % templates.length], verb);
    });
}
