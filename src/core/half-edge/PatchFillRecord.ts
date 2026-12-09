import { kernelPart } from '../kernelPart';
import type { Vector3 } from '../math/linear';
import type { EdgeCurve } from './EdgeCurve';
import type { HalfEdgeMesh } from './HalfEdgeMesh';

/**
 * ADR-117 D4 — a patch keeps being the fill of its frame. The face a fill
 * made (`PatchFill.fillFrameWithPatch`) is recorded by the half-edge its
 * net is laid from, and after a command that moved a corner or changed a
 * side's curve, the fill is regenerated on the frame as it is now, with
 * the class the frame now admits (D6). This is the recorded-rule
 * mechanism of D4: the band-4 records' seam (ADR-091), after the curve
 * pass, so the sides the fill reads are the re-fitted curves. A frame that
 * is no longer four sides (a side split, a face merged), or that the fill
 * refuses, drops the record and the face keeps its surface: ordinary
 * geometry.
 *
 * This module (the record, its save, its baseline) is on first paint; the
 * regeneration is `PatchFill.ts`, which a document carrying a record starts
 * loading.
 * @internal
 */
export interface PatchFillRecord {
    /** The half-edge of the face's outer loop the net's `v = 0` side runs along. */
    readonly start: string;
}

/**
 * Each record's frame before a command: the side curves and corner
 * positions, in loop order from `start`.
 * @internal
 */
export type PatchFillBaseline = ReadonlyMap<string, readonly (EdgeCurve | Vector3)[]>;

/** @internal */
export interface PatchFillReconciliation {
    readonly id: string;
    readonly outcome: 'refit' | 'demoted';
    /** For a demotion, why: `stale` (the face or its start is gone), `not-a-frame`, or the fill's refusal. */
    readonly reason?: string;
}

type Reconcile = (mesh: HalfEdgeMesh, baseline: PatchFillBaseline) => PatchFillReconciliation[];

let reconcileImpl: Reconcile | null = null;

/** Load (once) the reconcile; it registers itself as it evaluates. */
const reconcilePart = kernelPart('patch-fill-reconcile', () => import('./PatchFill'), () => reconcileImpl !== null);

/** @internal */
export function registerPatchFillReconcile(reconcile: Reconcile): void {
    reconcileImpl = reconcile;
}

function reconcileOrNull(): Reconcile | null {
    if (!reconcileImpl) void reconcilePart().catch(() => undefined);
    return reconcileImpl;
}

/** @internal */
export function capturePatchFills(mesh: HalfEdgeMesh): PatchFillBaseline | undefined {
    if (mesh.records.patchFills.size === 0) return undefined;
    const out = new Map<string, (EdgeCurve | Vector3)[]>();
    for (const [id, rec] of mesh.records.patchFills) {
        const frame: (EdgeCurve | Vector3)[] = [];
        let h = mesh.halfEdges.get(rec.start);
        for (let k = 0; h && k < 4; k++, h = h.next ?? undefined) frame.push(h.curve, h.vertex.position.clone());
        out.set(id, frame);
    }
    return out;
}

/**
 * Regenerate every recorded fill whose frame the last command changed.
 * @internal
 */
export function reconcilePatchFills(mesh: HalfEdgeMesh, baseline: PatchFillBaseline | undefined): PatchFillReconciliation[] {
    return baseline ? reconcileOrNull()?.(mesh, baseline) ?? [] : [];
}

/** @internal */
export function patchFillsToJSON(mesh: HalfEdgeMesh): [string, string][] {
    return [...mesh.records.patchFills].map(([id, r]) => [id, r.start]);
}

/**
 * Restore saved records; one naming a face or half-edge the mesh does not
 * have is skipped.
 * @internal
 */
export function patchFillsFromJSON(mesh: HalfEdgeMesh, data: unknown): void {
    mesh.records.patchFills.clear();
    if (!Array.isArray(data)) return;
    for (const d of data) {
        if (Array.isArray(d) && mesh.faces.has(d[0]) && mesh.halfEdges.has(d[1])) mesh.records.patchFills.set(d[0], { start: d[1] });
    }
    if (mesh.records.patchFills.size > 0) reconcileOrNull();
}
