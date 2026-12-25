/**
 * PlanarClusters — ADR-080 Phase 2 (first slice): identification of
 * coplanar face clusters on solids.
 *
 * A CLUSTER is the connected component of flat, mutually-coplanar,
 * same-orientation mesh faces reachable from a seed face across shared
 * plane edges (outer AND inner loops — an H2 nested face is connected
 * to its annulus through the hole boundary). The cluster's plane is
 * carried as an orthonormal {@link PlaneFrame} (u × v = normal), so
 * the 2D arrangement substrate of ADR-080 applies to any plane in
 * space, not just the z=0 sketch plane of Phase 1.
 *
 * Edge classification (the ADR-080 Phase 2 "fixed constraint segment"
 * notion):
 * - **interior** — both sides bounded by cluster faces (including a
 *   slit, where both sides are the SAME face). Fully owned by the
 *   arrangement sync: may be split, erased, re-threaded.
 * - **constraint** — the twin side belongs to non-cluster geometry
 *   (a side wall of the solid, or a wire/open boundary). The
 *   cluster-side half participates in the arrangement as a FIXED
 *   segment; the twin ("foreign") half is NEVER touched by the sync —
 *   the D4 reconcile must not re-thread, re-face, or delete it.
 *
 * Identification is deliberately conservative (safe-side, mirroring
 * the Phase 1 purity gate): any impurity — an arc edge anywhere in a
 * cluster loop, a twinless half-edge, a broken loop, a loop dart whose
 * `.face` disagrees with the walked face — makes `collectCluster`
 * return `null`, and the caller falls back to the legacy path. A
 * `null` is never an error, just "not this substrate's case yet".
 *
 * Void-carrying clusters (ADR-080 Phase 2, second slice): a cluster
 * whose region has genuine voids — the annulus top face over a
 * through-hole tunnel — IS adoptable. The hole's disk is a bounded
 * arrangement cell with no mesh face; the sync admits it as a VOID
 * cell (see `adoptFaceCluster` in `ArrangementFaceSync.ts`) rather
 * than rejecting the adoption. Detached wire edges living strictly
 * inside a hole region ({@link collectVoidRegionWires}) are ingested
 * alongside the face-loop edges so void-interior sketch structure
 * stays visible to the arrangement.
 *
 * Deferred out of this slice (TODO):
 * - arc/circle boundary edges (ADR-080 Phase 3 arc admission);
 * - opposite-orientation coplanar faces on the same plane (stacked
 *   shells): excluded from the cluster by the normal-agreement check,
 *   handled as foreign geometry by the sync's interference gate.
 */
import { collectVertexFans, edgeStoresRadialRing } from '../half-edge/RadialRingCore';
import { isBezierKind } from '../half-edge/EdgeCurve';
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from '../half-edge/HalfEdgeMesh';
import { isEffectivelyPlanar } from '../half-edge/RuledSurface';
import { TOLERANCES } from '../math/KernelTolerances';
import { faceRegionWires } from '../half-edge/FaceRegion';
import { pointInLoop2D, type Point2D } from '../half-edge/PointInLoop2D';
import { tessellateHalfEdge } from '../half-edge/EdgeTessellation';
import { densifyLoop, newellNormal } from '../half-edge/ShortCurvedLoop';
import type { Pt } from './predicates';
import { LOOP_SAMPLE_DEVIATION_FLOOR, LOOP_SAMPLE_DEVIATION_REL } from '../math/tolerances/other';
import { CHECK_LOCAL_READS, boxAround, facesAlongRay, halfEdgesNearBox } from '../half-edge/LocalReach';

/**
 * Orthonormal plane frame with `u × v = normal` (right-handed).
 * @internal
 */
export interface PlaneFrame {
    readonly origin: Vector3;
    readonly u: Vector3;
    readonly v: Vector3;
    readonly normal: Vector3;
}

/**
 * Build a stable orthonormal frame for `normal` anchored at `origin`.
 * @internal
 */
