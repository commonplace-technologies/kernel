/**
 * The layer order of a sheet folded flat, read from how it was folded.
 *
 * A crease pattern with its mountains and valleys does not always fix
 * the order of its layers: two flaps folded on top of one another from
 * opposite ends of one line may lie either over the other, and the
 * layer order's search (`LayerOrder.ts`) takes the first order it finds.
 * The sheet's stored fold steps (`FoldSequence.foldStepsOn`) say which
 * it is: replaying them from the flat sheet, each flat state's order
 * follows from the one before it and the way the panels moved between
 * them.
 *
 * - Two panels that moved together (the same rigid motion between the
 *   two flat states) keep their order, reversed when they turned over.
 * - Two that moved apart lie in the order they came to each other from:
 *   one that came down on the other from its front lies on its front.
 *   Where each came from is read where they stand in the last stored
 *   state before the flat one, or, when there is none (a layer fold, a
 *   half turn about a line), halfway there.
 *
 * These go to the layer order as known pairs. A state whose known pairs
 * break the order's constraints (a history that passed panels through
 * one another) takes the order without them, as before.
 *
 * Nothing is stored (ADR-091): the order is derived again on demand.
 *
 * @module
 */
import type { FoldSheet } from './FoldSheet';
import type { FoldStep } from './FoldSequence';
import { layerOrder, type LayerOrderOptions, type LayerOrderResult } from './LayerOrder';
import { RigidFoldSolver } from './RigidFoldSolver';
import { FOLD_CONTACT_GAP, FOLD_STEP_ANGLE, SHEET_ISOMETRY_REL } from '../math/tolerances/folding';
import { hypot3 } from '../math/hypot';

/** A flat state of the replay: each panel's rigid motion since the sheet was read, 12 each, and the order. */
interface FlatState {
    readonly motion: Float64Array;
    readonly above: ReadonlyMap<string, number>;
}

/**
 * The layer order of `sheet` folded flat at `positions` with crease
 * angles `angles`, as {@link layerOrder}, with the pairs the stored fold
 * `steps` decide (the last of them this state) known. Without steps, or
 * when they do not replay to this state, the order alone.
 * @internal
 */
export function layerOrderFromSteps(
    sheet: FoldSheet,
    positions: Float64Array,
    angles: Float64Array,
    ground: number,
    steps: readonly FoldStep[] | null | undefined,
    options: LayerOrderOptions & { readonly up: readonly [number, number, number] },
): LayerOrderResult {
    const known = steps?.length ? replayedOrder(sheet, angles, ground, steps, options.up) : null;
    if (known) {
        const fixed = new Map(known);
        for (const [k, v] of options.fixed ?? []) fixed.set(k, v);
        const r = layerOrder(sheet, positions, angles, ground, { ...options, fixed });
        if (r.verdict === 'order') return r;
    }
    return layerOrder(sheet, positions, angles, ground, options);
}

/**
 * The order of the last of `steps` replayed from the flat sheet, or null
 * when it is not flat, not the state `angles` gives, or a step does not
 * replay (its loops do not close, or a flat state has no order).
 */
function replayedOrder(
    sheet: FoldSheet,
    angles: Float64Array,
    ground: number,
    steps: readonly FoldStep[],
    up: readonly [number, number, number],
): ReadonlyMap<string, number> | null {
    const last = steps[steps.length - 1].angles;
    for (let c = 0; c < angles.length; c++) if (Math.abs(last[c] - angles[c]) > FOLD_STEP_ANGLE) return null;
    if (!isFlat(last)) return null;
    const n = sheet.panelIds.length;
    const solver = new RigidFoldSolver(sheet, { ground });
    const pose = (a: Float64Array): { motion: Float64Array; positions: Float64Array } | null => {
        if (solver.pose(a) > FOLD_STEP_ANGLE) return null;
        const motion = new Float64Array(n * 12);
        for (let p = 0; p < n; p++) motion.set(solver.panelMotion(p), p * 12);
        return { motion, positions: solver.positions() };
    };
    const flat0 = pose(new Float64Array(angles.length));
    if (!flat0) return null;
    let prev: FlatState = { motion: flat0.motion, above: new Map() };
    let prevAngles: Float64Array = new Float64Array(angles.length);
    let approach: Float64Array | null = null;
    for (const step of steps) {
        const now = pose(step.angles);
        if (!now) return null;
        if (!isFlat(step.angles)) {
            approach = now.motion;
            continue;
        }
        if (!approach) {
            const mid = Float64Array.from(step.angles, (a, c) => (a + prevAngles[c]) / 2);
            approach = pose(mid)?.motion ?? null;
        }
        const fixed = knownPairs(sheet, prev, now.motion, now.positions, approach, up);
        let order = layerOrder(sheet, now.positions, step.angles, ground, { up, fixed });
        if (order.verdict !== 'order') order = layerOrder(sheet, now.positions, step.angles, ground, { up });
        if (order.verdict !== 'order') return null;
        prev = { motion: now.motion, above: order.above };
        prevAngles = step.angles;
        approach = null;
    }
    return prev.above;
}

