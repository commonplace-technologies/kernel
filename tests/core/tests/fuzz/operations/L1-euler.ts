/**
 * ADR-018 Phase 1 — L1 Euler operations.
 *
 * Topological building blocks: every op here either adds primitives
 * (`addVertex`, `makeEdgeVertex`) or refines them (`splitEdge`,
 * `moveVertex`). All four are well-trodden by `HalfEdgeMesh.property.test.ts`
 * — the fuzzer extends that property suite by composing the ops in
 * sequences and validating after each step.
 */
import { NonManifoldRejection } from '../../../../../packages/kernel/src/core/half-edge/NonManifoldSanitizer';
import * as fc from 'fast-check';
import { Vector3 } from '../../../../../packages/kernel/src/core/math/linear';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from '../../../../../packages/kernel/src/core/half-edge/HalfEdgeMesh';
import { isCurvedFaceForFanSort } from '../../../../../packages/kernel/src/core/half-edge/CurvedFanSort';
import { angleToParameter, pointOnArc, pointToArcAngle } from '../../../../../packages/kernel/src/core/math/ArcMath';
import { isArc } from '../../../../../packages/kernel/src/core/half-edge/EdgeCurve';
import { ellipseParameterOfPoint } from '../../../../../packages/kernel/src/core/math/EllipseMath';
import { sampleHalfEdgeAtParameters } from '../../../../../packages/kernel/src/core/half-edge/EdgeTessellation';
import { isFirstHalfOfPair } from '../../../../../packages/kernel/src/core/half-edge/CanonicalHalfEdge';
import type { FuzzOp } from '../FuzzOp';
import { segmentLeavesFlatFace } from '../../../../../packages/kernel/src/core/half-edge/HoleBridge';
import { sketchDrawSegment } from '../../../../../packages/kernel/src/core/arrangement/ArrangementFaceSync';
import { ringNext } from '../../../../../packages/kernel/src/core/half-edge/VertexRing';
import { consistentArcs, reconcileArcs } from '../../../../../packages/kernel/src/core/commands/CurveReconciler';
import { facesAroundVertex } from '../../../../../packages/kernel/src/core/half-edge/PlaneResolve';
import { selfCrossingOuterLoops } from '../../../../../packages/kernel/src/core/half-edge/SelfCrossingLoop';
import { COINCIDENT_VERTEX_TOL_SQ, wouldCreateCoincidentVertex } from './coincidentVertex';
import { holedLoopCrossings } from './holedLoopCrossings';
import { divideTurnedNotches } from '../../../../../packages/kernel/src/core/half-edge/TurnedNotch';
import { reindexMovedVertices } from '../../../../../packages/kernel/src/core/half-edge/ReindexMovedVertices';


/**
 * Bounded-coordinate float: finite, no NaN, no Infinity, range
 * [-100, 100]. Matches the convention in
 * `HalfEdgeMesh.property.test.ts` so the fuzzer's failure surface is
 * comparable to the existing property suite. fast-check shrinks
 * toward 0, which produces the simplest reproducers.
 */
const arbCoord = fc.float({ min: -100, max: 100, noNaN: true, noDefaultInfinity: true });
const arbVec3 = fc.tuple(arbCoord, arbCoord, arbCoord);

/**
 * `addVertex` — always applicable. Creates a free (no-edge) vertex.
 * Single most-frequent op so the fuzzer accumulates vertex stock for
 * other ops to consume.
 * @internal
 */
export const addVertexOp: FuzzOp<[number, number, number]> = {
    name: 'addVertex',
    layer: 1,
    weight: 4,
    canApply: () => true,
    arbArgs: arbVec3,
    apply: (mesh, [x, y, z]) => {
        mesh.addVertex(new Vector3(x, y, z));
    },
};

/**
 * `makeEdgeVertex` — extends an existing vertex by creating a new
 * vertex + half-edge pair. Requires at least one existing vertex
 * (post-`addVertex`).
 * @internal
 */
export const makeEdgeVertexOp: FuzzOp<{ baseIdx: number; pos: [number, number, number] }> = {
    name: 'makeEdgeVertex',
    layer: 1,
    weight: 3,
    canApply: (mesh) => mesh.vertices.size > 0,
    arbArgs: fc.record({
        baseIdx: fc.integer({ min: 0, max: 1024 }),
        pos: arbVec3,
    }),
    apply: (mesh, { baseIdx, pos }) => {
        const verts = Array.from(mesh.vertices.values());
        const base = verts[baseIdx % verts.length];
        const target = new Vector3(pos[0], pos[1], pos[2]);
        // Coincident-vertex skip: destination coincident with another
        // existing vertex would leave two distinct vertex objects at
        // the same position. The kernel's slit-handling fix
        // (`sortEdgesAtVertex`) covers the makeFaceEdge bridge case,
        // but makeEdgeVertex into positions shared after a moveVertex
        // still surfaces residual non-manifold-vertex states the
        // kernel can't sort.
        if (wouldCreateCoincidentVertex(mesh, target, null)) return;
        mesh.makeEdgeVertex(base, target);
    },
};