export function buildPlaneFrame(normal: Vector3, origin: Vector3): PlaneFrame {
    const n = normal.clone().normalize();
    const ax = Math.abs(n.x);
    const ay = Math.abs(n.y);
    const az = Math.abs(n.z);
    // Reference axis least parallel to n → numerically stable cross.
    const ref =
        ax <= ay && ax <= az
            ? new Vector3(1, 0, 0)
            : ay <= az
              ? new Vector3(0, 1, 0)
              : new Vector3(0, 0, 1);
    const u = new Vector3().crossVectors(ref, n).normalize();
    const v = new Vector3().crossVectors(n, u); // unit by construction; u × v = n
    return { origin: origin.clone(), u, v, normal: n };
}

/**
 * Signed distance of `p` from the frame's plane (along the normal).
 * @internal
 */
export function planeDistance(frame: PlaneFrame, p: Vector3): number {
    return (
        (p.x - frame.origin.x) * frame.normal.x +
        (p.y - frame.origin.y) * frame.normal.y +
        (p.z - frame.origin.z) * frame.normal.z
    );
}

/**
 * Project `p` into the frame's 2D (u, v) coordinates.
 * @internal
 */
export function projectToPlane(frame: PlaneFrame, p: Vector3): Pt {
    const dx = p.x - frame.origin.x;
    const dy = p.y - frame.origin.y;
    const dz = p.z - frame.origin.z;
    return {
        x: dx * frame.u.x + dy * frame.u.y + dz * frame.u.z,
        y: dx * frame.v.x + dy * frame.v.y + dz * frame.v.z,
    };
}

/**
 * Lift 2D plane coordinates back to world space (on the plane).
 * @internal
 */
export function planePointToWorld(frame: PlaneFrame, p: Pt): Vector3 {
    return new Vector3(
        frame.origin.x + p.x * frame.u.x + p.y * frame.v.x,
        frame.origin.y + p.x * frame.u.y + p.y * frame.v.y,
        frame.origin.z + p.x * frame.u.z + p.y * frame.v.z,
    );
}

/**
 * One logical plane edge of a cluster.
 * @internal
 */
export interface ClusterEdgeRec {
    /**
     * The CLUSTER-side half (its `.face` is a cluster face), running
     * origin → dest as `he.twin.vertex → he.vertex`. For interior
     * edges either half qualifies; the first encountered is recorded.
     */
    readonly he: HalfEdge;
    readonly kind: 'interior' | 'constraint';
}

/** @internal */
export interface FaceCluster {
    readonly frame: PlaneFrame;
    readonly planeTol: number;
    /** All faces of the connected coplanar component. */
    readonly faceIds: Set<string>;
    /** One record per logical plane edge (deduped across the two loop sides). */
    readonly edges: ClusterEdgeRec[];
    /** Every half-edge id appearing in a cluster face loop (the sync's "ours" set). */
    readonly loopDartIds: Set<string>;
    /** Twins of constraint edges — foreign halves the sync must never touch. */
    readonly foreignHalfIds: Set<string>;
}

/** Flat face eligible for cluster membership (planar kind, or effectively-planar ruled). */
function isClusterFlat(mesh: HalfEdgeMesh, f: Face): boolean {
    if (f.surface.kind === 'planar') {
        if (mesh.getFaceVertices(f, 'outer').length >= 3) return true;
        // ADR-108 K6: a disc or a lens (one or two corners) is flat too.
        return faceHasCurvedEdge(mesh, f) && faceNormal(mesh, f).lengthSq() >= 0.5;
    }
    if (f.surface.kind === 'ruled') return isEffectivelyPlanar(mesh, f);
    return false;
}

/**
 * Does any edge of `f`'s loops (outer and inner) carry a curve? ADR-108 K6:
 * the face is then read on its curves, not its corners.
 * @internal
 */
export function faceHasCurvedEdge(mesh: HalfEdgeMesh, f: Face): boolean {
    if (!f.outerLoop) return false;
    const maxSteps = mesh.halfEdges.size + 1;
    for (const start of [f.outerLoop, ...f.innerLoops]) {
        let h: HalfEdge | null = start;
        let steps = 0;
        do {
            if (h.curve.type !== 'line') return true;
            h = h.next;
            steps++;
        } while (h && h !== start && steps < maxSteps);
    }
    return false;
}

/** Arc samples per loop: fine enough that a containment test near the face's curved edges reads the curve. */
const LOOP_DEVIATION_REL = LOOP_SAMPLE_DEVIATION_REL;

