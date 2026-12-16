import { kernelPart } from '../kernelPart';
import { Matrix4, Vector3 } from '../math/linear';
import { TOLERANCES } from '../math/KernelTolerances';
import { ARC_BASIS_FIXED_POINT_EPS } from './EdgeCurve';
import type { HalfEdgeMesh } from './HalfEdgeMesh';
import { developedArcImplOrNull } from './DevelopedArcCore';

/**
 * ADR-091 band 4 — a Revolve keeps its derivation, and a direct edit
 * re-fits it first (decision 2026-10-16).
 *
 * A revolved solid is `N` copies of one profile ring, each turned about
 * the axis by its own angle. The record names those rings by vertex id;
 * the geometry stays ordinary half-edge geometry that every tool already
 * edits. After each command, {@link reconcileRevolutions} reads what the
 * command did to the rings and answers in the order the curve rule
 * (`CurveReconciler`) does:
 *
 * 1. **Still a revolution.** Every ring is still its turned copy of ring
 *    0 about the recorded axis (nothing moved, or the move commutes with
 *    the turn: a slide along the axis, a turn about it). Kept.
 * 2. **Carried whole.** Every ring vertex took one similarity (a Move,
 *    Rotate or uniform Scale of the whole solid). The axis is carried by
 *    it. Kept.
 *    So is one station that slid round the axis (its ring turned about
 *    it, every vertex by one angle: a face beside it moved, its corners
 *    running along the turned wall): its angle is carried, and no other
 *    ring moves.
 * 3. **One profile edited (the re-fit).** Only one ring's vertices moved:
 *    that ring is the profile now, and every other ring is re-derived as
 *    its turned copy. A vertex on the axis (a pole, shared by every ring)
 *    must stay on it. On a revolve with rational patches (ADR-028 R4
 *    slices 3 and 4) the derivation is re-run on the moved profile too
 *    (slice 5): the edited ring's curves are re-fitted by the curve rule
 *    first, every other meridian is that curve turned to its station,
 *    every rim is the arc about the axis, every patch net is the piece
 *    turned through its station (pole rows kept as one value), and every
 *    pole triangle of a straight piece is read off its new boundary.
 * 4. **Demote**, last: anything else (two rings edited differently, a
 *    ring vertex deleted, a pole pulled off the axis; on a revolve with
 *    patches, an edit the revolve's topology no longer fits, each with
 *    its {@link RevolutionDemotion}). The record is
 *    dropped and the solid is ordinary geometry, as every Revolve was
 *    before band 4.
 *
 * Only a record that was consistent before the command is reconciled
 * (the baseline is by value, as the curve rule's is); one that is not is
 * dropped.
 * @internal
 */
export interface RevolutionRecord {
    /** The axis: a point on it and a unit direction. */
    readonly axis: {
        /** A point on the axis. */
        readonly origin: Vector3;
        /** The axis's unit direction. */
        readonly direction: Vector3;
    };
    /** The turn of each ring from ring 0, radians; `angles[0] === 0`. */
    readonly angles: readonly number[];
    /** `rings[k][i]`: profile vertex `i` turned by `angles[k]`. */
    readonly rings: readonly (readonly string[])[];
}

/** @internal */
export type RevolutionOutcome = 'kept' | 'carried' | 'refit' | 'demoted';

/**
 * Why a record was demoted.
 *
 * - `stale`: it did not hold before the command, or a ring vertex is gone.
 * - `unexplained`: no outcome explains the edit (two rings edited
 *   differently, or a pole pulled off the axis).
 * - `curve-not-refit`: an edited meridian's curve does not end at its
 *   vertices after the curve rule (or no curve rule was offered).
 * - `curve-kind-changed`: an edited meridian's curve is not the kind the
 *   other stations carry (an arc demoted to a line, say).
 * - `piece-count-changed`: an edited curve now turns more than a
 *   quarter-turn, so the Revolve would cut it into more pieces than the
 *   walls have.
 * - `not-a-meridian`: the edited profile is no longer one simple curve
 *   in a half-plane of the axis meeting it only at its poles (it crosses
 *   or touches the axis, or left its plane).
 * - `wall-not-matched`: a wall, rim or pole face beside the profile does
 *   not read as the revolve made it, or its surface cannot be re-derived.
 * - `patch-refit-not-loaded`: the patch re-derivation (`RevolutionPatchRefit.ts`,
 *   in the lazy developed-arc chunk) had not loaded when the edit was
 *   reconciled; the load is started, and the record is demoted rather
 *   than left describing walls it did not re-derive.
 * - `reconcile-not-loaded`: the reconcile itself (`RevolutionReconcile.ts`,
 *   lazy) had not loaded when a ring vertex moved; the load is started.
 * @internal
 */
export type RevolutionDemotion =
    | 'stale'
    | 'unexplained'
    | 'curve-not-refit'
    | 'curve-kind-changed'
    | 'piece-count-changed'
    | 'not-a-meridian'
    | 'wall-not-matched'
    | 'patch-refit-not-loaded'
    | 'reconcile-not-loaded';

