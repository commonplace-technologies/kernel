/**
 * Plan 202 K7, §6 rule 5 (2026-11-25): a sheet keeps its identity, not just
 * its faces.
 *
 * A face's developability certificate cannot tell a rigid Fold (an
 * isometry of the whole sheet, crease pattern unchanged) from a Move with
 * ADR-100 auto-fold: there every panel stays flat and `constructed`, but
 * side lengths change, and the object no longer folds from the sheet it
 * was. This module holds the sheet-level part:
 *
 * - {@link sheetReferenceOf}: a sheet's reference, the length of every
 *   panel side and the angle at every panel corner, taken from a
 *   {@link FoldSheet} (any state a rigid fold reached has the same ones as
 *   the flat sheet, so the reference can be taken at the last Fold);
 * - {@link checkSheetIsometry}: after an edit, whether the model still has
 *   that sheet, up to an isometry; else the stated loss, "no longer folds
 *   from its sheet", with the worst miss;
 * - {@link certifyFoldIsometry}: a Fold's result checked against its
 *   start, so that a true fold is certified rather than inferred.
 *
 * Each panel's own certificate is untouched: the loss is the sheet's.
 *
 * @module
 */
import type { KernelQuery } from '../half-edge/KernelQuery';
import { readFoldSheet, type FoldSheet, type FoldSheetRefusal } from './FoldSheet';
import { SHEET_ISOMETRY_ANGLE, SHEET_ISOMETRY_REL } from '../math/tolerances/folding';
import { hypot3 } from '../math/hypot';
import * as libm from '../math/fdlibm';

/**
 * A sheet's reference: what an isometry keeps. Sides and corners are
 * listed panel by panel, outline then holes, each loop in its own order.
 * @internal
 */
export interface SheetReference {
    readonly panelIds: readonly string[];
    readonly vertexIds: readonly string[];
    /** Each panel's loops (outline first), as vertex indices. */
    readonly panelLoops: readonly (readonly (readonly number[])[])[];
    /** Side `k` of a loop runs from its vertex `k` to `k + 1`, flat across the panels. */
    readonly sideLengths: Float64Array;
    /** The angle at each loop corner, radians, in the same order as the sides. */
    readonly cornerAngles: Float64Array;
    /** Size of the sheet: the length the tolerances scale by. */
    readonly scale: number;
}

/**
 * The stated loss: what is no longer kept.
 * @internal
 */
export const SHEET_ISOMETRY_LOSS = 'no longer folds from its sheet';

/**
 * The answer of {@link checkSheetIsometry}.
 * - `kept`: every side and corner is the reference's to tolerance.
 * - `lost`: a side or a corner moved; `worst` names it and by how much
 *   (a length for a side, radians for a corner).
 * - `sheet-changed`: a panel or vertex of the reference is gone, or a
 *   panel's outline is no longer the same vertices: the sheet was cut or
 *   rebuilt, and is not the reference's to judge.
 * @internal
 */
export type SheetIsometryVerdict =
    | { readonly status: 'kept'; readonly worstLength: number; readonly worstAngle: number }
    | {
        readonly status: 'lost';
        readonly loss: typeof SHEET_ISOMETRY_LOSS;
        readonly worst: { readonly kind: 'side' | 'corner'; readonly panelId: string; readonly vertexId: string; readonly miss: number };
    }
    | { readonly status: 'sheet-changed'; readonly detail: string };

type Read = (i: number) => readonly [number, number, number];

function loopsOf(sheet: Pick<FoldSheet, 'panelVertices' | 'panelHoles'>, p: number): (readonly number[])[] {
    return [sheet.panelVertices[p], ...sheet.panelHoles[p]];
}

/** Every side length and corner angle, loop by loop, read through `at`. */
function measure(loops: readonly (readonly (readonly number[])[])[], at: Read): { sides: Float64Array; corners: Float64Array } {
    let n = 0;
    for (const panel of loops) for (const loop of panel) n += loop.length;
    const sides = new Float64Array(n);
    const corners = new Float64Array(n);
    let k = 0;
    for (const panel of loops) {
        for (const loop of panel) {
            const m = loop.length;
            for (let i = 0; i < m; i++) {
                const a = at(loop[(i + m - 1) % m]);
                const b = at(loop[i]);
                const c = at(loop[(i + 1) % m]);
                const ux = a[0] - b[0], uy = a[1] - b[1], uz = a[2] - b[2];
                const vx = c[0] - b[0], vy = c[1] - b[1], vz = c[2] - b[2];
                sides[k] = hypot3(vx, vy, vz);
                // atan2(|u × v|, u · v): accurate at every angle, unlike acos.
                const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
                corners[k] = libm.atan2(hypot3(cx, cy, cz), ux * vx + uy * vy + uz * vz);
                k++;
            }
        }
    }
    return { sides, corners };
}

/**
 * The reference of `sheet`: its sides and corners at the state it was read
 * in. Take it from the flat sheet, or from any state a rigid fold reached.
 * @internal
 */
export function sheetReferenceOf(sheet: FoldSheet): SheetReference {
    const panelLoops = sheet.panelIds.map((_, p) => loopsOf(sheet, p));
    const pos = sheet.positions;
    const { sides, corners } = measure(panelLoops, (i) => [pos[3 * i], pos[3 * i + 1], pos[3 * i + 2]]);
    return {
        panelIds: [...sheet.panelIds],
        vertexIds: [...sheet.vertexIds],
        panelLoops,
        sideLengths: sides,
        cornerAngles: corners,
        scale: sheet.scale,
    };
}