/**
 * `f`'s loops in `frame`'s 2D coordinates, each edge densified along its
 * curve: the simple outer loop first, then each inner loop (ADR-108 K6).
 * @internal
 */
export function faceLoops2D(mesh: HalfEdgeMesh, f: Face, frame: PlaneFrame): Point2D[][] {
    const loops: Point2D[][] = [];
    const sel: Array<'outer' | number> = ['outer', ...f.innerLoops.map((_, i) => i)];
    for (const which of sel) {
        const edges = mesh.getFaceEdges(f, which);
        let ext = 0;
        for (const he of edges) {
            const o = he.twin?.vertex.position;
            if (o) ext = Math.max(ext, o.distanceTo(he.vertex.position));
            if (he.curve.type === 'arc') ext = Math.max(ext, 2 * he.curve.radius);
            if (he.curve.type === 'ellipse') ext = Math.max(ext, 2 * Math.max(he.curve.axisU.length(), he.curve.axisV.length()));
        }
        const dev = Math.max(ext * LOOP_DEVIATION_REL, LOOP_SAMPLE_DEVIATION_FLOOR);
        const pts: Point2D[] = [];
        for (const he of edges) {
            const poly = tessellateHalfEdge(he, dev, mesh);
            for (let i = 0; i < poly.length - 1; i++) {
                const q = projectToPlane(frame, poly[i]);
                pts.push([q.x, q.y]);
            }
        }
        loops.push(pts);
    }
    return loops;
}

/** Newell normal of `f`'s outer loop, read on its curves when it has any. */
function faceNormal(mesh: HalfEdgeMesh, f: Face): Vector3 {
    if (!faceHasCurvedEdge(mesh, f)) return mesh.computePathNormal(mesh.getFaceVertices(f, 'outer'));
    const n = newellNormal(densifyLoop(mesh.getFaceEdges(f, 'outer')));
    const len = n.length();
    return len > 0 ? n.divideScalar(len) : n;
}

/** A point on `f`'s outer boundary (its first corner). */
function faceAnchor(mesh: HalfEdgeMesh, f: Face): Vector3 | null {
    const vs = mesh.getFaceVertices(f, 'outer');
    return vs.length > 0 ? vs[0].position : null;
}

/** Every loop vertex (outer + inner, threaded slits included) within `planeTol` of the plane. */
function faceLiesOnPlane(
    mesh: HalfEdgeMesh,
    f: Face,
    frame: PlaneFrame,
    planeTol: number,
): boolean {
    const maxSteps = mesh.halfEdges.size + 1;
    if (!f.outerLoop) return false;
    for (const start of [f.outerLoop, ...f.innerLoops]) {
        let h: HalfEdge | null = start;
        let steps = 0;
        do {
            if (Math.abs(planeDistance(frame, h.vertex.position)) > planeTol) return false;
            h = h.next;
            steps++;
        } while (h && h !== start && steps < maxSteps);
        if (!h || steps >= maxSteps) return false; // broken loop
    }
    return true;
}

/**
 * Normal-agreement threshold for cluster membership. Shares
 * `TOLERANCES.coplanarNormalDot` with `EraseController.facesAreCoplanarFlat`
 * and `MergeController.areFacesCoplanar` — cluster membership and the
 * legacy merge predicates must classify a coplanar face pair identically.
 */
const NORMAL_AGREE = TOLERANCES.coplanarNormalDot;

/**
 * Do `seed` and `other` lie on one plane, as cluster membership reads it:
 * every vertex of both faces' loops within `planeTol` of `seed`'s plane
 * (`faceLiesOnPlane`), and their normals agreeing. The erase's heal asks
 * this, so an erase heals exactly the faces the arrangement would adopt as
 * one cluster; a fixed angle alone let faces a few degrees apart merge and
 * lose their shared corners.
 * @internal
 */
export function facesShareClusterPlane(mesh: HalfEdgeMesh, seed: Face, other: Face, planeTol: number): boolean {
    const outer = mesh.getFaceVertices(seed, 'outer');
    const curvedSeed = faceHasCurvedEdge(mesh, seed);
    if (outer.length < (curvedSeed ? 1 : 3)) return false;
    const n = curvedSeed ? faceNormal(mesh, seed) : mesh.computePathNormal(outer);
    if (n.lengthSq() < 0.5) return false;
    const frame = buildPlaneFrame(n, outer[0].position);
    if (!faceLiesOnPlane(mesh, seed, frame, planeTol) || !faceLiesOnPlane(mesh, other, frame, planeTol)) return false;
    const fn = faceHasCurvedEdge(mesh, other) ? faceNormal(mesh, other) : mesh.computePathNormal(mesh.getFaceVertices(other, 'outer'));
    return fn.lengthSq() >= 0.5 && fn.dot(frame.normal) > NORMAL_AGREE;
}