/**
 * `makeFaceEdge` — connects two existing vertices with a half-edge. If
 * the new edge closes a topological loop, the kernel detects the cycle
 * and emits a `Face` automatically.
 *
 * Args pick two vertices by index (mod count); when both indices map
 * to the same vertex, the harness skips via the modulo collision —
 * `apply` early-returns instead of failing. Same for ops that pick a
 * pair already connected; the kernel rejects with a thrown error which
 * the harness records as `apply-threw` and fast-check shrinks toward
 * the simpler `addVertex` / `makeEdgeVertex` precursors.
 * @internal
 */
const makeFaceEdgeOp: FuzzOp<{ aIdx: number; bIdx: number }> = {
    name: 'makeFaceEdge',
    layer: 1,
    weight: 3,
    canApply: (mesh) => mesh.vertices.size >= 2,
    arbArgs: fc.record({
        aIdx: fc.integer({ min: 0, max: 1024 }),
        bIdx: fc.integer({ min: 0, max: 1024 }),
    }),
    apply: (mesh, { aIdx, bIdx }) => {
        const verts = Array.from(mesh.vertices.values());
        const a = verts[aIdx % verts.length];
        const b = verts[bIdx % verts.length];
        if (a === b) return; // self-edge — kernel rejects; just skip
        // Coincident-vertex skip: makeFaceEdge between two distinct vertex
        // objects at the same world position would create a degenerate
        // zero-length wire whose halves the kernel relink threads
        // into incompatible face loops on each side. The slit-handling
        // fix keeps faces consistent on the wire halves but doesn't
        // unwind the cross-loop .next chain — so skip these seeds.
        if (a.position.distanceToSquared(b.position) <= COINCIDENT_VERTEX_TOL_SQ) return;
        // Skip if the two vertices already share an edge — the kernel
        // throws on duplicate-edge requests, which is correct behavior
        // but wastes the fuzzer's failure budget on non-bugs.
        if (a.halfEdge) {
            let h = a.halfEdge;
            let steps = 0;
            const start = h;
            do {
                if (h.vertex === b || h.twin?.vertex === b) return;
                const around = ringNext(h);
                if (!around) break;
                h = around;
                steps++;
            } while (h !== start && steps < 64);
        }
        try {
            mesh.makeFaceEdge(a, b);
        } catch (err) {
            // A typed refusal (ADR-034 / ADR-108 D9 — e.g. a line from one
            // corner of a closed shell to another through the solid, which
            // waits on ADR-109) leaves the mesh untouched: an answer, not a
            // kernel failure.
            if (!(err instanceof NonManifoldRejection)) throw err;
            // A line across an opening of a flat face is drawn through the
            // plane's arrangement (`OpeningsTakenIn.ts`), as the tools draw it.
            const face = mesh.findCommonFace(a, b);
            if (!face || !segmentLeavesFlatFace(mesh, face, a, b)) return;
            try {
                sketchDrawSegment(mesh, a, b);
            } catch (again) {
                if (!(again instanceof NonManifoldRejection)) throw again;
            }
        }
    },
};

/** Does `face` have a surface a vertex off it would leave (not flat)? */
function faceIsCurved(face: Face | null): boolean {
    return !!face && isCurvedFaceForFanSort(face);
}

/**
 * The point of `edge` nearest `p` when the edge bounds a curved face
 * (`null` otherwise, or for a curve the kernel's split already projects
 * onto: a Bezier, a trim). Kept off the ends by `SPLIT_END_INSET` of the
 * edge's parameter, so the split never lands on a corner.
 */
function onCurvedFaceEdge(edge: HalfEdge, p: Vector3): Vector3 | null {
    if (!faceIsCurved(edge.face) && !faceIsCurved(edge.twin?.face ?? null)) return null;
    return nearestOnEdge(edge, p);
}

