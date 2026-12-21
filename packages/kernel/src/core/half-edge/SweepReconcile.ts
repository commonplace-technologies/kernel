/**
 * ADR-091 band 4 — reconciling a Sweep's record after a command
 * (`SweepRecord.ts`, its four outcomes). Loaded with the Sweep, off first
 * paint; the record, its save and its baseline are eager.
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdgeMesh } from './HalfEdgeMesh';
import { tolerance } from './RevolutionRecord';
import { fitSimilarity, moveTo } from './RevolutionReconcile';
import { registerSweepReconcile, type RefitCurves, type SweepRecord, type SweepReconcile } from './SweepRecord';
import { refitExactSweep } from './SweepExactRefit';
import { collectVertexRing } from './VertexRing';
import { stationMap, sweepConsistent } from './SweepMaps';

// Out of this module so the refit and the recorder read them without
// importing it (plan 132 W1: no runtime import cycles).
export { stationMap, sweepConsistent } from './SweepMaps';

/** Every corner of `face`'s outer loop within `tol` of one plane, reading positions through `at`. */
function flat(mesh: HalfEdgeMesh, face: Face, at: (id: string, p: Vector3) => Vector3, tol: number): boolean {
    const pts = mesh.getFaceVertices(face, 'outer').map((v) => at(v.id, v.position));
    if (pts.length < 4) return true;
    // Newell's normal and the centroid fix the plane.
    const n = new Vector3();
    const c = new Vector3();
    pts.forEach((p, i) => {
        const q = pts[(i + 1) % pts.length];
        n.x += (p.y - q.y) * (p.z + q.z);
        n.y += (p.z - q.z) * (p.x + q.x);
        n.z += (p.x - q.x) * (p.y + q.y);
        c.add(p);
    });
    if (n.lengthSq() === 0) return true;
    n.normalize();
    c.divideScalar(pts.length);
    return pts.every((p) => Math.abs(n.dot(new Vector3().subVectors(p, c))) <= tol);
}

/**
 * Is `to` a rigid motion of `from`: every distance between two of its
 * points kept within `tol`? (A flat ring has no unique similarity fit,
 * so it is read off its distances.)
 */
function congruent(from: readonly Vector3[], to: readonly Vector3[], tol: number): boolean {
    for (let a = 0; a < from.length; a++) {
        for (let b = a + 1; b < from.length; b++) {
            if (Math.abs(from[a].distanceTo(from[b]) - to[a].distanceTo(to[b])) > tol) return false;
        }
    }
    return true;
}

/**
 * Step 3: ring `j` is the edited profile; every other ring is re-derived
 * as its placed copy. `null` when re-fitted, else why it demotes. The
 * faceted sweep's walls follow their vertices; the exact sweep's curves
 * and walls are re-derived too (`SweepExactRefit.ts`).
 */
function refit(
    mesh: HalfEdgeMesh,
    rec: SweepRecord,
    j: number,
    pos: Vector3[][],
    before: ReadonlyMap<string, Vector3>,
    tol: number,
    refitCurves?: RefitCurves,
) {
    // The walls a faceted re-fit carries by moving vertices: straight
    // edges round the rings, flat or ruled faces between them.
    const exact = rec.runs !== undefined;
    const faces = new Set<Face>();
    for (const vid of rec.rings.flat()) {
        for (const h of collectVertexRing(mesh.vertices.get(vid)!, mesh.halfEdges.size + 1, 'SweepReconcile')) {
            for (const e of [h, h.twin]) {
                if (!e) continue;
                if (!exact && e.curve.type !== 'line') return 'curved-wall' as const;
                if (e.face) faces.add(e.face);
            }
        }
    }
    if (!exact && [...faces].some((f) => f.surface.kind !== 'planar' && f.surface.kind !== 'ruled')) return 'curved-wall' as const;
    const wasFlat = [...faces].filter((f) => f.surface.kind === 'planar' && flat(mesh, f, (id, p) => before.get(id) ?? p, tol));

    const target = new Map<string, Vector3>();
    const prior = new Map<string, Vector3>();
    for (let k = 0; k < rec.rings.length; k++) {
        if (k === j) continue;
        const m = stationMap(rec, k, j);
        rec.rings[k].forEach((vid, i) => {
            target.set(vid, pos[j][i].clone().applyMatrix4(m));
            prior.set(vid, mesh.vertices.get(vid)!.position.clone());
        });
    }
    let undo = () => { moveTo(mesh, prior, 0); };
    if (exact) {
        const r = refitExactSweep(mesh, rec, j, target, tol, refitCurves);
        if (typeof r === 'string') return r;
        undo = r.undo;
    } else moveTo(mesh, target, tol);
    if (wasFlat.some((f) => !flat(mesh, f, (_, p) => p, tol * 10))) {
        undo();
        return 'wall-not-planar' as const;
    }
    return null;
}

/** @internal */
export const reconcileSweep: SweepReconcile = (mesh, id, rec, before, refitCurves) => {
    const pos = rec.rings.map((ring) => ring.map((vid) => mesh.vertices.get(vid)?.position));
    const was = rec.rings.map((ring) => ring.map((vid) => before.get(vid)!));
    const tol = tolerance(before.values());
    if (pos.some((ring) => ring.some((p) => !p)) || !sweepConsistent(rec, was, tol)) {
        // Stale on the way in, or a ring vertex is gone.
        return { id, outcome: 'demoted', reason: 'stale' };
    }
    const now = pos as Vector3[][];
    const ids = rec.rings.flat();
    const moved = new Set(ids.filter((vid) => mesh.vertices.get(vid)!.position.distanceTo(before.get(vid)!) > tol));
    if (moved.size === 0) return null;

    // 1. Still a sweep. An exact sweep's curves and walls do not follow
    // their vertices, so only a similarity keeps it (step 2); any other
    // move that leaves it consistent is re-fitted from ring 0 (step 3).
    const consistent = sweepConsistent(rec, now, tol);
    if (consistent && !rec.runs) return { id, outcome: 'kept' };

    // 2. Carried whole by one similarity.
    const flatNow = now.flat();
    const sim = fitSimilarity(ids.map((vid) => before.get(vid)!), flatNow);
    if (sim && ids.every((vid, i) => before.get(vid)!.clone().applyMatrix4(sim).distanceTo(flatNow[i]) <= tol * 10)) {
        mesh.records.sweeps.set(id, { ...rec, placements: rec.placements.map((m) => sim.clone().multiply(m)) });
        return { id, outcome: 'carried' };
    }

    // 3. One ring edited: re-derive the others from it.
    const touched = rec.rings.flatMap((ring, k) => (ring.some((v) => moved.has(v)) ? [k] : []));
    // A ring moved whole, its shape kept (an end face offset along the
    // path, or moved or turned on its own), is the same profile at another
    // place: there is nothing to re-fit, and re-deriving the other rings
    // from it would carry its motion, mapped through each station's
    // placement, to faces the edit left alone (the far end and the miters
    // move, and the walls between them twist off any developable surface).
    // The edit stands as the command made it; the record no longer holds.
    if (touched.length === 1 && !consistent && congruent(was[touched[0]], now[touched[0]], tol * 10)) {
        return { id, outcome: 'demoted', reason: 'station-moved' };
    }
    if (touched.length === 1 || consistent) {
        const reason = refit(mesh, rec, touched.length === 1 ? touched[0] : 0, now, before, tol, refitCurves);
        return reason ? { id, outcome: 'demoted', reason } : { id, outcome: 'refit' };
    }

    // 4. Demote.
    return { id, outcome: 'demoted', reason: 'unexplained' };
};

registerSweepReconcile(reconcileSweep);
