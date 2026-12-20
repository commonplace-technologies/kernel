/**
 * ADR-123 D5 — the checks a crease pattern's interior vertices answer to,
 * as advice: a pattern that fails them still folds rigidly as far as the
 * mechanism goes, and many architectural patterns are not meant to fold
 * flat.
 *
 * - **Kawasaki**: a vertex folds flat only if its alternate sector angles
 *   each sum to 180°.
 * - **Maekawa**: a vertex folds flat only if its mountains and valleys
 *   differ by two. Checked only where every crease at the vertex is marked.
 * - **Developable**: a vertex of a sheet that was flat has sector angles
 *   summing to 360°. A rigid fold keeps them, so this holds or fails for
 *   good.
 *
 * - **Layers**: with every crease marked, the sheet
 *   folded flat by its marks has an order of its layers in which none
 *   passes through another (`LayerOrder`). This is the global check: a
 *   pattern can pass every local one and still fail it.
 *
 * Shown as advice in the Fold tool (a flag at each vertex that cannot fold
 * flat, and at each crease whose layers conflict) and answered headless
 * by {@link checkFlatFold}.
 *
 * @module
 */
import type { KernelQuery } from '../half-edge/KernelQuery';
import { MOUNTAIN_SIGN, readFoldSheet, type FoldSheet, type FoldSheetRefusal } from './FoldSheet';
import { FOLD_REFUSALS } from './planFold';
import { FOLD_CHECK_DEGREES, FOLD_STEP_ANGLE } from '../math/tolerances/folding';
import { RigidFoldSolver } from './RigidFoldSolver';
import { LAYER_CHECK_MAX_PANELS, layerOrder } from './LayerOrder';
import { hypot3 } from '../math/hypot';

/**
 * What a check found at one interior vertex.
 * @internal
 */
export interface FoldVertexProblem {
    /** The vertex. */
    readonly vertexId: string;
    /** The check it fails: Kawasaki's theorem, Maekawa's theorem, or developability. */
    readonly check: 'kawasaki' | 'maekawa' | 'developable';
    /** The amount it misses by: degrees for the angle checks, a count for Maekawa. */
    readonly by: number;
}

/** Angular tolerance for the checks, degrees. */
const ANGLE_TOLERANCE = FOLD_CHECK_DEGREES;

/**
 * The sector angles round interior vertex `k` (index into `sheet.interior`),
 * degrees, in ring order: the angle after each crease, inside the panel
 * after it.
 * @internal
 */
export function sectorAngles(sheet: FoldSheet, k: number): number[] {
    const v = sheet.interior[k];
    const ring = sheet.rings[k];
    const p = sheet.positions;
    const dir = (j: number): [number, number, number] => {
        const c = sheet.creases[ring[j].crease];
        const other = c.start === v ? c.end : c.start;
        const x = p[other * 3] - p[v * 3], y = p[other * 3 + 1] - p[v * 3 + 1], z = p[other * 3 + 2] - p[v * 3 + 2];
        const l = hypot3(x, y, z) || 1;
        return [x / l, y / l, z / l];
    };
    return ring.map((entry, j) => {
        const a = dir(j);
        const b = dir((j + 1) % ring.length);
        const n = sheet.panelNormals.subarray(entry.after * 3, entry.after * 3 + 3);
        // The ring turns clockwise seen from the front (a face's loop runs
        // counter-clockwise), so the sector runs from a to b about −n.
        const cx = b[1] * a[2] - b[2] * a[1], cy = b[2] * a[0] - b[0] * a[2], cz = b[0] * a[1] - b[1] * a[0];
        let t = Math.atan2(n[0] * cx + n[1] * cy + n[2] * cz, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]);
        if (t <= 0) t += 2 * Math.PI;
        return (t * 180) / Math.PI;
    });
}

/**
 * ADR-123 phase 3 — the interior vertices that hold a rigid sheet still:
 * those met by three creases or fewer. Three panels round a vertex make a
 * rigid corner (three closure equations, three angles: only flat solves
 * them), so a sheet with one cannot leave flat about it unless a panel
 * bends. Vertex ids.
 * @internal
 */
export function closedVertices(sheet: FoldSheet): string[] {
    return sheet.interior.flatMap((v, k) => (sheet.rings[k].length <= 3 ? [sheet.vertexIds[v]] : []));
}

/**
 * Every problem at the sheet's interior vertices.
 * @internal
 */
export function checkFoldSheet(sheet: FoldSheet): FoldVertexProblem[] {
    const problems: FoldVertexProblem[] = [];
    sheet.interior.forEach((v, k) => {
        const vertexId = sheet.vertexIds[v];
        const sectors = sectorAngles(sheet, k);
        const total = sectors.reduce((s, a) => s + a, 0);
        if (Math.abs(total - 360) > ANGLE_TOLERANCE) problems.push({ vertexId, check: 'developable', by: total - 360 });
        if (sectors.length % 2 === 1) {
            problems.push({ vertexId, check: 'kawasaki', by: 180 });
        } else {
            const alternate = sectors.reduce((s, a, j) => s + (j % 2 === 0 ? a : -a), 0);
            if (Math.abs(alternate) > ANGLE_TOLERANCE) problems.push({ vertexId, check: 'kawasaki', by: alternate / 2 });
        }
        const marks = sheet.rings[k].map((e) => sheet.creases[e.crease].mark);
        if (marks.every((m) => m !== undefined)) {
            const mountains = marks.filter((m) => m!.kind === 'mountain').length;
            const off = Math.abs(2 * mountains - marks.length) - 2;
            if (off !== 0) problems.push({ vertexId, check: 'maekawa', by: off });
        }
    });
    return problems;
}