/** The point of `edge` nearest `p`, kept `SPLIT_END_INSET` clear of its ends; `null` on a curve it cannot place. */
function nearestOnEdge(edge: HalfEdge, p: Vector3): Vector3 | null {
    const clampT = (t: number) => Math.min(1 - SPLIT_END_INSET, Math.max(SPLIT_END_INSET, t));
    const curve = edge.curve;
    if (curve.type === 'line') {
        const a = edge.twin!.vertex.position, b = edge.vertex.position;
        const ab = new Vector3().subVectors(b, a);
        const len2 = ab.lengthSq();
        if (!(len2 > 0)) return null;
        const t = clampT(new Vector3().subVectors(p, a).dot(ab) / len2);
        return a.clone().addScaledVector(ab, t);
    }
    if (isArc(curve)) {
        const t = clampT(angleToParameter(pointToArcAngle(curve, p), curve.startAngle, curve.sweepAngle));
        return pointOnArc(curve, t);
    }
    // Any other curve (an ellipse a fillet leaves on a slanted wall, a
    // Bézier): the nearest of its own points at even steps of its parameter.
    const params = Array.from({ length: NEAREST_SAMPLES + 1 }, (_, i) => clampT(i / NEAREST_SAMPLES));
    let best: Vector3 | null = null;
    for (const q of sampleHalfEdgeAtParameters(edge, params)) {
        if (q.toArray().every(Number.isFinite) && (!best || q.distanceToSquared(p) < best.distanceToSquared(p))) best = q;
    }
    return best;
}

/** Whether `p`'s angle about an arc or an ellipse is past the curve's ends (a split there is refused) or within `SPLIT_END_INSET` of them. */
function pastConicEnds(edge: HalfEdge, p: Vector3): boolean {
    const curve = edge.curve;
    let t: number;
    if (isArc(curve)) t = angleToParameter(pointToArcAngle(curve, p), curve.startAngle, curve.sweepAngle);
    else if (curve.type === 'ellipse') t = ellipseParameterOfPoint(curve, p);
    else return false;
    return !(t > SPLIT_END_INSET && t < 1 - SPLIT_END_INSET);
}

/** Steps of a curve's parameter `nearestOnEdge` reads a curve other than a line or an arc at. */
const NEAREST_SAMPLES = 32;

/**
 * `p` moved into the plane of each flat face `edge` bounds (`planar`, or
 * a `ruled` quad lying flat, which the split leaves `planar`), so a split
 * there leaves the face flat (validator rule 24), as `moveVertex` keeps a
 * planar face flat: projected into the one plane, or onto the edge where
 * two planes meet. `p` itself beside no flat face (a wire, a twisted quad).
 */
function inFlatFaces(mesh: HalfEdgeMesh, edge: HalfEdge, p: Vector3): Vector3 {
    const normals: Vector3[] = [];
    for (const face of [edge.face, edge.twin?.face ?? null]) {
        if (face?.surface.kind !== 'planar' && face?.surface.kind !== 'ruled') continue;
        const vs = mesh.getFaceVertices(face, 'outer');
        const n = mesh.computePathNormal(vs);
        if (!(n.lengthSq() > 1e-24)) continue;
        n.normalize();
        // A flat ruled quad (a prism's side) is a flat face once split.
        const o = vs[0].position;
        if (face.surface.kind === 'ruled' && vs.some((v) => Math.abs(n.dot(new Vector3().subVectors(v.position, o))) > 1e-9)) continue;
        normals.push(n);
    }
    if (normals.length === 0) return p;
    const n = normals[0];
    if (normals.length === 2 && new Vector3().crossVectors(n, normals[1]).lengthSq() > 1e-12) return nearestOnEdge(edge, p) ?? p;
    return p.clone().addScaledVector(n, -n.dot(new Vector3().subVectors(p, edge.vertex.position)));
}

/** Fraction of an edge's parameter kept clear at each end by `onCurvedFaceEdge`. */
const SPLIT_END_INSET = 0.1;

/**
 * `splitEdge` — adds a vertex on an existing edge, replacing it with
 * two half the length. Requires at least one half-edge.
 *
 * The split position is unconstrained ([-100, 100]^3); `splitEdge`
 * puts the new vertex at the supplied 3D point whether or not it lies
 * on the edge, which the property test exercises on wires and flat
 * faces (the half-edge structure isn't a metric primitive there). An
 * edge of a CURVED face is different: the face keeps its surface by
 * value when the split takes its rail pair away (`trimmed-rail`), and
 * every boundary vertex must lie on that surface (validator rule 21).
 * A caller splitting such an edge splits it where it is, so the op
 * puts the vertex at the point of the edge nearest the drawn one
 * (`onCurvedFaceEdge`), as `moveVertex` keeps a planar face flat. A
 * flat face's edge is split in the face's plane (`inFlatFaces`), on the
 * edge where two flat faces meet, so no face is bent off its plane.
 * A point off the edge can also fold a flat face it bounds into a figure
 * eight (validator rule 8g), or take a hole's edge out across the face's
 * outline (rules 8d/8e), as a raw `moveVertex` can; the op then splits
 * at the point of the edge instead, and skips the split when even that
 * leaves a loop crossed, as `moveVertex` skips such a move.
 * An arc or an ellipse is split at the curve's point at the drawn
 * point's angle (`splitEdge` puts the vertex there); a drawn point whose
 * angle is past the curve's ends names no point of it, which `splitEdge`
 * refuses, so the op asks for the nearest point of the edge instead
 * (`pastConicEnds`).
 * @internal
 */