/** @internal */
export interface RevolutionReconciliation {
    readonly id: string;
    readonly outcome: RevolutionOutcome;
    /** For a demotion, why. */
    readonly reason?: RevolutionDemotion;
}

/**
 * What {@link reconcileRevolutions} may call at the command seam.
 * @internal
 */
export interface RevolutionReconcileOptions {
    /**
     * Re-fit, by the curve rule (`CurveReconciler.reconcileCurvesOf`, which
     * the command seam passes), the curves of these half-edges whose ends
     * the command moved: a re-fit of a revolve with patches reads the
     * edited profile's curves through it; without it such a revolve demotes.
     */
    readonly refitCurves?: (mesh: HalfEdgeMesh, halfEdgeIds: ReadonlySet<string>) => unknown;
}

/**
 * The turn about the record's axis by `angle`.
 * @internal
 */
export function turn(axis: RevolutionRecord['axis'], angle: number): Matrix4 {
    const o = axis.origin;
    return new Matrix4().makeTranslation(o.x, o.y, o.z)
        .multiply(new Matrix4().makeRotationAxis(axis.direction, angle))
        .multiply(new Matrix4().makeTranslation(-o.x, -o.y, -o.z));
}

/** @internal */
export function distanceToAxis(axis: RevolutionRecord['axis'], p: Vector3): number {
    const d = new Vector3().subVectors(p, axis.origin);
    return d.sub(axis.direction.clone().multiplyScalar(d.dot(axis.direction))).length();
}

/**
 * A tolerance in the scale of the record's geometry.
 * @internal
 */
export function tolerance(points: Iterable<Vector3>): number {
    let extent = 0;
    let first: Vector3 | null = null;
    for (const p of points) {
        if (!first) first = p;
        else extent = Math.max(extent, p.distanceTo(first));
    }
    return TOLERANCES.derivedFollowRel * Math.max(1, extent);
}

/** @internal */
export function ringPositions(mesh: HalfEdgeMesh, rec: RevolutionRecord): Vector3[][] | null {
    const out: Vector3[][] = [];
    for (const ring of rec.rings) {
        const row: Vector3[] = [];
        for (const id of ring) {
            const v = mesh.vertices.get(id);
            if (!v) return null;
            row.push(v.position);
        }
        out.push(row);
    }
    return out;
}

/**
 * Every ring is its turned copy of `rings[j]` about `axis`, within `tol`.
 * @internal
 */
export function consistentFrom(rec: RevolutionRecord, axis: RevolutionRecord['axis'], pos: Vector3[][], j: number, tol: number): boolean {
    const p = new Vector3();
    for (let k = 0; k < pos.length; k++) {
        if (k === j) continue;
        const m = turn(axis, rec.angles[k] - rec.angles[j]);
        for (let i = 0; i < pos[k].length; i++) {
            if (p.copy(pos[j][i]).applyMatrix4(m).distanceTo(pos[k][i]) > tol) return false;
        }
    }
    return true;
}

/**
 * Ring positions of every record, keyed by record id (`null` for one
 * that is not consistent now): what {@link reconcileRevolutions}
 * compares against.
 * @internal
 */
export type RevolutionBaseline = ReadonlyMap<string, ReadonlyMap<string, Vector3> | null>;

/** @internal */
export function captureRevolutions(mesh: HalfEdgeMesh): RevolutionBaseline {
    const out = new Map<string, Map<string, Vector3> | null>();
    for (const [id, rec] of mesh.records.revolutions) {
        const pos = ringPositions(mesh, rec);
        if (!pos || !consistentFrom(rec, rec.axis, pos, 0, tolerance(pos.flat()))) {
            out.set(id, null);
            continue;
        }
        const snap = new Map<string, Vector3>();
        rec.rings.forEach((ring, k) => ring.forEach((vid, i) => snap.set(vid, pos[k][i].clone())));
        out.set(id, snap);
    }
    return out;
}

/**
 * ADR-028 R4 slice 5 — the re-fit of a revolve with patches: ring `j` is
 * the edited profile, `target` where every other ring vertex goes.
 * Returns `null` when re-fitted, else why it demotes. Lazy
 * (`RevolutionPatchRefit.ts`, in the developed-arc chunk): it needs the
 * Revolve builders, which are not on first paint; this module keeps only
 * the record.
 * @internal
 */
export type RevolutionPatchRefit = (
    mesh: HalfEdgeMesh,
    rec: RevolutionRecord,
    j: number,
    poles: ReadonlySet<string>,
    target: ReadonlyMap<string, Vector3>,
    tol: number,
    options: RevolutionReconcileOptions,
) => RevolutionDemotion | null;

/**
 * The registered re-derivation, or `null` (and the load started). It is
 * in the developed-arc chunk (the patches' own evaluators are there), so
 * it loads with it: the Revolve tool starts that load as it loads, and a
 * document load carrying a revolution record starts it too.
 * @internal
 */
export function revolutionPatchRefitOrNull(): RevolutionPatchRefit | null {
    return developedArcImplOrNull()?.revolutionPatchRefit ?? null;
}

/**
 * The per-record reconcile (`RevolutionReconcile.ts`, lazy): `null` when
 * no ring vertex moved.
 * @internal
 */