/**
 * Collect the coplanar face cluster reachable from `seed`.
 *
 * Returns `null` (→ caller falls back to the legacy path) on any
 * impurity: arc edges, twinless halves, broken loops, or a loop dart
 * whose `.face` is not the walked face (foreign threading).
 *
 * With `alone`, the cluster is `seed` by itself, its outline and holes
 * held as a wall holds an edge: enough for an edit inside the face that
 * ends at its own vertices, at the cost of that face, not of its plane.
 * @internal
 */
export function collectCluster(
    mesh: HalfEdgeMesh,
    seed: Face,
    planeTol: number,
    alone = false,
): FaceCluster | null {
    const outer = mesh.getFaceVertices(seed, 'outer');
    const curvedSeed = faceHasCurvedEdge(mesh, seed);
    if (outer.length < (curvedSeed ? 1 : 3)) return null;
    const n = curvedSeed ? faceNormal(mesh, seed) : mesh.computePathNormal(outer);
    if (n.lengthSq() < 0.5) return null; // degenerate normal
    const frame = buildPlaneFrame(n, outer[0].position);

    const included = new Map<string, boolean>();
    const isIncluded = (f: Face): boolean => {
        const memo = included.get(f.id);
        if (memo !== undefined) return memo;
        let ok = isClusterFlat(mesh, f) && faceLiesOnPlane(mesh, f, frame, planeTol);
        if (ok) {
            const fn = faceHasCurvedEdge(mesh, f)
                ? faceNormal(mesh, f)
                : mesh.computePathNormal(mesh.getFaceVertices(f, 'outer'));
            ok = fn.lengthSq() >= 0.5 && fn.dot(frame.normal) > NORMAL_AGREE;
        }
        included.set(f.id, ok);
        return ok;
    };
    if (!isIncluded(seed)) return null;

    const faceIds = new Set<string>();
    const edges: ClusterEdgeRec[] = [];
    const loopDartIds = new Set<string>();
    const foreignHalfIds = new Set<string>();
    const pairSeen = new Set<string>();
    const queue: Face[] = [seed];
    faceIds.add(seed.id);
    const maxSteps = mesh.halfEdges.size + 1;

    while (queue.length > 0) {
        const f = queue.pop()!;
        if (!f.outerLoop) return null;
        for (const start of [f.outerLoop, ...f.innerLoops]) {
            let h: HalfEdge | null = start;
            let steps = 0;
            do {
                if (h.face !== f) return null; // foreign threading in the loop
                // ADR-108 K6: arcs, ellipses and Béziers are admitted here; one
                // that does not lie in the plane is refused when the sync ingests it.
                if (h.curve.type !== 'line' && h.curve.type !== 'arc' && h.curve.type !== 'ellipse' && !isPlanarBezierKind(h.curve.type)) {
                    return null;
                }
                const twin = h.twin;
                if (!twin) return null;
                loopDartIds.add(h.id);
                if (!pairSeen.has(h.id)) {
                    pairSeen.add(h.id);
                    pairSeen.add(twin.id);
                    const g = twin.face;
                    if (g === f) {
                        edges.push({ he: h, kind: 'interior' }); // slit
                    } else if (g && !alone && isIncluded(g) && !edgeStoresRadialRing(h)) {
                        // ADR-110: the cluster reads only this face's use of
                        // an edge (its twin); an edge that carries another
                        // face (a wall standing on the line between two
                        // floor faces) holds it, Q3, so the faces either
                        // side are not one cluster across it.
                        edges.push({ he: h, kind: 'interior' });
                        if (!faceIds.has(g.id)) {
                            faceIds.add(g.id);
                            queue.push(g);
                        }
                    } else {
                        edges.push({ he: h, kind: 'constraint' });
                        foreignHalfIds.add(twin.id);
                    }
                }
                h = h.next;
                steps++;
            } while (h && h !== start && steps < maxSteps);
            if (!h || steps >= maxSteps) return null; // broken loop
        }
        // ADR-109 phase 4 — the wires lying in the face (slits, bridges:
        // in the vertex rings, in no face loop) belong to its region, as
        // they did while threaded into its loop.
        for (const w of faceRegionWires(mesh, f)) {
            if (w.curve.type !== 'line' && w.curve.type !== 'arc' && w.curve.type !== 'ellipse' && !isPlanarBezierKind(w.curve.type)) return null;
            // A wire from a corner of a face open there (a lone sheet's) is in
            // its region whichever way it leaves it, the plane's or not. The
            // plane's arrangement would read one off the plane at its foot in
            // the plane, a line it does not have: a fillet arc across that foot
            // split the wire there and bent it onto the face (fuzz hunt bucket
            // 3a1558905d). Such a face is not the plane's to rebuild.
            if (Math.abs(planeDistance(frame, w.vertex.position)) > planeTol
                || Math.abs(planeDistance(frame, w.twin!.vertex.position)) > planeTol) return null;
            loopDartIds.add(w.id);
            if (pairSeen.has(w.id)) continue;
            pairSeen.add(w.id);
            if (w.twin) pairSeen.add(w.twin.id);
            edges.push({ he: w, kind: 'interior' });
        }
    }

    if (edges.length === 0) return null;
    // A constraint has one side in the cluster. An edge carrying a third
    // face (a wall standing on it, held above) between two cluster faces
    // that the cluster joins by another edge has both: the sync cannot
    // keep it fixed on one side, so the draw takes another route.
    for (const rec of edges) {
        if (rec.kind === 'constraint' && rec.he.twin?.face && faceIds.has(rec.he.twin.face.id)) return null;
    }
    return { frame, planeTol, faceIds, edges, loopDartIds, foreignHalfIds };
}

