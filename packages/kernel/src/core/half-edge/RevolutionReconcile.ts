/**
 * ADR-091 band 4 — the reconcile of a Revolve's record
 * (`RevolutionRecord.ts`), off first paint: the record, its baseline and
 * its save are eager; what a command that moved a ring vertex does to the
 * record is decided here, registered as this module loads.
 * @internal
 */
import { Matrix3, Matrix4, Vector3 } from '../math/linear';
import { TOLERANCES } from '../math/KernelTolerances';
import type { Face, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { collectVertexRing } from './VertexRing';
import {
    consistentFrom,
    distanceToAxis,
    registerRevolutionReconcile,
    revolutionPatchRefitOrNull,
    tolerance,
    turn,
    type RevolutionReconcileOptions,
    type RevolutionReconciliation,
    type RevolutionRecord,
} from './RevolutionRecord';
import * as libm from '../math/fdlibm';

/**
 * The similarity (rotation, uniform scale, translation) that takes `from`
 * to `to` in least squares (Umeyama 1991), or `null` when the points do
 * not span enough to fix one.
 * @internal
 */
export function fitSimilarity(from: readonly Vector3[], to: readonly Vector3[]): Matrix4 | null {
    const n = from.length;
    if (n < 3) return null;
    const ca = new Vector3();
    const cb = new Vector3();
    for (let i = 0; i < n; i++) { ca.add(from[i]); cb.add(to[i]); }
    ca.divideScalar(n);
    cb.divideScalar(n);
    // Cross-covariance Σ (b − cb)(a − ca)ᵀ, and the spread of `from`.
    const S = [0, 0, 0, 0, 0, 0, 0, 0, 0];
    let varA = 0;
    for (let i = 0; i < n; i++) {
        const a = new Vector3().subVectors(from[i], ca);
        const b = new Vector3().subVectors(to[i], cb);
        varA += a.lengthSq();
        const av = [a.x, a.y, a.z];
        const bv = [b.x, b.y, b.z];
        for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) S[r * 3 + c] += bv[r] * av[c];
    }
    if (varA < TOLERANCES.coincidentPathVertexLengthSq) return null;
    // The rotation is the orthonormal polar factor of S, found by
    // Newton iteration X ← (X + X⁻ᵀ)/2 — no SVD in three.js.
    let X = new Matrix3().set(S[0], S[1], S[2], S[3], S[4], S[5], S[6], S[7], S[8]);
    if (Math.abs(X.determinant()) < TOLERANCES.polarIterationConvergence ** 2) return null;
    for (let it = 0; it < 40; it++) {
        const inv = X.clone().invert().transpose();
        const next = new Matrix3();
        for (let k = 0; k < 9; k++) next.elements[k] = (X.elements[k] + inv.elements[k]) / 2;
        let delta = 0;
        for (let k = 0; k < 9; k++) delta = Math.max(delta, Math.abs(next.elements[k] - X.elements[k]));
        X = next;
        if (delta < TOLERANCES.polarIterationConvergence) break;
    }
    if (X.determinant() < 0) return null; // a mirror is not a carry
    // Scale = tr(Rᵀ S) / Σ|a|².
    const R = X.elements; // column-major
    let tr = 0;
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) tr += R[c * 3 + r] * S[r * 3 + c];
    const s = tr / varA;
    const m = new Matrix4().set(
        s * R[0], s * R[3], s * R[6], 0,
        s * R[1], s * R[4], s * R[7], 0,
        s * R[2], s * R[5], s * R[8], 0,
        0, 0, 0, 1,
    );
    const t = cb.clone().sub(ca.clone().applyMatrix4(m));
    m.setPosition(t);
    return m;
}

/**
 * Reindex the moved vertices, the edges round them and their faces.
 * @internal
 */