export type RevolutionReconcile = (
    mesh: HalfEdgeMesh,
    id: string,
    rec: RevolutionRecord,
    before: ReadonlyMap<string, Vector3>,
    pos: Vector3[][],
    options: RevolutionReconcileOptions,
) => RevolutionReconciliation | null;

let reconcileImpl: RevolutionReconcile | null = null;

/** Load (once) the reconcile; it registers itself as it evaluates. */
const reconcilePart = kernelPart('revolution-reconcile', () => import('./RevolutionReconcile'), () => reconcileImpl !== null);

/** @internal */
export function registerRevolutionReconcile(reconcile: RevolutionReconcile): void {
    reconcileImpl = reconcile;
}

/**
 * The registered reconcile, or `null` (and the load started). Making a
 * record loads it with the Revolve (`RecordRevolution.ts`), and a document
 * load carrying a record starts it.
 * @internal
 */
export function revolutionReconcileOrNull(): RevolutionReconcile | null {
    if (!reconcileImpl) void reconcilePart().catch(() => undefined);
    return reconcileImpl;
}

/**
 * Reconcile every revolution against what the last command did to it
 * (the module doc's four outcomes). Moves vertices only for a re-fit.
 * @internal
 */
export function reconcileRevolutions(
    mesh: HalfEdgeMesh,
    baseline: RevolutionBaseline | undefined,
    options: RevolutionReconcileOptions = {},
): RevolutionReconciliation[] {
    const out: RevolutionReconciliation[] = [];
    for (const [id, rec] of [...mesh.records.revolutions]) {
        // A record this command made is its own; it starts consistent.
        if (!baseline || !baseline.has(id)) continue;
        const before = baseline.get(id);
        const pos = before ? ringPositions(mesh, rec) : null;
        const impl = revolutionReconcileOrNull();
        let r: RevolutionReconciliation | null;
        // Stale on the way in, or a ring vertex is gone.
        if (!before || !pos) r = { id, outcome: 'demoted', reason: 'stale' };
        else if (impl) r = impl(mesh, id, rec, before, pos, options);
        else if (rec.rings.flat().every((vid) => mesh.vertices.get(vid)!.position.equals(before.get(vid)!))) continue;
        else r = { id, outcome: 'demoted', reason: 'reconcile-not-loaded' };
        if (r?.outcome === 'demoted') mesh.records.revolutions.delete(id);
        if (r) out.push(r);
    }
    return out;
}

/**
 * Saved form: plain arrays, omitted from a save that has none.
 * @internal
 */
export interface RevolutionRecordJSON {
    id: string;
    origin: number[];
    direction: number[];
    angles: number[];
    rings: string[][];
}

/**
 * Saved form of the records. One naming a vertex the mesh no longer has
 * (an erase took a ring corner, and nothing has reconciled the record
 * since) is left out, as {@link revolutionsFromJSON} would skip it: a
 * save loads back byte for byte, so a command rolled back by its
 * snapshot leaves the saved model as it found it.
 * @internal
 */
export function revolutionsToJSON(mesh: HalfEdgeMesh): RevolutionRecordJSON[] {
    return [...mesh.records.revolutions].filter(([, r]) => r.rings.every((ring) => ring.every((v) => mesh.vertices.has(v)))).map(([id, r]) => ({
        id,
        origin: r.axis.origin.toArray(),
        direction: r.axis.direction.toArray(),
        angles: [...r.angles],
        rings: r.rings.map((ring) => [...ring]),
    }));
}

/**
 * Restore saved records. A malformed entry, or one naming a vertex the
 * mesh does not have, is skipped: the solid loads as ordinary geometry.
 * @internal
 */
export function revolutionsFromJSON(mesh: HalfEdgeMesh, data: unknown): void {
    mesh.records.revolutions.clear();
    if (!Array.isArray(data)) return;
    for (const d of data as Partial<RevolutionRecordJSON>[]) {
        if (typeof d?.id !== 'string' || !Array.isArray(d.origin) || !Array.isArray(d.direction)
            || !Array.isArray(d.angles) || !Array.isArray(d.rings)) continue;
        const rings = d.rings;
        if (rings.length !== d.angles.length || rings.some((r) => !Array.isArray(r) || r.some((v) => !mesh.vertices.has(v)))) continue;
        const direction = new Vector3().fromArray(d.direction);
        if (direction.lengthSq() === 0) continue;
        // A unit direction keeps its bits (re-normalizing one moves it by
        // an ulp, so a save would not load byte for byte in a skew frame).
        if (Math.abs(direction.length() - 1) > ARC_BASIS_FIXED_POINT_EPS) direction.normalize();
        mesh.records.revolutions.set(d.id, {
            axis: { origin: new Vector3().fromArray(d.origin), direction },
            angles: [...d.angles],
            rings: rings.map((r) => [...r]),
        });
    }
    // A document carrying a revolve starts the load of its patch
    // re-derivation (the developed-arc chunk, which its walls need too).
    if (mesh.records.revolutions.size > 0) {
        revolutionPatchRefitOrNull();
        revolutionReconcileOrNull();
    }
}