/**
 * Even-odd containment of the frame-projected point `p` in `face`'s
 * trimmed region (simple outer boundary minus holes), all in the
 * frame's 2D coordinates. The Phase 2 generalization of the sync's
 * z=0 `faceContainsXY`.
 * @internal
 */
export function faceContainsInFrame(
    mesh: HalfEdgeMesh,
    face: Face,
    frame: PlaneFrame,
    p: Pt,
): boolean {
    if (faceHasCurvedEdge(mesh, face)) {
        const loops = faceLoops2D(mesh, face, frame);
        if (loops.length === 0 || loops[0].length < 3) return false;
        if (!pointInLoop2D(p.x, p.y, loops[0])) return false;
        for (let i = 1; i < loops.length; i++) {
            if (loops[i].length >= 3 && pointInLoop2D(p.x, p.y, loops[i])) return false;
        }
        return true;
    }
    const outer = mesh.getFaceVertices(face, 'outer');
    if (outer.length < 3) return false;
    const project = (vs: typeof outer): Point2D[] =>
        vs.map((v) => {
            const q = projectToPlane(frame, v.position);
            return [q.x, q.y];
        });
    if (!pointInLoop2D(p.x, p.y, project(outer))) return false;
    for (let i = 0; i < face.innerLoops.length; i++) {
        const hole = project(mesh.getFaceVertices(face, i));
        if (hole.length >= 3 && pointInLoop2D(p.x, p.y, hole)) return false;
    }
    return true;
}

/**
 * Detached wire edges living strictly inside a hole region of the
 * cluster (ADR-080 Phase 2, second slice — void-carrying clusters).
 *
 * A wire qualifies when: both halves carry `face === null`, the curve
 * is a straight line, both endpoints lie on the cluster plane, NEITHER
 * endpoint is a cluster loop vertex (a wire attached to a hole rim
 * would need a 3D fan re-splice the 2D sync must never perform — those
 * stay un-ingested and are guarded by the stray-interference gate),
 * and both endpoints lie inside some cluster face's inner-loop (hole)
 * polygon. Containment is the exact even-odd parity test — no new
 * tolerance enters here.
 *
 * Returned as one half per logical wire edge. Wires that do not
 * qualify are simply not ingested (never an error): the sync's
 * interference and correspondence gates keep them safe.
 * @internal
 */