export function movedVertices(mesh: HalfEdgeMesh, edited: Set<Vertex>): void {
    const faces = new Set<Face>();
    for (const v of edited) {
        mesh.spatialIndex.update({ id: v.id, position: v.position, type: 'vertex' });
        for (const h of collectVertexRing(v, mesh.halfEdges.size + 1, 'RevolutionRecord')) {
            for (const e of [h, h.twin]) {
                if (!e?.twin) continue;
                mesh.spatialIndex.update({ id: e.id, position: e.twin.vertex.position, type: 'edge', start: e.twin.vertex.position, end: e.vertex.position });
                if (e.face) faces.add(e.face);
            }
        }
    }
    for (const f of faces) mesh.reindexFace(f);
}

/** Does a face round any of these vertices carry a rational patch (an arc profile edge's sweep)? */
function ringsBoundPatch(mesh: HalfEdgeMesh, vertexIds: readonly string[]): boolean {
    for (const vid of new Set(vertexIds)) {
        const v = mesh.vertices.get(vid);
        if (!v?.halfEdge) continue;
        for (const h of collectVertexRing(v, mesh.halfEdges.size + 1, 'RevolutionRecord')) {
            for (const e of [h, h.twin]) {
                if (e?.face?.surface.kind === 'rational-bezier-bicubic-patch') return true;
            }
        }
    }
    return false;
}

/**
 * Move each vertex to its target (those farther than `tol`) and reindex what moved.
 * @internal
 */
export function moveTo(mesh: HalfEdgeMesh, target: ReadonlyMap<string, Vector3>, tol: number): Set<Vertex> {
    const edited = new Set<Vertex>();
    for (const [vid, p] of target) {
        const v = mesh.vertices.get(vid)!;
        if (v.position.distanceTo(p) > tol) {
            v.position.copy(p);
            edited.add(v);
        }
    }
    movedVertices(mesh, edited);
    return edited;
}

/**
 * Does the ring lie in one plane through the axis (a profile can be
 * turned about it)? A ring moved off it (a revolve's end face moved
 * along its normal: found by a fuzz run) is no profile: turning it
 * would move the rest of the solid, not follow the edit.
 */
function onMeridian(rec: RevolutionRecord, ring: readonly Vector3[], tol: number): boolean {
    const a = rec.axis.direction;
    let n: Vector3 | null = null;
    for (const p of ring) {
        if (distanceToAxis(rec.axis, p) <= tol) continue;
        const r = p.clone().sub(rec.axis.origin);
        if (!n) { n = a.clone().cross(r).normalize(); continue; }
        if (Math.abs(n.dot(r)) > tol) return false;
    }
    return true;
}

/**
 * The record with ring `j`'s station turned to where the ring is now,
 * when the ring is its old self turned about the axis (every vertex by
 * one angle) and every ring is then its turned copy; else `null`.
 * Ring 0 stays the reference (`angles[0] === 0`): a turn of ring 0 turns
 * every other station back by as much.
 */
function slidStation(
    rec: RevolutionRecord,
    j: number,
    before: ReadonlyMap<string, Vector3>,
    pos: Vector3[][],
    tol: number,
): RevolutionRecord | null {
    const a = rec.axis.direction;
    const radial = (p: Vector3) => {
        const d = p.clone().sub(rec.axis.origin);
        return d.sub(a.clone().multiplyScalar(d.dot(a)));
    };
    const i = pos[j].findIndex((p) => distanceToAxis(rec.axis, p) > tol);
    if (i < 0) return null;
    const u = radial(before.get(rec.rings[j][i])!);
    const v = radial(pos[j][i]);
    const delta = libm.atan2(a.dot(u.clone().cross(v)), u.dot(v));
    const m = turn(rec.axis, delta);
    if (rec.rings[j].some((vid, k) => before.get(vid)!.clone().applyMatrix4(m).distanceTo(pos[j][k]) > tol)) return null;
    const angles = j === 0
        ? rec.angles.map((t, k) => (k === 0 ? 0 : t - delta))
        : rec.angles.map((t, k) => (k === j ? t + delta : t));
    const next = { ...rec, angles };
    return consistentFrom(next, rec.axis, pos, 0, tol) ? next : null;
}

/**
 * Reconcile one revolution against what the last command did to it (the
 * record module's four outcomes), or `null` when no ring vertex moved.
 * The dispatcher drops a demoted record.
 */
