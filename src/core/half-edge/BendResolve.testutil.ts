/**
 * Shared fixtures for the ADR-100 bend re-solve tests (kernel and gizmo).
 * Built in the three frames of `PlaneResolve.testutil`. Not shipped
 * (`*.testutil.ts`).
 */
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Vertex } from './HalfEdgeMesh';
import { addCurvedPolygonPrismShell, addPolygonPrismShell } from './CuboidBuilder';
import { P, Y, Z, box, ell, neg, type Frame } from './PlaneResolve.testutil';
import './CurvedSurfaceBuilders';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';

/** A local displacement as a world vector (the frame's scale applies).
 * @internal */
export const D = (f: Frame, x: number, y: number, z: number): Vector3 => P(f, x, y, z).sub(P(f, 0, 0, 0));

/** A world point in the frame's local coordinates.
 * @internal */
export const toLocal = (f: Frame, p: Vector3): Vector3 => p.clone().applyMatrix4(f.m.clone().invert());

/** The vertex at a local position.
 * @internal */
export function vertexAt(m: HalfEdgeMesh, f: Frame, x: number, y: number, z: number): Vertex {
    const want = new Vector3(x, y, z);
    let best: Vertex | null = null;
    let bestD = Infinity;
    for (const v of m.vertices.values()) {
        const d = toLocal(f, v.position).distanceTo(want);
        if (d < bestD) { bestD = d; best = v; }
    }
    // The nearest vertex, and it must be the one meant: fixtures sit on a
    // grid no finer than a quarter of a unit.
    if (!best || bestD > 0.01) throw new Error(`no vertex at local (${x}, ${y}, ${z})`);
    return best;
}

/**
 * A house: the pentagon (±1, 0) (±1, 1) (0, 2) in local xz, 3 long in −y.
 * Two roof planes meet on the ridge x = 0, z = 2; the gables are pentagons.
 * @internal
 */
export function house(f: Frame): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    addPolygonPrismShell(
        m,
        [P(f, -1, 0, 0), P(f, 1, 0, 0), P(f, 1, 0, 1), P(f, 0, 0, 2), P(f, -1, 0, 1)],
        3 * f.s,
    );
    return m;
}

/**
 * The box with a pyramid roof (apex at local (0, 0, 2)): each top corner
 * of the box has four faces with four different planes.
 * @internal
 */
export function roofedBox(f: Frame): HalfEdgeMesh {
    const m = box(f);
    const c = [vertexAt(m, f, 1, 1, 1), vertexAt(m, f, -1, 1, 1), vertexAt(m, f, -1, -1, 1), vertexAt(m, f, 1, -1, 1)];
    const apex = m.makeEdgeVertex(c[0], P(f, 0, 0, 1)).vertex;
    for (let i = 1; i < 4; i++) m.makeFaceEdge(apex, c[i]);
    apex.position.copy(P(f, 0, 0, 2));
    return m;
}

/**
 * The L-prism with its top split along x = 1 into a rectangle and a
 * pentagon in one plane.
 * @internal
 */
export function splitEll(f: Frame): HalfEdgeMesh {
    const m = ell(f);
    const a = vertexAt(m, f, 0, 0, 1);
    const b = vertexAt(m, f, 3, 0, 1);
    let mid: Vertex | null = null;
    for (const he of m.halfEdges.values()) {
        if (he.vertex === b && he.twin?.vertex === a) {
            mid = m.splitEdge(he, P(f, 1, 0, 1));
            break;
        }
    }
    if (!mid) throw new Error('splitEll: no top front edge');
    m.makeFaceEdge(mid, vertexAt(m, f, 1, 1, 1));
    return m;
}

/**
 * {@link splitEll} with the rectangle half split again along x = 2: the
 * top is a pentagon and two rectangles in one plane.
 * @internal
 */
export function splitEllTwice(f: Frame): HalfEdgeMesh {
    const m = splitEll(f);
    const a = vertexAt(m, f, 1, 0, 1);
    const b = vertexAt(m, f, 3, 0, 1);
    let mid: Vertex | null = null;
    for (const he of m.halfEdges.values()) {
        if (he.vertex === b && he.twin?.vertex === a) {
            mid = m.splitEdge(he, P(f, 2, 0, 1));
            break;
        }
    }
    if (!mid) throw new Error('splitEllTwice: no top front edge');
    const c = vertexAt(m, f, 1, 1, 1);
    const d = vertexAt(m, f, 3, 1, 1);
    let back: Vertex | null = null;
    for (const he of m.halfEdges.values()) {
        if (he.vertex === d && he.twin?.vertex === c && he.face) {
            back = m.splitEdge(he, P(f, 2, 1, 1));
            break;
        }
    }
    if (!back) throw new Error('splitEllTwice: no top back edge');
    m.makeFaceEdge(mid, back);
    return m;
}

/**
 * The box with a square drawn on its top: the top has one hole.
 * @internal
 */
export function holedBox(f: Frame): HalfEdgeMesh {
    const m = box(f);
    const vs = [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]].map(([x, y]) => m.addVertex(P(f, x, y, 1)));
    for (let i = 0; i < 4; i++) sketchDrawSegment(m, vs[i], vs[(i + 1) % 4]);
    return m;
}

