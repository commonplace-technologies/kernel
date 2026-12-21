/**
 * ADR-110 phase 3 — the hand-built non-manifold fixtures every operation
 * is tested on (plan 110, "Phase 3"), each in three frames.
 *
 * Each extra face is drawn as a SHEET with its own vertices and its own
 * copy of the shared edge (what the interim build makes, ADR-110 Q8), and
 * joined onto the edge with `addEdgeUse`: a second use, a second fan at
 * each end (D4), and the radial ring stored at the faces' angles (D2).
 *
 * - a box [0, 2]³ with a fin on its upright x = y = 2;
 * - the same box with a second fin on the top edge y = z = 2, which meets
 *   the first at the box's corner (2, 2, 2) (a vertex with three fans);
 * - a 2 × 1 × 1 box with an inner wall at x = 1 (four edges with three
 *   faces each; two regions of space, b₂ = 2);
 * - two unit boxes sharing their vertical edge x = y = 1 (two closed uses
 *   of one edge, ADR-110 Q4);
 * - a cylinder (a circle raised by 2) with a flange: an annulus in the top
 *   cap's plane, outside the rim, joined onto the rim circle (a self-loop
 *   with two uses).
 *
 * `expected` is ADR-110 D5's closed form for the complex (each vertex and
 * edge once) and the cover (each fan and use once).
 */
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge, type Vertex } from './HalfEdgeMesh';
import { addOrientedCuboidShell, closeBottomFromNullFaceLoop } from './CuboidBuilder';
import { normalizeArcBasis, type ArcCurve } from './EdgeCurve';
import { radialEdgeOpsOrNull } from './RadialRingCore';
// Registers the face builders `HalfEdgeMesh`'s facade calls (`CurvedSurfaceBuildersCore.ts`).
import './CurvedSurfaceBuilders';

/**
 * A frame: origin, orthonormal axes and a scale.
 * @internal
 */
export interface RadialFrame { o: Vector3; u: Vector3; v: Vector3; n: Vector3; s: number }

function tilted(o: Vector3, uDir: Vector3, w: Vector3, s: number): RadialFrame {
    const u = uDir.clone().normalize();
    const n = u.clone().cross(w).normalize();
    const v = n.clone().cross(u).normalize();
    return { o, u, v, n, s };
}

/**
 * Axis-aligned; rotated off the origin; building scale, tilted, off the origin.
 * @internal
 */
export const RADIAL_FRAMES: Record<string, RadialFrame> = {
    'axis-aligned': { o: new Vector3(), u: new Vector3(1, 0, 0), v: new Vector3(0, 1, 0), n: new Vector3(0, 0, 1), s: 1 },
    'rotated, off the origin': tilted(new Vector3(-6, 3.5, 2.25), new Vector3(0.8, 0.5, -0.3), new Vector3(-0.2, 0.7, 0.6), 1),
    'building scale, tilted, off the origin': tilted(new Vector3(1375, -622.5, 417.5), new Vector3(0.3, -0.8, 0.2), new Vector3(0.5, 0.3, 0.8), 30),
};

/**
 * The point (x, y, z) of frame `f`.
 * @internal
 */
export const at = (f: RadialFrame, x: number, y: number, z: number): Vector3 =>
    f.o.clone().addScaledVector(f.u, x * f.s).addScaledVector(f.v, y * f.s).addScaledVector(f.n, z * f.s);

/**
 * The vertex of `mesh` at `p` (the nearest; throws when none is close).
 * @internal
 */
export function vertexAt(mesh: HalfEdgeMesh, p: Vector3): Vertex {
    let best: Vertex | null = null;
    let d = Infinity;
    for (const v of mesh.vertices.values()) {
        const x = v.position.distanceTo(p);
        if (x < d) { d = x; best = v; }
    }
    if (!best || d > Math.max(1, p.length()) * Number.EPSILON * 64) throw new Error('no vertex at the point');
    return best;
}

/**
 * The half-edge from `a` to `b` in `mesh` (any fan, any use; the first found).
 * @internal
 */
export function halfFromTo(mesh: HalfEdgeMesh, a: Vertex, b: Vertex): HalfEdge {
    const h = [...mesh.halfEdges.values()].find((x) => x.vertex === b && x.twin?.vertex === a);
    if (!h) throw new Error('no half-edge between the vertices');
    return h;
}

/**
 * A free quad sheet on the four points, drawn as a loop of lines.
 * @internal
 */
export function addQuadSheet(mesh: HalfEdgeMesh, corners: readonly Vector3[]): { face: Face; vs: Vertex[] } {
    const before = new Set(mesh.faces.keys());
    const vs = corners.map((p) => mesh.addVertex(p.clone()));
    for (let i = 0; i < vs.length; i++) mesh.makeFaceEdge(vs[i], vs[(i + 1) % vs.length]);
    const made = [...mesh.faces.values()].filter((x) => !before.has(x.id));
    if (made.length !== 1) throw new Error(`the sheet made ${made.length} faces`);
    return { face: made[0], vs };
}