function reconcileRevolution(
    mesh: HalfEdgeMesh,
    id: string,
    rec: RevolutionRecord,
    before: ReadonlyMap<string, Vector3>,
    pos: Vector3[][],
    options: RevolutionReconcileOptions,
): RevolutionReconciliation | null {
    const tol = tolerance(before.values());
    const flatIds = rec.rings.flat();
    const moved = new Set<string>();
    for (const vid of flatIds) {
        if (mesh.vertices.get(vid)!.position.distanceTo(before.get(vid)!) > tol) moved.add(vid);
    }
    if (moved.size === 0) return null;

    // 1. Still a revolution about the same axis. With patches, only
    // when the move was one similarity (step 2): anything else (a pole
    // slid along the axis, a row of points slid together) leaves the
    // nets behind, so it is re-fitted from ring 0 (step 3).
    const patched = ringsBoundPatch(mesh, flatIds);
    const consistent = consistentFrom(rec, rec.axis, pos, 0, tol);
    if (consistent && !patched) {
        return { id, outcome: 'kept' };
    }

    // 2. Carried whole by one similarity.
    const uniq = [...new Set(flatIds)];
    const sim = fitSimilarity(uniq.map((v) => before.get(v)!), uniq.map((v) => mesh.vertices.get(v)!.position));
    if (sim && uniq.every((v) => before.get(v)!.clone().applyMatrix4(sim).distanceTo(mesh.vertices.get(v)!.position) <= tol * 10)) {
        const origin = rec.axis.origin.clone().applyMatrix4(sim);
        const direction = rec.axis.direction.clone().transformDirection(sim);
        mesh.records.revolutions.set(id, { ...rec, axis: { origin, direction } });
        return { id, outcome: 'carried' };
    }

    // 3. One ring edited: re-derive the others from it.
    const poles = new Set<string>();
    const count = new Map<string, number>();
    for (const vid of flatIds) count.set(vid, (count.get(vid) ?? 0) + 1);
    for (const [vid, n] of count) if (n > 1) poles.add(vid);
    const touched = new Set<number>();
    rec.rings.forEach((ring, k) => { if (ring.some((v) => moved.has(v) && !poles.has(v))) touched.add(k); });
    const polesOnAxis = [...poles].every((v) => distanceToAxis(rec.axis, mesh.vertices.get(v)!.position) <= tol);
    const j = touched.size === 1 ? [...touched][0] : 0;
    if ((touched.size <= 1 || consistent) && polesOnAxis && onMeridian(rec, pos[j], tol)) {
        // A ring that only turned about the axis is a station that slid
        // round it (a face beside it moved: its corners ran along the
        // turned wall), not a new profile: the station's angle follows,
        // and no other ring moves.
        const slid = touched.size === 1 && !patched ? slidStation(rec, j, before, pos, tol) : null;
        if (slid) {
            mesh.records.revolutions.set(id, slid);
            return { id, outcome: 'carried' };
        }
        const target = new Map<string, Vector3>();
        for (let k = 0; k < rec.rings.length; k++) {
            if (k === j) continue;
            const m = turn(rec.axis, rec.angles[k] - rec.angles[j]);
            rec.rings[k].forEach((vid, i) => {
                if (!poles.has(vid)) target.set(vid, pos[j][i].clone().applyMatrix4(m));
            });
        }
        // ADR-028 R4 slice 5: a revolve with patches re-runs its
        // derivation on the moved profile, or demotes with a reason.
        const refit = patched ? revolutionPatchRefitOrNull() : null;
        const reason = !patched
            ? (moveTo(mesh, target, tol), null)
            : refit ? refit(mesh, rec, j, poles, target, tol, options) : 'patch-refit-not-loaded';
        return reason ? { id, outcome: 'demoted', reason } : { id, outcome: 'refit' };
    }

    // 4. Demote.
    return { id, outcome: 'demoted', reason: 'unexplained' };
}


registerRevolutionReconcile(reconcileRevolution);