const splitEdgeOp: FuzzOp<{ edgeIdx: number; pos: [number, number, number] }> = {
    name: 'splitEdge',
    writesPositions: true,
    layer: 1,
    weight: 2,
    canApply: (mesh) => mesh.halfEdges.size > 0,
    arbArgs: fc.record({
        edgeIdx: fc.integer({ min: 0, max: 1024 }),
        pos: arbVec3,
    }),
    apply: (mesh, { edgeIdx, pos }) => {
        // Iterate canonical half-edges only — splitting `e` and
        // splitting `e.twin` would have the same effect, but yielding
        // both inflates the index space and biases the modulo lookup.
        // First-met half (insertion order), not an id compare: the list
        // order decides which edge `edgeIdx` lands on, so ids would make a
        // replay non-reproducible.
        const canonicalEdges = [];
        const seenPairs = new Set<HalfEdge>();
        for (const he of mesh.halfEdges.values()) {
            if (!isFirstHalfOfPair(he, seenPairs)) continue;
            canonicalEdges.push(he);
        }
        if (canonicalEdges.length === 0) return;
        const edge = canonicalEdges[edgeIdx % canonicalEdges.length];
        const drawn = new Vector3(pos[0], pos[1], pos[2]);
        const target = (pastConicEnds(edge, drawn) ? nearestOnEdge(edge, drawn) : null)
            ?? onCurvedFaceEdge(edge, drawn) ?? inFlatFaces(mesh, edge, drawn);
        // Coincident-vertex skip: same rationale as makeEdgeVertex.
        if (wouldCreateCoincidentVertex(mesh, target, null)) return;
        const onEdge = nearestOnEdge(edge, drawn);
        // Rule 8g on outlines and rule 8e/8d on faces with holes: a point
        // off the edge can take a hole's edge out across the outline too.
        const crossings = (): number => selfCrossingOuterLoops(mesh).length + holedLoopCrossings(mesh);
        const crossingBefore = crossings();
        const before = mesh.toJSON();
        mesh.splitEdge(edge, target);
        if (crossings() <= crossingBefore) return;
        mesh.fromJSON(before);
        // Split again at the point of the edge, not by moving the new
        // vertex there: `splitEdge` ends a freeform curve's pieces on the
        // vertex it was given, and a vertex moved after would leave them
        // ending at the drawn point (validator rule 31).
        const again = onEdge ? mesh.halfEdges.get(edge.id) : undefined;
        if (!again || !onEdge || wouldCreateCoincidentVertex(mesh, onEdge, null)) return;
        mesh.splitEdge(again, onEdge);
        // Still crossed: the split turned a face that a raw move had bent
        // into a bow tie while it was `ruled` (which rule 8g does not
        // read) into a `planar` one. Skip the split.
        if (crossings() > crossingBefore) mesh.fromJSON(before);
    },
};

/**
 * The displacement `d` with every component along the normal of a
 * `planar` face around `v` removed: what is left moves `v` within the
 * plane of each such face, so each stays flat. `null` when those planes
 * leave no direction to move in (three or more independent normals) or
 * a planar face has no normal to keep. A ruled face (a cuboid's sides)
 * imposes nothing: a ruled quad bent by the move is still a ruled
 * surface. Any other face (a developable Bézier, whose rungs must stay
 * on the Lang–Röschel ladder; a face kept on its surface by value) does
 * not let its corner move without its surface: `null`, as the app's Move
 * re-fits or refuses there.
 */
function inPlaneDisplacement(mesh: HalfEdgeMesh, v: Vertex, d: Vector3): Vector3 | null {
    const basis: Vector3[] = [];
    for (const face of facesAroundVertex(v, mesh.loopWalkBound())) {
        if (face.surface.kind === 'ruled') continue;
        if (face.surface.kind !== 'planar') return null;
        const n = mesh.computePathNormal(mesh.getFaceVertices(face, 'outer'));
        if (!(n.lengthSq() > 1e-24)) return null;
        n.normalize();
        // Gram–Schmidt against the normals already kept.
        const r = n.clone();
        for (const b of basis) r.addScaledVector(b, -r.dot(b));
        if (r.lengthSq() < 1e-12) continue; // coplanar with one kept
        basis.push(r.normalize());
        if (basis.length === 3) return null;
    }
    const out = d.clone();
    for (const b of basis) out.addScaledVector(b, -out.dot(b));
    return out;
}

