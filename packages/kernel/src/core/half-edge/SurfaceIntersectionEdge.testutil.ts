/**
 * ADR-106 Phase 2 — a two-face sheet whose shared edge is a
 * `surface-intersection`: face A is a region of one twisted quad, face B
 * a region of another, and the edge between them is part of the curve
 * the two quads share. Every other edge runs along a ruling or a
 * `v = const` line of its quad, both of which are straight on a twisted
 * quad, so each face's boundary lies exactly on its surface.
 * @internal
 */
import { Vector3 } from '../math/linear';
import { faceOnWireLoop } from './WireLoopFace';
import { HalfEdgeMesh, type Face, type HalfEdge } from './HalfEdgeMesh';
import type { SurfaceIntersectionCurve } from './EdgeCurve';
import { type RailPairValue, flipRailPair, railPairPoint } from '../math/RailPairSurface';
import { traceRuledIntersection } from '../math/RuledRuledIntersection';
import { surfaceIntersectionFromBranch } from './SurfaceIntersectionEdge';
import { kernelLine } from './KernelLine.testutil';

/** Model point → world.
 * @internal */
export type Place = (x: number, y: number, z: number) => Vector3;

/** @internal */
export const IDENTITY_PLACE: Place = (x, y, z) => new Vector3(x, y, z);

/** A rotated, off-origin, scaled placement.
 * @internal */
export function tiltedPlace(k: number, angle: number, origin: Vector3): Place {
    const axis = new Vector3(1, 2, 3).normalize();
    return (x, y, z) => new Vector3(x, y, z).applyAxisAngle(axis, angle).multiplyScalar(k).add(origin);
}

/** @internal */
export interface IntersectionSheet {
    mesh: HalfEdgeMesh;
    /** The two surfaces, as the edge stores them. */
    s1: RailPairValue;
    s2: RailPairValue;
    /** The shared edge, as walked by face A. */
    edge: HalfEdge;
    curve: SurfaceIntersectionCurve;
    faceA: Face;
    faceB: Face;
}

const seg = (a: Vector3, b: Vector3) => ({ type: 'segment' as const, a, b });

/** Signed area of a `(u, v)` polygon. */
function signedArea(ring: Array<[number, number]>): number {
    let a = 0;
    for (let i = 0; i < ring.length; i++) {
        const [x0, y0] = ring[i], [x1, y1] = ring[(i + 1) % ring.length];
        a += x0 * y1 - x1 * y0;
    }
    return a / 2;
}

/**
 * Build the sheet. `place` puts the model in a frame.
 * @internal
 */
export function intersectionSheet(place: Place = IDENTITY_PLACE): IntersectionSheet {
    const s1: RailPairValue = {
        railA: seg(place(-2, -2, 0), place(2, -2, 1.2)),
        railB: seg(place(-2, 2, 1), place(2, 2, -0.6)),
    };
    const s2: RailPairValue = {
        railA: seg(place(-1.5, 0.3, -2), place(1.8, -0.4, -2)),
        railB: seg(place(-1.2, -1, 2.5), place(1.5, 1.6, 2.5)),
    };
    const traced = traceRuledIntersection(s1, s2);
    if (traced.kind !== 'curves' || traced.branches.length !== 1) throw new Error('fixture: expected one branch');
    const [branch] = traced.branches;
    const i0 = Math.floor(branch.nodes.length * 0.3);
    const i1 = Math.floor(branch.nodes.length * 0.7);
    const curve = surfaceIntersectionFromBranch(s1, s2, branch, i0, i1);
    const n0 = branch.nodes[i0], n1 = branch.nodes[i1];
    const part = branch.nodes.slice(i0, i1 + 1);

    // A line `v = const` (`t = const`) clear of the curve, on each quad.
    const clear = (xs: number[]): number => {
        const hi = Math.max(...xs), lo = Math.min(...xs);
        return 1 - hi > lo ? (hi + 1) / 2 : lo / 2;
    };
    const vA = clear(part.map((n) => n.v));
    const tB = clear(part.map((n) => n.t));

    // Topology first, flat: a0 a1 | m0 m1 | b0 b1.
    const mesh = new HalfEdgeMesh();
    const at = (x: number, y: number) => mesh.addVertex(new Vector3(x, y, 0));
    const a0 = at(0, 0), a1 = at(0, 1), m0 = at(1, 0), m1 = at(1, 1), b0 = at(2, 0), b1 = at(2, 1);
    // The outline, its face, then the chord that divides it: a kernel draw
    // fills no flat loop of its own (ADR-080 W23), and some callers run
    // before the arrangement that does is loaded.
    const outline = [a0, m0, b0, b1, m1, a1];
    outline.forEach((p, i) => mesh.makeFaceEdge(p, outline[(i + 1) % outline.length], true));
    faceOnWireLoop(mesh, outline, 'intersectionSheet');
    kernelLine(mesh, m0, m1);
    if (mesh.faces.size !== 2) throw new Error(`fixture: expected two faces, got ${mesh.faces.size}`);

    // Then the geometry.
    m0.position.copy(n0.point);
    m1.position.copy(n1.point);
    a0.position.copy(railPairPoint(s1, n0.u, vA));
    a1.position.copy(railPairPoint(s1, n1.u, vA));
    b0.position.copy(railPairPoint(s2, n0.s, tB));
    b1.position.copy(railPairPoint(s2, n1.s, tB));

    const uvA = new Map([[a0, [n0.u, vA]], [a1, [n1.u, vA]], [m0, [n0.u, n0.v]], [m1, [n1.u, n1.v]]]);
    const stB = new Map([[b0, [n0.s, tB]], [b1, [n1.s, tB]], [m0, [n0.s, n0.t]], [m1, [n1.s, n1.t]]]);
    let faceAId = '', faceBId = '';
    for (const face of mesh.faces.values()) {
        const vs = mesh.getFaceVertices(face, 'outer');
        const onA = vs.includes(a0);
        const params = onA ? uvA : stB;
        const ring = vs.map((v) => params.get(v) as [number, number]);
        const rails = onA ? s1 : s2;
        face.surface = {
            kind: 'trimmed-rail',
            rails: signedArea(ring) > 0 ? rails : flipRailPair(rails),
            sourceKind: 'ruled',
        };
        if (onA) faceAId = face.id; else faceBId = face.id;
    }
    for (const he of mesh.halfEdges.values()) {
        if ((he.vertex === m1 && he.twin?.vertex === m0) || (he.vertex === m0 && he.twin?.vertex === m1)) he.curve = curve;
    }

    // Through JSON: rebuilds the spatial index from the moved vertices.
    const out = new HalfEdgeMesh();
    out.fromJSON(mesh.toJSON());
    const faceA = out.faces.get(faceAId)!;
    const faceB = out.faces.get(faceBId)!;
    const edge = out.getFaceEdges(faceA, 'outer').find((he) => he.curve.type === 'surface-intersection')!;
    return { mesh: out, s1, s2, edge, curve: edge.curve as SurfaceIntersectionCurve, faceA, faceB };
}