/** Whether every crease of `angles` is flat or shut. */
function isFlat(angles: Float64Array): boolean {
    for (const a of angles) if (Math.abs(a) > FOLD_STEP_ANGLE && Math.PI - Math.abs(a) > FOLD_STEP_ANGLE) return false;
    return true;
}

/**
 * The pairs of panels whose order the move from flat state `prev` to the
 * flat state at `motion` decides ({@link LayerHistory}), key `"i,j"`
 * (`i < j`), value the panel on top along `up`. `approach` is where the
 * panels stood on the way (null: unknown).
 */
function knownPairs(
    sheet: FoldSheet,
    prev: FlatState,
    motion: Float64Array,
    positions: Float64Array,
    approach: Float64Array | null,
    up: readonly [number, number, number],
): Map<string, number> {
    const n = sheet.panelIds.length;
    const rest = sheet.positions;
    const same = SHEET_ISOMETRY_REL * sheet.scale;
    const off = FOLD_CONTACT_GAP * sheet.scale;
    const o = sheet.panelVertices[0][0] * 3;
    const height0 = positions[o] * up[0] + positions[o + 1] * up[1] + positions[o + 2] * up[2];
    // Each panel's box across `up`, where it lies now, to skip pairs that cannot overlap.
    const box = sheet.panelVertices.map((loop) => {
        const b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
        for (const v of loop) for (let a = 0; a < 3; a++) {
            const x = positions[v * 3 + a];
            if (x < b[a]) b[a] = x;
            if (x > b[3 + a]) b[3 + a] = x;
        }
        return b;
    });
    const meet = (i: number, j: number) => {
        for (let a = 0; a < 3; a++) if (box[i][a] > box[j][3 + a] + off || box[j][a] > box[i][3 + a] + off) return false;
        return true;
    };
    // Whether panel `p` faces along `up` in the state at `m`.
    const facesUp = (m: Float64Array, p: number) => {
        const r = p * 12, k = p * 3, nr = sheet.panelNormals;
        const x = m[r] * nr[k] + m[r + 1] * nr[k + 1] + m[r + 2] * nr[k + 2];
        const y = m[r + 3] * nr[k] + m[r + 4] * nr[k + 1] + m[r + 5] * nr[k + 2];
        const z = m[r + 6] * nr[k] + m[r + 7] * nr[k + 1] + m[r + 8] * nr[k + 2];
        return x * up[0] + y * up[1] + z * up[2] >= 0;
    };
    const fixed = new Map<string, number>();
    const pt = new Float64Array(3), q = new Float64Array(3);
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
        if (!meet(i, j)) continue;
        const key = `${i},${j}`;
        // j's corners carried into i's frame as it lies now, from j and i as they stood in `from`.
        const carried = (from: Float64Array, v: number, out: Float64Array) => {
            apply(from, j, rest, v * 3, pt);
            unapply(from, i, pt, q);
            apply(motion, i, q, 0, out);
        };
        let together = true;
        for (const v of sheet.panelVertices[j]) {
            carried(prev.motion, v, pt);
            const d = hypot3(pt[0] - positions[v * 3], pt[1] - positions[v * 3 + 1], pt[2] - positions[v * 3 + 2]);
            if (d > same) { together = false; break; }
        }
        if (together) {
            const top = prev.above.get(key);
            if (top === undefined) continue;
            const turned = facesUp(prev.motion, i) !== facesUp(motion, i);
            fixed.set(key, turned ? (top === i ? j : i) : top);
            continue;
        }
        if (!approach) continue;
        // Where j came from, seen from i: the corner furthest off i's plane.
        let h = 0;
        for (const v of sheet.panelVertices[j]) {
            carried(approach, v, pt);
            const x = pt[0] * up[0] + pt[1] * up[1] + pt[2] * up[2] - height0;
            if (Math.abs(x) > Math.abs(h)) h = x;
        }
        if (Math.abs(h) > off) fixed.set(key, h > 0 ? j : i);
    }
    return fixed;
}

/** Point `src` at `s` carried by panel `p`'s motion in `m` (rotation row-major, then translation), into `out`. */
function apply(m: Float64Array, p: number, src: ArrayLike<number>, s: number, out: Float64Array): void {
    const r = p * 12, x = src[s], y = src[s + 1], z = src[s + 2];
    out[0] = m[r] * x + m[r + 1] * y + m[r + 2] * z + m[r + 9];
    out[1] = m[r + 3] * x + m[r + 4] * y + m[r + 5] * z + m[r + 10];
    out[2] = m[r + 6] * x + m[r + 7] * y + m[r + 8] * z + m[r + 11];
}

/** Point `src` carried back by panel `p`'s motion in `m` (its inverse: the transposed rotation), into `out`. */
function unapply(m: Float64Array, p: number, src: Float64Array, out: Float64Array): void {
    const r = p * 12;
    const x = src[0] - m[r + 9], y = src[1] - m[r + 10], z = src[2] - m[r + 11];
    out[0] = m[r] * x + m[r + 3] * y + m[r + 6] * z;
    out[1] = m[r + 1] * x + m[r + 4] * y + m[r + 7] * z;
    out[2] = m[r + 2] * x + m[r + 5] * y + m[r + 8] * z;
}
