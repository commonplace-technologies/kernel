/**
 * ADR-125 D7 — the late Gothic corner: a round on an edge whose corner
 * Fillet's own surgery cannot take (a round is already there, or more
 * than three edges meet).
 *
 * The owner ruled (2026-10-29) that where rounds meet, the corner is the
 * intersection of their surfaces, with no corner patch, and chose
 * (2026-12-09, rounded-corners options page, option A) the creased corner
 * for straight edges between flat faces. This module builds it: the
 * round's cylinder runs on past each end of the edge until it leaves the
 * solid, and the material outside it in the corner wedge is cut away with
 * the exact Boolean. Where the round meets an earlier round the joint is
 * the exact intersection of the two cylinders (a crease); where it meets a
 * flat face it ends in the face's plane section, as Fillet's own surgery
 * does.
 *
 * The cut region is the prism over the kite (edge point, the two tangent
 * points, the cylinder's axis) minus the cylinder, run along the edge from
 * a little before one end to a little past the other. How far past an end
 * it runs is read from the faces at that end: as far along the edge as
 * any of them reaches. Past that the solid has ended there, unless it
 * goes on along the edge's line (an inside corner), and then the round
 * would cut into it: the cut is checked, and refused when it reaches past
 * what the corner's faces account for.
 *
 * Only a convex edge is taken. The exact Boolean must make the result:
 * where it refuses, Fillet refuses, and never falls back to facets (R1).
 */
import { Vector3 } from '../math/linear';
import { meshDifference, meshIntersection, type BooleanResult } from '../bsp/MeshBoolean';
import { addOrientedCuboidShell } from '../half-edge/CuboidBuilder';
import { HalfEdgeMesh, type Face, type HalfEdge } from '../half-edge/HalfEdgeMesh';
import { addSectorPrismShell } from '../half-edge/SectorPrismBuilder';
import { facePlane, type SolidFilletRefusal } from '../half-edge/SolidEdgeFillet';
import { sampleHalfEdgeAtParameters } from '../half-edge/EdgeTessellation';
import { TOLERANCES } from '../math/KernelTolerances';
import { APPROXIMATION_REL, RESOLUTION_REL } from '../math/tolerances/basis';

/**
 * A creased round, planned: the solid it leaves.
 * @internal
 */
export interface CreaseFilletPlan {
    ok: true;
    /** The solid with the round cut, made by the exact Boolean. */
    result: HalfEdgeMesh;
}

/** Samples taken along each edge when reading how far a face reaches. */
const EDGE_SAMPLES = [0, 0.25, 0.5, 0.75, 1];

const refuse = (message: string, maxRadius?: number): SolidFilletRefusal => ({
    ok: false,
    reason: maxRadius === undefined ? 'vertex-blend' : 'radius-too-large',
    message,
    ...(maxRadius === undefined ? {} : { maxRadius }),
});

/** Every point of a face's boundary, its curved edges sampled. */
function facePoints(mesh: HalfEdgeMesh, face: Face): Vector3[] {
    const out: Vector3[] = [];
    for (const h of mesh.getFaceHalfEdges(face, 'all')) {
        for (const p of sampleHalfEdgeAtParameters(h, EDGE_SAMPLES)) out.push(p);
    }
    return out;
}

/** Every point of the mesh's edges, curved ones sampled. */
function meshPoints(mesh: HalfEdgeMesh): Vector3[] {
    const out: Vector3[] = [];
    for (const h of mesh.halfEdges.values()) {
        if (h.twin && h.id > h.twin.id) continue;
        for (const p of sampleHalfEdgeAtParameters(h, EDGE_SAMPLES)) out.push(p);
    }
    return out;
}

/** The faces at a vertex other than `f1` and `f2`: the end faces of the corner. */
function endFaces(mesh: HalfEdgeMesh, edge: HalfEdge, atHead: boolean, f1: Face, f2: Face): Face[] {
    const v = atHead ? edge.vertex : edge.twin!.vertex;
    const out = new Set<Face>();
    for (const h of mesh.halfEdges.values()) {
        if (h.vertex !== v) continue;
        for (const f of [h.face, h.twin?.face]) if (f && f !== f1 && f !== f2) out.add(f);
    }
    return [...out];
}

const exactly = { exactFirst: true, exactOnly: true } as const;

/**
 * Plan the creased round of `edge` at `radius`: the edge is straight, its
 * two faces flat, and Fillet's own surgery refused one of its ends
 * (`vertex-blend`). Returns the solid with the round cut, or why not.
 * @internal
 * @internal
 */