export function collectVoidRegionWires(
    mesh: HalfEdgeMesh,
    cluster: FaceCluster,
): HalfEdge[] {
    // Every vertex on a cluster loop (each loop dart's dest covers the
    // loop's full vertex set — loops are closed).
    const loopVertexIds = new Set<string>();
    for (const id of cluster.loopDartIds) {
        const h = mesh.halfEdges.get(id);
        if (h) loopVertexIds.add(h.vertex.id);
    }

    // Hole polygons of the cluster's faces, projected into the frame.
    const holePolys: Point2D[][] = [];
    const holeCorners: Vector3[] = [];
    for (const fid of cluster.faceIds) {
        const face = mesh.faces.get(fid);
        if (!face) continue;
        for (let i = 0; i < face.innerLoops.length; i++) {
            const corners = mesh.getFaceVertices(face, i);
            const poly = corners.map((v): Point2D => {
                const q = projectToPlane(cluster.frame, v.position);
                return [q.x, q.y];
            });
            if (poly.length >= 3) {
                holePolys.push(poly);
                for (const v of corners) holeCorners.push(v.position);
            }
        }
    }
    if (holePolys.length === 0) return [];

    const insideSomeHole = (p: Vector3): boolean => {
        const q = projectToPlane(cluster.frame, p);
        return holePolys.some((poly) => pointInLoop2D(q.x, q.y, poly));
    };

    const among = (halfEdges: Iterable<HalfEdge>): HalfEdge[] => {
        const wires: HalfEdge[] = [];
        const seen = new Set<string>();
        for (const he of halfEdges) {
            if (seen.has(he.id)) continue;
            seen.add(he.id);
            const twin = he.twin;
            if (!twin) continue;
            seen.add(twin.id);
            if (he.face !== null || twin.face !== null) continue;
            if (he.curve.type !== 'line') continue;
            const a = twin.vertex;
            const b = he.vertex;
            if (loopVertexIds.has(a.id) || loopVertexIds.has(b.id)) continue;
            if (Math.abs(planeDistance(cluster.frame, a.position)) > cluster.planeTol) continue;
            if (Math.abs(planeDistance(cluster.frame, b.position)) > cluster.planeTol) continue;
            if (!insideSomeHole(a.position) || !insideSomeHole(b.position)) continue;
            wires.push(he);
        }
        return wires;
    };
    // Through the spatial index: a wire with both ends inside a hole lies
    // in the box of the holes' corners (grown by the plane's tolerance).
    const { min, max } = boxAround(holeCorners, 2 * cluster.planeTol);
    const near = halfEdgesNearBox(mesh, min, max);
    const wires = among(near ?? mesh.halfEdges.values());
    if (near && CHECK_LOCAL_READS) {
        const whole = among(mesh.halfEdges.values());
        if (whole.length !== wires.length || whole.some((h, i) => h !== wires[i])) {
            throw new Error('collectVoidRegionWires: the local read and the whole mesh disagree');
        }
    }
    return wires;
}

/**
 * Detached wire trees lying inside a cluster FACE
 * (ADR-108 K6): what the sync itself leaves floating in a face
 * (`face = null`, threaded only among themselves), such as the first arc
 * of a circle drawn on a face. Same admission as {@link collectVoidRegionWires} — both halves
 * face-less, both ends on the plane, neither end a cluster loop vertex —
 * with the ends inside a cluster face's region instead of a hole, and any
 * curve kind (the sync refuses one that does not lie in the plane).
 *
 * Without this, such a wire is foreign coplanar geometry to the next draw
 * on the face, and that draw declines to the legacy route.
 * @internal
 */