/**
 * Does the model `q` still hold the sheet `ref` describes, up to an
 * isometry? Reads only positions and each panel's loops; the panels need
 * not be flat (a panel bent out of its plane changes a corner).
 * @internal
 */
export function checkSheetIsometry(ref: SheetReference, q: KernelQuery): SheetIsometryVerdict {
    for (let p = 0; p < ref.panelIds.length; p++) {
        const face = q.face(ref.panelIds[p]);
        if (!face) return { status: 'sheet-changed', detail: /* internal */ `panel ${ref.panelIds[p]} is gone` };
        const loops = [face.outline, ...face.holes];
        const want = ref.panelLoops[p];
        const same = loops.length === want.length
            && loops.every((l, li) => sameCycle(l, want[li].map((i) => ref.vertexIds[i])));
        if (!same) return { status: 'sheet-changed', detail: /* internal */ `panel ${ref.panelIds[p]} has other corners` };
    }
    const now: (readonly [number, number, number])[] = [];
    for (const id of ref.vertexIds) {
        const v = q.position(id);
        if (!v) return { status: 'sheet-changed', detail: /* internal */ `vertex ${id} is gone` };
        now.push([v[0], v[1], v[2]]);
    }
    const { sides, corners } = measure(ref.panelLoops, (i) => now[i]);
    const lengthBand = SHEET_ISOMETRY_REL * ref.scale;
    let worstLength = 0;
    let worstAngle = 0;
    let worst: { kind: 'side' | 'corner'; k: number; miss: number } | null = null;
    for (let k = 0; k < sides.length; k++) {
        const dl = Math.abs(sides[k] - ref.sideLengths[k]);
        const da = Math.abs(corners[k] - ref.cornerAngles[k]);
        worstLength = Math.max(worstLength, dl);
        worstAngle = Math.max(worstAngle, da);
        // Rank misses by their share of the band, so a side and a corner compare.
        if (dl > lengthBand && (!worst || dl / lengthBand > worst.miss / bandOf(worst.kind, lengthBand))) worst = { kind: 'side', k, miss: dl };
        if (da > SHEET_ISOMETRY_ANGLE && (!worst || da / SHEET_ISOMETRY_ANGLE > worst.miss / bandOf(worst.kind, lengthBand))) worst = { kind: 'corner', k, miss: da };
    }
    if (!worst) return { status: 'kept', worstLength, worstAngle };
    const at = cornerAt(ref, worst.k);
    return {
        status: 'lost',
        loss: SHEET_ISOMETRY_LOSS,
        worst: { kind: worst.kind, panelId: ref.panelIds[at.panel], vertexId: ref.vertexIds[at.vertex], miss: worst.miss },
    };
}

function bandOf(kind: 'side' | 'corner', lengthBand: number): number {
    return kind === 'side' ? lengthBand : SHEET_ISOMETRY_ANGLE;
}

/** The panel and the corner vertex of entry `k`. */
function cornerAt(ref: SheetReference, k: number): { panel: number; vertex: number } {
    let n = 0;
    for (let p = 0; p < ref.panelLoops.length; p++) {
        for (const loop of ref.panelLoops[p]) {
            if (k < n + loop.length) return { panel: p, vertex: loop[k - n] };
            n += loop.length;
        }
    }
    throw new Error('cornerAt: out of range');
}

/** Are `a` and `b` the same cycle of ids, from any start, either way round? */
function sameCycle(a: readonly string[], b: readonly string[]): boolean {
    if (a.length !== b.length) return false;
    const n = a.length;
    if (n === 0) return true;
    const s = b.indexOf(a[0]);
    if (s < 0) return false;
    const fwd = a.every((id, i) => id === b[(s + i) % n]);
    return fwd || a.every((id, i) => id === b[(s - i + n) % n]);
}

/**
 * The answer of {@link certifyFoldIsometry}: the Fold's result certified
 * an isometry of its start, with the reference to keep; or the verdict
 * that says why not, or why the start is no sheet.
 * @internal
 */
export type FoldIsometryCertificate =
    | { readonly ok: true; readonly reference: SheetReference }
    | { readonly ok: false; readonly reason: FoldSheetRefusal | 'not-isometric' | 'sheet-changed'; readonly verdict?: SheetIsometryVerdict };

/**
 * Certify that `after` (the model once a Fold ran) holds the sheet
 * `faceIds` made in `before`, up to an isometry. The reference returned is
 * the one later edits are checked against (§6 rule 5: Fold results
 * certify isometry explicitly).
 * @internal
 */
export function certifyFoldIsometry(before: KernelQuery, after: KernelQuery, faceIds: readonly string[]): FoldIsometryCertificate {
    const read = readFoldSheet(before, faceIds);
    if (!read.ok) return { ok: false, reason: read.reason };
    const reference = sheetReferenceOf(read.sheet);
    const verdict = checkSheetIsometry(reference, after);
    if (verdict.status === 'kept') return { ok: true, reference };
    return { ok: false, reason: verdict.status === 'lost' ? 'not-isometric' : 'sheet-changed', verdict };
}