/**
 * `addEdgeUse` through the registered radial ring module.
 * @internal
 */
export function joinUse(mesh: HalfEdgeMesh, target: HalfEdge, use: HalfEdge): HalfEdge {
    const ops = radialEdgeOpsOrNull();
    if (!ops) throw new Error('the radial ring module is not loaded');
    return ops.addEdgeUse(mesh, target, use);
}

/**
 * ADR-110 D5's closed forms.
 * @internal
 */
export interface RadialExpected {
    V: number; E: number; F: number; H: number;
    b0: number; b2: number;
    coverV: number; coverE: number;
    extraFans: number; extraUses: number;
}

/**
 * A built fixture.
 * @internal
 */
export interface RadialFixture {
    mesh: HalfEdgeMesh;
    expected: RadialExpected;
    /** One half of each edge with more than one use. */
    shared: HalfEdge[];
    /** The faces that are not part of a closed shell (the sheets). */
    sheets: Face[];
}

function box(mesh: HalfEdgeMesh, f: RadialFrame, x0: number, y0: number, dx: number, dy: number, h: number): void {
    addOrientedCuboidShell(mesh, [at(f, x0, y0, 0), at(f, x0 + dx, y0, 0), at(f, x0 + dx, y0 + dy, 0), at(f, x0, y0 + dy, 0)], h * f.s);
}

/** The fin on the upright x = y = 2 of the box [0, 2]³, turned `deg` from +x toward −y. */
function finOnUpright(mesh: HalfEdgeMesh, f: RadialFrame, deg: number): { shared: HalfEdge; sheet: Face } {
    const t = (deg * Math.PI) / 180;
    const dx = 1.2 * Math.cos(t), dy = -1.2 * Math.sin(t);
    const lo = vertexAt(mesh, at(f, 2, 2, 0));
    const hi = vertexAt(mesh, at(f, 2, 2, 2));
    const { face, vs } = addQuadSheet(mesh, [at(f, 2, 2, 0), at(f, 2, 2, 2), at(f, 2 + dx, 2 + dy, 2), at(f, 2 + dx, 2 + dy, 0)]);
    const target = halfFromTo(mesh, lo, hi);
    joinUse(mesh, target, halfFromTo(mesh, vs[0], vs[1]));
    return { shared: target, sheet: face };
}

/**
 * A box [0, 2]³ with a fin on its upright x = y = 2.
 * @internal
 */
export function boxWithFin(f: RadialFrame): RadialFixture {
    const mesh = new HalfEdgeMesh();
    box(mesh, f, 0, 0, 2, 2, 2);
    const { shared, sheet } = finOnUpright(mesh, f, 20);
    return {
        mesh, shared: [shared], sheets: [sheet],
        expected: { V: 10, E: 15, F: 7, H: 0, b0: 1, b2: 1, coverV: 12, coverE: 16, extraFans: 2, extraUses: 1 },
    };
}

/**
 * The box with a fin on the upright and one on the top edge y = z = 2: they meet at (2, 2, 2).
 * @internal
 */
export function boxWithTwoFins(f: RadialFrame): RadialFixture {
    const mesh = new HalfEdgeMesh();
    box(mesh, f, 0, 0, 2, 2, 2);
    const a = finOnUpright(mesh, f, 20);
    const c = Math.SQRT1_2 * 1.2;
    const p = vertexAt(mesh, at(f, 0, 2, 2));
    const q = vertexAt(mesh, at(f, 2, 2, 2));
    const { face, vs } = addQuadSheet(mesh, [at(f, 0, 2, 2), at(f, 2, 2, 2), at(f, 2, 2 + c, 2 + c), at(f, 0, 2 + c, 2 + c)]);
    const target = halfFromTo(mesh, p, q);
    joinUse(mesh, target, halfFromTo(mesh, vs[0], vs[1]));
    return {
        mesh, shared: [a.shared, target], sheets: [a.sheet, face],
        expected: { V: 12, E: 18, F: 8, H: 0, b0: 1, b2: 1, coverV: 16, coverE: 20, extraFans: 4, extraUses: 2 },
    };
}

/**
 * A 2 × 1 × 1 box with an inner wall at x = 1.
 * @internal
 */