export function collectFaceRegionWires(mesh: HalfEdgeMesh, cluster: FaceCluster): HalfEdge[] {
    const loopVertexIds = new Set<string>();
    for (const id of cluster.loopDartIds) {
        const h = mesh.halfEdges.get(id);
        if (h) loopVertexIds.add(h.vertex.id);
    }
    const faces: Face[] = [];
    for (const fid of cluster.faceIds) {
        const face = mesh.faces.get(fid);
        if (face) faces.push(face);
    }
    const insideSomeFace = (p: Vector3): boolean => {
        const q = projectToPlane(cluster.frame, p);
        return faces.some((f) => faceContainsInFrame(mesh, f, cluster.frame, q));
    };
    // A wire with both ends inside a cluster face lies in the box of the
    // faces' straight loops: read that part of the mesh (a walk of every
    // edge cost a second a draw on a large model). A loop with a curve in
    // it can bulge past its corners: walk the mesh.
    let box: { min: Vector3; max: Vector3 } | null = { min: new Vector3(Infinity, Infinity, Infinity), max: new Vector3(-Infinity, -Infinity, -Infinity) };
    for (const id of cluster.loopDartIds) {
        const h = mesh.halfEdges.get(id);
        if (!h || h.curve.type !== 'line') { box = null; break; }
        box.min.min(h.vertex.position);
        box.max.max(h.vertex.position);
    }
    const near = box && box.min.x <= box.max.x
        ? halfEdgesNearBox(mesh, box.min.subScalar(2 * cluster.planeTol), box.max.addScalar(2 * cluster.planeTol))
        : null;
    const among = (edges: Iterable<HalfEdge>): HalfEdge[] => {
        const wires: HalfEdge[] = [];
        const seen = new Set<string>();
        for (const he of edges) {
            if (seen.has(he.id)) continue;
            seen.add(he.id);
            const twin = he.twin;
            if (!twin) continue;
            seen.add(twin.id);
            if (he.face !== null || twin.face !== null) continue;
            const a = twin.vertex;
            const b = he.vertex;
            if (loopVertexIds.has(a.id) || loopVertexIds.has(b.id)) continue;
            if (Math.abs(planeDistance(cluster.frame, a.position)) > cluster.planeTol) continue;
            if (Math.abs(planeDistance(cluster.frame, b.position)) > cluster.planeTol) continue;
            if (!insideSomeFace(a.position) || !insideSomeFace(b.position)) continue;
            if (leavesPlaneAt(a) || leavesPlaneAt(b)) continue;
            wires.push(he);
        }
        return wires;
    };
    // An end that also carries an edge off the plane (a line down from the
    // wire's tip, or a face): the sync rewrites the ring of every vertex it
    // adopts from the plane's edges alone, and would drop that edge from it
    // (fuzz hunt bucket 8f2232579e: a line through the tip split the wire,
    // the line down kept a ring of its own). Such a wire is foreign
    // geometry, as a wire with an end on the loop is.
    const offPlane = new Map<Vertex, boolean>();
    const leavesPlaneAt = (v: Vertex): boolean => {
        let off = offPlane.get(v);
        if (off !== undefined) return off;
        off = false;
        for (const h of collectVertexFans(v, mesh.loopWalkBound(), 'collectFaceRegionWires').flat()) {
            if (h.face !== null || h.twin?.face !== null
                || Math.abs(planeDistance(cluster.frame, h.vertex.position)) > cluster.planeTol) { off = true; break; }
        }
        offPlane.set(v, off);
        return off;
    };
    const wires = among(near ?? mesh.halfEdges.values());
    if (near && CHECK_LOCAL_READS) {
        const whole = among(mesh.halfEdges.values());
        if (whole.length !== wires.length || whole.some((w, k) => w !== wires[k])) {
            throw new Error(`collectFaceRegionWires: the local read found ${wires.length} wires, the whole mesh ${whole.length}`);
        }
    }
    return wires;
}

/** Interior sample parameters along the drawn segment, midpoint first. */
const SEED_SAMPLES = [0.5, 0.25, 0.75, 0.125, 0.875] as const;

/**
 * Find a flat face whose plane carries both endpoints AND whose
 * trimmed region strictly contains some interior sample of the
 * segment — the cluster seed for a draw gesture. Returns `null` when
 * no face qualifies (segment off every plane, along a boundary, or in
 * free space).
 *
 * Second pass (ADR-080 Phase 2, second slice): a sample landing inside
 * a face's HOLE region (outer loop contains it, an inner loop contains
 * it) seeds that face too — a draw over a through-hole void belongs to
 * the annulus face's cluster, where the sync's void-cell machinery
 * (diff-propagated void inheritance) decides its face-hood. Direct
 * containment always wins over hole containment for a given sample.
 *
 * Where two shells each have a face there (a box standing on another's
 * top), the face holding more of the drawn vertices `ends` is the seed.
 * @internal
 */