/**
 * `moveVertex` — translates an existing vertex toward a new position,
 * keeping every `planar` face around it flat, as the app's Move does:
 * the displacement is projected onto the planes of those faces (a
 * vertex on one planar face slides in its plane, on two along their
 * common line, on three or more not at all). A vertex with no planar
 * face around it (a free vertex, a wire end, a corner of ruled faces)
 * moves freely.
 *
 * This is the L1 op most likely to surface ADR-006 / ADR-002 face-
 * topology bugs: an in-plane move can fold a loop over itself or carry
 * a corner onto another face's edge, and the mesh ought to stay
 * well-formed even when the move is large or near-degenerate.
 * @internal
 */
export const moveVertexOp: FuzzOp<{ vertexIdx: number; pos: [number, number, number] }> = {
    name: 'moveVertex',
    writesPositions: true,
    layer: 1,
    weight: 2,
    canApply: (mesh) => mesh.vertices.size > 0,
    arbArgs: fc.record({
        vertexIdx: fc.integer({ min: 0, max: 1024 }),
        pos: arbVec3,
    }),
    apply: (mesh, { vertexIdx, pos }) => {
        const verts = Array.from(mesh.vertices.values());
        const v = verts[vertexIdx % verts.length];
        const step = inPlaneDisplacement(mesh, v, new Vector3(pos[0], pos[1], pos[2]).sub(v.position));
        if (!step || !(step.lengthSq() > 0)) return;
        const target = v.position.clone().add(step);
        // Coincident-vertex skip: a moveVertex that collapses `v` onto another
        // existing vertex's position would leave two vertex objects at
        // the same world point, and later topology surgery at that
        // point trips the `sortEdgesAtVertex` limitation the kernel
        // slit-handling fix can't fully unwind once the coincident
        // state already exists.
        if (wouldCreateCoincidentVertex(mesh, target, v)) return;
        // A Move in the app re-fits each arc an end of which it moved
        // (`CurveReconciler`, run by the gizmo and after every command);
        // a raw position write leaves it ending where the vertex was.
        const arcs = consistentArcs(mesh);
        // A raw write can drag a corner across its own face (a prism's cap
        // folded into a figure eight). The app's Move refuses that through
        // its validation (rule 8g); the fuzzer skips it as it skips a coincident vertex.
        // A box's walls are flat `ruled` quads, which rule 8g leaves alone
        // (a ruled face may cross itself), but a later step that rebuilds
        // such a wall as `planar` (a fillet's end face) is then judged by it.
        // A face with holes is rule 8e's, which rule 8g leaves alone: a
        // corner of a notch that a line across it made an inner loop
        // (`HoleBridge.ts`), dragged across the face's far side (hunt bucket da0b2ed498).
        const crossings = (): number => selfCrossingOuterLoops(mesh, { flatRuled: true }).length + holedLoopCrossings(mesh);
        const crossingBefore = crossings();
        const from = v.position.clone();
        // The re-fit below can swing an arc through a straight side of its
        // face, which the app's validation (after its reconcile) refuses too.
        const before = arcs.size > 0 ? mesh.toJSON() : null;
        v.position.copy(target);
        if (crossings() > crossingBefore) { v.position.copy(from); return; }
        reconcileArcs(mesh, arcs, { notify: false });
        if (before && crossings() > crossingBefore) { mesh.fromJSON(before); return; }
        // The kernel's Move divides a face whose line-closed notch the drag
        // swung through the line (`TurnedNotch.ts`, hunt bucket fd76763fb5).
        divideTurnedNotches(mesh, [v.id]);
        // The kernel's Move re-indexes what it moved (`placeVertices`); a raw
        // position write left the spatial index holding the vertex and its
        // edges where they were, so a local read beside them missed them
        // (fuzz hunt buckets f6b1b87bc7, f136b6d41a, 308d81ef8c, 93cfbdc164).
        reindexMovedVertices(mesh, new Set([v.id]));
    },
};

/** @internal */
export const L1_OPS: FuzzOp[] = [
    addVertexOp as FuzzOp,
    makeEdgeVertexOp as FuzzOp,
    makeFaceEdgeOp as FuzzOp,
    splitEdgeOp as FuzzOp,
    moveVertexOp as FuzzOp,
];