export function boxWithInnerWall(f: RadialFrame): RadialFixture {
    const mesh = new HalfEdgeMesh();
    box(mesh, f, 0, 0, 2, 1, 1);
    // Split the four long edges at x = 1 and divide each long face there.
    const mids: Vertex[] = [];
    for (const [y, z] of [[0, 0], [1, 0], [1, 1], [0, 1]] as const) {
        const e = halfFromTo(mesh, vertexAt(mesh, at(f, 0, y, z)), vertexAt(mesh, at(f, 2, y, z)));
        mids.push(mesh.splitEdge(e, at(f, 1, y, z)));
    }
    for (let i = 0; i < 4; i++) mesh.makeFaceEdge(mids[i], mids[(i + 1) % 4]);
    if (mesh.faces.size !== 10) throw new Error(`the divided box has ${mesh.faces.size} faces`);
    const { face, vs } = addQuadSheet(mesh, [at(f, 1, 0, 0), at(f, 1, 1, 0), at(f, 1, 1, 1), at(f, 1, 0, 1)]);
    // Read every pair first: each join merges two of the wall's corners
    // into the box's.
    const pairs = [0, 1, 2, 3].map((i) => ({
        target: halfFromTo(mesh, mids[i], mids[(i + 1) % 4]),
        use: halfFromTo(mesh, vs[i], vs[(i + 1) % 4]),
    }));
    const shared: HalfEdge[] = [];
    for (const { target, use } of pairs) {
        shared.push(target);
        joinUse(mesh, target, use);
    }
    return {
        mesh, shared, sheets: [face],
        expected: { V: 12, E: 20, F: 11, H: 0, b0: 1, b2: 2, coverV: 16, coverE: 24, extraFans: 4, extraUses: 4 },
    };
}

/**
 * Two unit boxes sharing their vertical edge x = y = 1.
 * @internal
 */
export function twoBoxesSharingAnEdge(f: RadialFrame): RadialFixture {
    const mesh = new HalfEdgeMesh();
    box(mesh, f, 0, 0, 1, 1, 1);
    const lo = vertexAt(mesh, at(f, 1, 1, 0));
    const hi = vertexAt(mesh, at(f, 1, 1, 1));
    const target = halfFromTo(mesh, lo, hi);
    const before = new Set(mesh.vertices.keys());
    box(mesh, f, 1, 1, 1, 1, 1);
    const fresh = [...mesh.vertices.values()].filter((v) => !before.has(v.id));
    const near = (p: Vector3) => fresh.reduce((b, v) => (v.position.distanceTo(p) < b.position.distanceTo(p) ? v : b));
    const use = halfFromTo(mesh, near(at(f, 1, 1, 0)), near(at(f, 1, 1, 1)));
    joinUse(mesh, target, use);
    return {
        mesh, shared: [target], sheets: [],
        expected: { V: 14, E: 23, F: 12, H: 0, b0: 1, b2: 2, coverV: 16, coverE: 24, extraFans: 2, extraUses: 1 },
    };
}

/**
 * A cylinder of radius 1 and height 2 about the frame's axis, with a
 * flange: an annulus of radii 1 and 2 in the top cap's plane, joined
 * onto the top rim circle.
 * @internal
 */
export function cylinderWithFlange(f: RadialFrame): RadialFixture & { rim: HalfEdge } {
    const mesh = new HalfEdgeMesh();
    const { face: disk } = mesh.makeCircleEdge(at(f, 0, 0, 0), f.s, f.n, f.u);
    const bottom = disk.outerLoop!.twin!;
    mesh.extrudeFace(disk, 2 * f.s);
    closeBottomFromNullFaceLoop(mesh, bottom);
    const top = vertexAt(mesh, at(f, 1, 0, 2));
    const rim = [...mesh.halfEdges.values()].find((h) => h.vertex === top && h.twin?.vertex === top);
    if (!rim) throw new Error('no top rim');
    // The flange: a disc of radius 2, a circle of radius 1 imprinted on it
    // (the same circle as the rim), and the inner disc removed.
    const { face: flange } = mesh.makeCircleEdge(at(f, 0, 0, 2), 2 * f.s, f.n, f.u);
    const arc: ArcCurve = normalizeArcBasis({
        type: 'arc', center: at(f, 0, 0, 2), normal: f.n.clone(), radius: f.s,
        startAngle: 0, sweepAngle: 2 * Math.PI, refAxis: f.u.clone(),
    });
    const imprint = mesh.imprintMonogon(flange, at(f, 1, 0, 2), arc, { kind: 'planar' });
    mesh.deleteEntities(new Set([imprint.disc.id]));
    const hole = flange.innerLoops[0];
    joinUse(mesh, rim, hole);
    return {
        mesh, rim, shared: [rim], sheets: [flange],
        expected: { V: 3, E: 4, F: 4, H: 1, b0: 1, b2: 1, coverV: 4, coverE: 5, extraFans: 1, extraUses: 1 },
    };
}

/**
 * Every fixture, by name.
 * @internal
 */
export const RADIAL_FIXTURES: Record<string, (f: RadialFrame) => RadialFixture> = {
    'a box with a fin on one edge': boxWithFin,
    'a box with fins on two adjacent edges': boxWithTwoFins,
    'a 2 × 1 × 1 box with an inner wall': boxWithInnerWall,
    'two boxes sharing an edge': twoBoxesSharingAnEdge,
    'a cylinder with a flange on its rim': cylinderWithFlange,
};