export function findSeedFace(
    mesh: HalfEdgeMesh,
    p1: Vector3,
    p2: Vector3,
    planeTol: number,
    curveSamples?: readonly Vector3[],
    ends?: readonly Vertex[],
): Face | null {
    const samples = curveSamples ?? SEED_SAMPLES.map((t) => new Vector3().lerpVectors(p1, p2, t));
    // A seed's plane carries both ends, so the line through them lies in
    // it, and a face holding a sample has its outer boundary cross that
    // line from the sample: only the faces along it are read (the walk of
    // every face cost seconds a curve draw on a large model).
    const along = new Vector3().subVectors(p2, p1);
    for (const sample of samples) {
        const local = along.lengthSq() > 0 ? facesAlongRay(mesh, sample, along) : null;
        const found = seedAmong(mesh, local ?? mesh.faces.values(), p1, p2, planeTol, sample, ends);
        if (local && CHECK_LOCAL_READS) {
            const whole = seedAmong(mesh, mesh.faces.values(), p1, p2, planeTol, sample, ends);
            if (whole !== found) throw new Error(`findSeedFace: the local read found ${found?.id ?? 'none'}, the whole mesh ${whole?.id ?? 'none'}`);
        }
        if (found) return found;
    }
    return null;
}

function seedAmong(mesh: HalfEdgeMesh, faces: Iterable<Face>, p1: Vector3, p2: Vector3, planeTol: number, sample: Vector3, ends?: readonly Vertex[]): Face | null {
    let holeSeed: Face | null = null;
    let seed: Face | null = null;
    let held = -1;
    for (const face of faces) {
        if (!isClusterFlat(mesh, face)) continue;
        const anchor = faceAnchor(mesh, face);
        if (!anchor) continue;
        const n = faceNormal(mesh, face);
        if (n.lengthSq() < 0.5) continue;
        const frame = buildPlaneFrame(n, anchor);
        if (Math.abs(planeDistance(frame, p1)) > planeTol) continue;
        if (Math.abs(planeDistance(frame, p2)) > planeTol) continue;
        if (Math.abs(planeDistance(frame, sample)) > planeTol) continue;
        const s = projectToPlane(frame, sample);
        if (faceContainsInFrame(mesh, face, frame, s)) {
            if (!ends) return face;
            // Two shells may have a face here: the one with the drawn ends.
            const vs = mesh.getFaceVertices(face);
            const n = ends.filter((v) => vs.includes(v)).length;
            if (n > held) { seed = face; held = n; }
            if (n === ends.length) return face;
            continue;
        }
        if (holeSeed === null && faceHoleContainsInFrame(mesh, face, frame, s)) {
            holeSeed = face;
        }
    }
    return seed ?? holeSeed;
}

/**
 * Does the frame-projected point `p` land inside `face`'s HOLE region —
 * inside the simple outer boundary AND inside some inner loop? Used by
 * {@link findSeedFace}'s void-seeding pass.
 */
function faceHoleContainsInFrame(
    mesh: HalfEdgeMesh,
    face: Face,
    frame: PlaneFrame,
    p: Pt,
): boolean {
    if (face.innerLoops.length === 0) return false;
    if (faceHasCurvedEdge(mesh, face)) {
        const loops = faceLoops2D(mesh, face, frame);
        if (loops.length === 0 || loops[0].length < 3 || !pointInLoop2D(p.x, p.y, loops[0])) return false;
        for (let i = 1; i < loops.length; i++) {
            if (loops[i].length >= 3 && pointInLoop2D(p.x, p.y, loops[i])) return true;
        }
        return false;
    }
    const outer = mesh.getFaceVertices(face, 'outer');
    if (outer.length < 3) return false;
    const project = (vs: typeof outer): Point2D[] =>
        vs.map((v) => {
            const q = projectToPlane(frame, v.position);
            return [q.x, q.y];
        });
    if (!pointInLoop2D(p.x, p.y, project(outer))) return false;
    for (let i = 0; i < face.innerLoops.length; i++) {
        const hole = project(mesh.getFaceVertices(face, i));
        if (hole.length >= 3 && pointInLoop2D(p.x, p.y, hole)) return true;
    }
    return false;
}

/** The Bézier kinds a planar face cluster may carry (ADR-108 K6). */
function isPlanarBezierKind(t: string): boolean {
    return isBezierKind({ type: t });
}