/**
 * What {@link checkFlatFold} found: every vertex that cannot fold flat and
 * why, or why the faces are not a sheet.
 * @internal
 */
export type FlatFoldCheck =
    | {
        /** The faces are a sheet, and were checked. */
        readonly ok: true;
        /** Every vertex that cannot fold flat, and why. */
        readonly problems: readonly FoldVertexProblem[];
        /** Whether the layers of the sheet folded shut have an order. */
        readonly layers: GlobalFlatFold;
    }
    | {
        /** The faces are not a sheet. */
        readonly ok: false;
        /** Why, as a code. */
        readonly code: FoldSheetRefusal;
        /** Why, in a sentence. */
        readonly message: string;
    };

/**
 * Check the crease pattern of the sheet the faces `faceIds` make, flat or
 * folded: each interior vertex against Kawasaki, Maekawa (where every
 * crease at it is marked) and developability. Advice only: a sheet that
 * fails still folds as far as its mechanism goes. Refuses with the sheet's
 * reason (`not-flat`, `not-a-disk`, …) when the faces are not one.
 * @internal
 */
export function checkFlatFold(q: KernelQuery, faceIds: readonly string[]): FlatFoldCheck {
    const read = readFoldSheet(q, faceIds);
    if (!read.ok) return { ok: false, code: read.reason, message: FOLD_REFUSALS[read.reason] };
    return { ok: true, problems: checkFoldSheet(read.sheet), layers: globalFlatFold(read.sheet) };
}

/**
 * Whether the sheet folded flat by its marks has an order of its layers:
 * `flat-foldable`; `not-flat-foldable` with the edges
 * of the creases whose constraints conflict; `undecided` when the search
 * ran out of budget; or `not-checked` when a crease is unmarked, the
 * marks do not fold the sheet shut (a local check fails), or the sheet
 * has more panels than {@link LAYER_CHECK_MAX_PANELS}.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type GlobalFlatFold =
    | {
        /** The answer: the layers have an order. */
        readonly kind: 'flat-foldable';
        /** The same answer as `kind`. @deprecated Read `kind`. Removed in 0.2.0. */
        readonly verdict: 'flat-foldable';
    }
    | {
        /** The answer: the layers have no order. */
        readonly kind: 'not-flat-foldable';
        /** The same answer as `kind`. @deprecated Read `kind`. Removed in 0.2.0. */
        readonly verdict: 'not-flat-foldable';
        /** The edges of the creases whose constraints conflict. */
        readonly edgeIds: readonly string[];
    }
    | {
        /** The answer: the search ran out of budget. */
        readonly kind: 'undecided';
        /** The same answer as `kind`. @deprecated Read `kind`. Removed in 0.2.0. */
        readonly verdict: 'undecided';
    }
    | {
        /** The answer: the order was not looked for. */
        readonly kind: 'not-checked';
        /** The same answer as `kind`. @deprecated Read `kind`. Removed in 0.2.0. */
        readonly verdict: 'not-checked';
        /** Why it was not checked: a crease is unmarked, the sheet will not fold shut locally, or it has too many panels. */
        readonly why: 'unmarked' | 'local' | 'large';
    };

/**
 * {@link GlobalFlatFold} for `sheet`: its marks folded shut from the
 * sheet as it is, each crease to ±180° by its kind, then
 * `LayerOrder.layerOrder`.
 * @internal
 */
export function globalFlatFold(sheet: FoldSheet): GlobalFlatFold {
    if (!sheet.creases.length || sheet.creases.some((c) => !c.mark)) return { kind: 'not-checked', verdict: 'not-checked', why: 'unmarked' };
    if (sheet.panelIds.length > LAYER_CHECK_MAX_PANELS) return { kind: 'not-checked', verdict: 'not-checked', why: 'large' };
    const angles = Float64Array.from(sheet.creases, (c) => (c.mark!.kind === 'mountain' ? MOUNTAIN_SIGN : -MOUNTAIN_SIGN) * Math.PI);
    const solver = new RigidFoldSolver(sheet, { ground: 0 });
    if (solver.pose(angles) > FOLD_STEP_ANGLE) return { kind: 'not-checked', verdict: 'not-checked', why: 'local' };
    const r = layerOrder(sheet, solver.positions(), angles, 0);
    switch (r.verdict) {
        case 'order': return { kind: 'flat-foldable', verdict: 'flat-foldable' };
        case 'not-flat-foldable': return { kind: 'not-flat-foldable', verdict: 'not-flat-foldable', edgeIds: r.creases.map((c) => sheet.creases[c].edgeId) };
        case 'undecided': return { kind: 'undecided', verdict: 'undecided' };
        default: return { kind: 'not-checked', verdict: 'not-checked', why: 'local' };
    }
}