export function planCreaseFillet(mesh: HalfEdgeMesh, edge: HalfEdge, radius: number): CreaseFilletPlan | SolidFilletRefusal {
    const f1 = edge.face, f2 = edge.twin?.face;
    if (!f1 || !f2 || edge.curve.type !== 'line') return refuse('Fillet rounds a straight edge between two faces.');
    const p1 = facePlane(mesh, f1), p2 = facePlane(mesh, f2);
    if (!p1 || !p2) return refuse('Fillet rounds an edge between two flat faces; a face beside this edge is curved.');
    const A = edge.twin!.vertex.position.clone();
    const B = edge.vertex.position.clone();
    const len = A.distanceTo(B);
    if (!(len > 0)) return refuse('Fillet cannot round an edge of no length.');
    const dir = B.clone().sub(A).divideScalar(len);
    // In-face directions away from the edge, as SolidEdgeFillet reads them.
    const u1 = p1.normal.clone().cross(dir).normalize();
    const u2 = p2.normal.clone().cross(dir.clone().negate()).normalize();
    const convex = u1.dot(p2.normal) < 0;
    if (!convex) {
        return refuse('Fillet does not yet round an inside edge where it meets another round or more than two edges at its corner.');
    }
    const alpha = Math.acos(Math.max(-1, Math.min(1, u1.dot(u2))));
    if (!(alpha > TOLERANCES.tangentParallelism)) return refuse('The two faces at this edge are in one plane, so there is no edge to round.');
    const setback = radius / Math.tan(alpha / 2);

    // The radius must leave each face beside the edge some width.
    let room = Infinity;
    for (const [face, u] of [[f1, u1], [f2, u2]] as const) {
        let far = 0;
        for (const p of facePoints(mesh, face)) far = Math.max(far, p.clone().sub(A).dot(u));
        room = Math.min(room, far);
    }
    if (!(setback < room * (1 - TOLERANCES.curveSplitParamInset))) {
        return refuse('This radius would run past a face beside the edge.', room * (1 - TOLERANCES.curveSplitParamInset) * Math.tan(alpha / 2));
    }

    // How far each end's faces reach along the edge past the end.
    const reach = (atHead: boolean): number => {
        const end = atHead ? B : A;
        const out = atHead ? dir : dir.clone().negate();
        let r = 0;
        for (const f of endFaces(mesh, edge, atHead, f1, f2)) {
            for (const p of facePoints(mesh, f)) r = Math.max(r, p.clone().sub(end).dot(out));
        }
        return r;
    };
    const reachA = reach(false), reachB = reach(true);
    const margin = Math.max(setback, radius);
    const from = -(reachA + margin), to = len + reachB + margin;

    // The region: the kite prism along the edge, less the cylinder.
    const bis = u1.clone().add(u2).normalize();
    const axis = A.clone().addScaledVector(bis, radius / Math.sin(alpha / 2));
    const at = (p: Vector3) => p.clone().addScaledVector(dir, from);
    let kite = [at(A), at(A.clone().addScaledVector(u1, setback)), at(axis), at(A.clone().addScaledVector(u2, setback))];
    const n = kite[1].clone().sub(kite[0]).cross(kite[3].clone().sub(kite[0]));
    if (n.dot(dir) < 0) kite = [kite[0], kite[3], kite[2], kite[1]];
    const region = new HalfEdgeMesh();
    addOrientedCuboidShell(region, kite as [Vector3, Vector3, Vector3, Vector3], to - from);
    const cylinder = new HalfEdgeMesh();
    const over = margin * 0.25;
    const center = axis.clone().addScaledVector(dir, from - over);
    addSectorPrismShell(cylinder, {
        center,
        // The seam away from the kite, so it meets none of the kite's edges.
        rim: center.clone().addScaledVector(bis, radius),
        normal: dir.clone(),
        sweep: 2 * Math.PI,
    }, to - from + 2 * over);
    const cutter = meshDifference(region, cylinder, exactly);
    if (!cutter.ok) return notExact(cutter);

    // What the round takes away must stay within the corner's own faces.
    const taken = meshIntersection(mesh, cutter.mesh, exactly);
    if (!taken.ok) {
        if (taken.reason === 'empty-result' || taken.reason === 'disjoint') return refuse('This round would cut nothing.');
        return notExact(taken);
    }
    // Numerical slack only: the taken part is bounded by the end faces in
    // exact arithmetic.
    const slack = Math.max(TOLERANCES.facePlanarity, RESOLUTION_REL) * Math.max(len, margin) + APPROXIMATION_REL * margin;
    for (const p of meshPoints(taken.mesh)) {
        const t = p.clone().sub(A).dot(dir);
        if (t < -(reachA + slack) || t > len + reachB + slack) {
            return refuse('Rounding this edge would cut into the solid past its corner, where the solid goes on along the edge. Fillet rounds an edge only where the solid ends at its corner.');
        }
    }
    const result = meshDifference(mesh, cutter.mesh, exactly);
    if (!result.ok) return notExact(result);
    return { ok: true, result: result.mesh };
}

function notExact(r: Extract<BooleanResult, { ok: false }>): SolidFilletRefusal {
    return refuse(
        'Fillet could not cut this round exactly where it meets the rounds at its corner' +
        (r.reason === 'non-manifold-result' ? ' (the result would touch itself at a point).' : '. Rounding the edges at this corner in another order may work.'),
    );
}
