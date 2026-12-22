/**
 * Where each layer of a sheet folded flat is drawn.
 * Folded flat, a sheet's panels lie in one plane, so the viewport cannot
 * tell which is on top and draws them fighting in the depth buffer. The
 * order is the sheet's layer order (`LayerOrder.ts`); this turns it into
 * a small lift per panel, off the ground panel's plane along its front,
 * by its rank in the stack. Display only: nothing is stored or moved in
 * the model (ADR-091), and a sheet with no order (not flat-foldable, or
 * undecided) is drawn as it is.
 *
 * A crease folded exactly shut does not say from its panels which way it
 * was folded (its angle reads ±π either way): the sheet's stored fold
 * steps say (`FoldSequence.foldStepsOn`), or else its mark. A shut crease
 * with neither leaves its sheet drawn as it is.
 *
 * @module
 */
import type { KernelQuery } from '../half-edge/KernelQuery';
import { MOUNTAIN_SIGN, readFoldSheet, type FoldSheet } from './FoldSheet';
import { LAYER_CHECK_MAX_PANELS } from './LayerOrder';
import { layerOrderFromSteps } from './LayerHistory';
import { foldStepsOn } from './FoldSequence';
import { FOLD_FLAT_ANGLE, FOLD_LAYER_LIFT_REL, FOLD_STEP_ANGLE } from '../math/tolerances/folding';
import * as libm from '../math/fdlibm';

/** A displacement, `x, y, z`. */
type Lift = readonly [number, number, number];

/**
 * How far each face and edge of the model's flat-folded sheets is drawn
 * off where it is, by id. Faces and edges not in a stack are absent.
 * @internal
 */
export interface LayerLifts {
    readonly faces: ReadonlyMap<string, Lift>;
    readonly edges: ReadonlyMap<string, Lift>;
}

/**
 * The lifts that draw each sheet of the model folded flat in its layer
 * order. Reads only open bodies small enough for the layer check
 * (`LAYER_CHECK_MAX_PANELS`) with a crease folded shut.
 * @internal
 */
export function foldedLayerLifts(q: KernelQuery): LayerLifts {
    const faces = new Map<string, Lift>();
    const edges = new Map<string, Lift>();
    for (const body of q.bodies()) {
        if (body.closed || body.faceIds.length < 2 || body.faceIds.length > LAYER_CHECK_MAX_PANELS) continue;
        if (!hasShutCrease(q, body.edgeIds)) continue;
        const read = readFoldSheet(q, body.faceIds);
        if (read.ok) liftSheet(q, read.sheet, faces, edges);
    }
    return { faces, edges };
}

/** Whether a two-faced edge of `edgeIds` has its faces back to back. */
function hasShutCrease(q: KernelQuery, edgeIds: readonly string[]): boolean {
    const shut = -libm.cos(FOLD_FLAT_ANGLE);
    for (const id of edgeIds) {
        const e = q.edge(id);
        if (!e || e.faceIds.length !== 2) continue;
        const a = q.face(e.faceIds[0])?.normal, b = q.face(e.faceIds[1])?.normal;
        if (a && b && a[0] * b[0] + a[1] * b[1] + a[2] * b[2] < shut) return true;
    }
    return false;
}

/**
 * Each crease's fold angle now, a shut one signed by the sheet's last
 * stored step or its mark; `null` when a shut crease has neither.
 * @internal
 */
export function flatFoldAngles(q: KernelQuery, sheet: FoldSheet): Float64Array | null {
    const last = foldStepsOn(q, sheet)?.at(-1)?.angles;
    const angles = new Float64Array(sheet.creases.length);
    for (let c = 0; c < sheet.creases.length; c++) {
        const crease = sheet.creases[c];
        if (Math.abs(Math.abs(crease.angle0) - Math.PI) > FOLD_STEP_ANGLE) {
            angles[c] = crease.angle0;
        } else if (last && Math.abs(Math.abs(last[c]) - Math.PI) <= FOLD_STEP_ANGLE) {
            angles[c] = Math.sign(last[c]) * Math.PI;
        } else if (crease.mark) {
            angles[c] = (crease.mark.kind === 'mountain' ? MOUNTAIN_SIGN : -MOUNTAIN_SIGN) * Math.PI;
        } else {
            return null;
        }
    }
    return angles;
}

/**
 * Each panel's rank in the stack (0 at the bottom): one more than the
 * highest panel under it. `null` if the order has a cycle (it never
 * should: `layerOrder` keeps three panels over one place acyclic).
 * @internal
 */
export function stackRanks(n: number, above: ReadonlyMap<string, number>): number[] | null {
    const ups: number[][] = Array.from({ length: n }, () => []);
    const under = new Array<number>(n).fill(0);
    for (const [key, top] of above) {
        const [i, j] = key.split(',').map(Number);
        const bottom = top === i ? j : i;
        ups[bottom].push(top);
        under[top]++;
    }
    const rank = new Array<number>(n).fill(0);
    const ready: number[] = [];
    for (let p = 0; p < n; p++) if (under[p] === 0) ready.push(p);
    let seen = 0;
    while (ready.length) {
        const p = ready.pop()!;
        seen++;
        for (const t of ups[p]) {
            rank[t] = Math.max(rank[t], rank[p] + 1);
            if (--under[t] === 0) ready.push(t);
        }
    }
    return seen === n ? rank : null;
}

function liftSheet(q: KernelQuery, sheet: FoldSheet, faces: Map<string, Lift>, edges: Map<string, Lift>): void {
    const angles = flatFoldAngles(q, sheet);
    if (!angles) return;
    // The creases alone may allow more than one order; the stored steps
    // say which the sheet was folded to.
    const n0 = sheet.panelNormals;
    const order = layerOrderFromSteps(sheet, sheet.positions, angles, 0, foldStepsOn(q, sheet), { up: [n0[0], n0[1], n0[2]] });
    if (order.verdict !== 'order') return;
    const rank = stackRanks(sheet.panelIds.length, order.above);
    if (!rank) return;
    const n = sheet.panelNormals;
    const step = FOLD_LAYER_LIFT_REL * sheet.scale;
    // Each edge is drawn with the highest of its panels, so it shows over both.
    const edgeRank = new Map<string, number>();
    for (let p = 0; p < sheet.panelIds.length; p++) {
        const r = rank[p] - rank[0];
        if (r !== 0) faces.set(sheet.panelIds[p], [n[0] * r * step, n[1] * r * step, n[2] * r * step]);
        for (const e of q.face(sheet.panelIds[p])?.edgeIds ?? []) {
            const was = edgeRank.get(e);
            if (was === undefined || r > was) edgeRank.set(e, r);
        }
    }
    for (const [e, r] of edgeRank) if (r !== 0) edges.set(e, [n[0] * r * step, n[1] * r * step, n[2] * r * step]);
}