/**
 * A square prism with the side x = 1 bulged into a half-cylinder: its
 * caps have an arc edge, so they are not planar-with-straight-edges.
 * @internal
 */
export function bulgedBox(f: Frame): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    const line = { type: 'line' } as const;
    const dir = (v: Vector3) => v.clone().transformDirection(f.m).toArray() as [number, number, number];
    addCurvedPolygonPrismShell(
        m,
        [P(f, -1, -1, 0), P(f, 1, -1, 0), P(f, 1, 1, 0), P(f, -1, 1, 0)],
        [line, {
            type: 'arc',
            center: P(f, 1, 0, 0).toArray() as [number, number, number],
            normal: dir(Z),
            radius: f.s,
            startAngle: 0,
            sweepAngle: Math.PI,
            refAxis: dir(neg(Y)),
        }, line, line],
        f.s,
    );
    return m;
}

/**
 * A free-standing polygon sheet from local xy points (z = 0).
 * @internal
 */
export function sheet(f: Frame, pts: ReadonlyArray<readonly [number, number]>): { mesh: HalfEdgeMesh; vertices: Vertex[] } {
    const mesh = new HalfEdgeMesh();
    const vertices: Vertex[] = [mesh.addVertex(P(f, pts[0][0], pts[0][1], 0))];
    for (let i = 1; i < pts.length; i++) {
        vertices.push(mesh.makeEdgeVertex(vertices[i - 1], P(f, pts[i][0], pts[i][1], 0)).vertex);
    }
    mesh.makeFaceEdge(vertices[vertices.length - 1], vertices[0]);
    return { mesh, vertices };
}

/**
 * {@link holedBox} with the square raised `height` (0.25) as a boss: the
 * hole in the top has walls. A negative height sinks it as a pocket.
 * @internal
 */
export function bossedBox(f: Frame, height = 0.25): HalfEdgeMesh {
    const m = holedBox(f);
    const island = [...m.faces.values()].find((face) => {
        const vs = m.getFaceVertices(face, 'outer');
        return vs.length === 4 && vs.every((v) => Math.abs(toLocal(f, v.position).x) < 0.75 && Math.abs(toLocal(f, v.position).y) < 0.75);
    });
    if (!island) throw new Error('bossedBox: no island');
    m.extrudeFace(island, height * f.s);
    return m;
}

/**
 * A flat sheet (z = 0) of coplanar faces: a pentagon (with a point at
 * (−0.5, 1)) and, beside it across x = 1, a face whose far side is the
 * zigzag (3, 0) (3.5, 1) (3, 2). With `third`, a third face lies beyond
 * the zigzag, out to x = 4.
 * @internal
 */
export function pieceSheet(f: Frame, third: boolean): HalfEdgeMesh {
    const outline: Array<[number, number]> = third
        ? [[-0.5, 1], [0, 0], [1, 0], [3, 0], [4, 0], [4, 2], [3, 2], [1, 2], [0, 2]]
        : [[-0.5, 1], [0, 0], [1, 0], [3, 0], [3.5, 1], [3, 2], [1, 2], [0, 2]];
    const { mesh: m } = sheet(f, outline);
    m.makeFaceEdge(vertexAt(m, f, 1, 0, 0), vertexAt(m, f, 1, 2, 0));
    if (third) {
        const tip = m.makeEdgeVertex(vertexAt(m, f, 3, 0, 0), P(f, 3.5, 1, 0)).vertex;
        m.makeFaceEdge(tip, vertexAt(m, f, 3, 2, 0));
    }
    return m;
}

/**
 * A pentagonal prism (circumradius 1, height 1) under a roof of five kites
 * meeting at the apex (0, 0, 2): each wall's top is raised at its middle
 * to the kite's side, so the apex is a corner of five four-sided faces,
 * each in its own plane.
 * @internal
 */
export function kiteRoof(f: Frame): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    const ang = (k: number) => (2 * Math.PI * k) / 5;
    addPolygonPrismShell(m, [0, 1, 2, 3, 4].map((i) => P(f, Math.cos(ang(i)), Math.sin(ang(i)), 0)), f.s);
    // The kite (apex, M₋, Tᵢ, M₊) is flat when M's midpoint is on the line apex–Tᵢ.
    const c = Math.cos(Math.PI / 5), h = 2 - c * c;
    const mids = [0, 1, 2, 3, 4].map((i) => {
        const a = vertexAt(m, f, Math.cos(ang(i)), Math.sin(ang(i)), 1);
        const b = vertexAt(m, f, Math.cos(ang(i + 1)), Math.sin(ang(i + 1)), 1);
        const he = [...m.halfEdges.values()].find((x) => x.vertex === b && x.twin?.vertex === a)!;
        return m.splitEdge(he, a.position.clone().add(b.position).multiplyScalar(0.5));
    });
    const apex = m.makeEdgeVertex(mids[0], P(f, 0, 0, 1)).vertex;
    for (let i = 1; i < 5; i++) m.makeFaceEdge(apex, mids[i]);
    for (const v of mids) {
        const q = toLocal(f, v.position);
        v.position.copy(P(f, q.x, q.y, h));
    }
    apex.position.copy(P(f, 0, 0, 2));
    return m;
}
