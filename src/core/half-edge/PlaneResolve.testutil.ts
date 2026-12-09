/**
 * Shared fixtures for the ADR-101 plane-move and wall tests: three frames
 * and solids built natively in each. Not shipped (`*.testutil.ts`).
 */
import { Euler, Matrix4, Quaternion, Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type Vertex } from './HalfEdgeMesh';
import { addPolygonPrismShell, closeBottomFromNullFaceLoop } from './CuboidBuilder';
import type { ArcCurve } from './EdgeCurve';
import { TOLERANCES } from '../math/KernelTolerances';
// Registers the face builders `HalfEdgeMesh`'s facade calls (`CurvedSurfaceBuildersCore.ts`).
import './CurvedSurfaceBuilders';

/** @internal */
export interface Frame { name: string; m: Matrix4; s: number }

const frame = (name: string, euler: Euler, at: Vector3, s: number): Frame => ({
    name,
    s,
    m: new Matrix4().compose(at, new Quaternion().setFromEuler(euler), new Vector3(s, s, s)),
});

/**
 * Axis-aligned; rotated, tilted and off-origin; building scale.
 * @internal
 */
export const FRAMES: Frame[] = [
    frame('axis-aligned', new Euler(), new Vector3(), 1),
    frame('tilted, off-origin', new Euler(0.61, -0.37, 1.13), new Vector3(137.3, -84.1, 22.7), 1),
    frame('building scale', new Euler(-0.23, 0.48, 2.2), new Vector3(310, -160, 45), 25),
];

/** A local point in the frame.
 * @internal */
export const P = (f: Frame, x: number, y: number, z: number) => new Vector3(x, y, z).applyMatrix4(f.m);
/** @internal */
export const X = new Vector3(1, 0, 0);
/** @internal */
export const Y = new Vector3(0, 1, 0);
/** @internal */
export const Z = new Vector3(0, 0, 1);
/** @internal */
export const neg = (v: Vector3) => v.clone().negate();

/**
 * A 2 × 2 × 1 block: x, y ∈ [−1, 1], z ∈ [0, 1] (local).
 * @internal
 */
export function box(f: Frame): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    addPolygonPrismShell(m, [P(f, -1, -1, 0), P(f, 1, -1, 0), P(f, 1, 1, 0), P(f, -1, 1, 0)], f.s);
    return m;
}
/**
 * A hexagonal prism, circumradius 1, height 1.
 * @internal
 */
export function hex(f: Frame): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    const c: Vector3[] = [];
    for (let i = 0; i < 6; i++) c.push(P(f, Math.cos(i * Math.PI / 3), Math.sin(i * Math.PI / 3), 0));
    addPolygonPrismShell(m, c, f.s);
    return m;
}
/**
 * An L-prism: a 3 × 3 square less the quadrant x, y > 1; height 1.
 * @internal
 */
export function ell(f: Frame): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    addPolygonPrismShell(
        m,
        [P(f, 0, 0, 0), P(f, 3, 0, 0), P(f, 3, 1, 0), P(f, 1, 1, 0), P(f, 1, 3, 0), P(f, 0, 3, 0)],
        f.s,
    );
    return m;
}
/**
 * The box with its top (z = 1) scaled to half about the axis: four leaning trapezoid sides.
 * @internal
 */
export function frustum(f: Frame): HalfEdgeMesh {
    const m = box(f);
    const inv = f.m.clone().invert();
    for (const v of m.vertices.values()) {
        const l = v.position.clone().applyMatrix4(inv);
        if (l.z > 0.5) v.position.copy(new Vector3(l.x * 0.5, l.y * 0.5, 1).applyMatrix4(f.m));
    }
    return m;
}
/**
 * A square pyramid on [0, 1]² with its apex above the center: four faces meet at the apex.
 * @internal
 */
export function pyramid(f: Frame): { mesh: HalfEdgeMesh; apex: Vertex } {
    const mesh = new HalfEdgeMesh();
    const v1 = mesh.addVertex(P(f, 0, 0, 0));
    const { vertex: v2 } = mesh.makeEdgeVertex(v1, P(f, 1, 0, 0));
    const { vertex: v3 } = mesh.makeEdgeVertex(v2, P(f, 1, 1, 0));
    const { vertex: v4 } = mesh.makeEdgeVertex(v3, P(f, 0, 1, 0));
    mesh.makeFaceEdge(v4, v1);
    const [apex] = mesh.extrudeFace([...mesh.faces.values()][0], f.s, undefined, 0);
    return { mesh, apex };
}

/** A face's outward normal in the frame's local axes.
 * @internal */
export const localNormal = (m: HalfEdgeMesh, f: Frame, face: Face): Vector3 =>
    m.computePathNormal(m.getFaceVertices(face, 'outer')).normalize().transformDirection(f.m.clone().invert());

/** A face's corner centroid in the frame's local coordinates.
 * @internal */
export const localCentroid = (m: HalfEdgeMesh, f: Frame, face: Face): Vector3 => {
    const vs = m.getFaceVertices(face, 'outer');
    const c = new Vector3();
    for (const v of vs) c.add(v.position);
    return c.divideScalar(vs.length).applyMatrix4(f.m.clone().invert());
};

/**
 * The face whose outward normal (local) is `n`, nearest to `near` (local) when several are.
 * @internal
 */
export function pick(m: HalfEdgeMesh, f: Frame, n: Vector3, near?: Vector3): Face {
    let best: Face | null = null;
    let bestD = Infinity;
    const want = n.clone().normalize();
    for (const face of m.faces.values()) {
        if (localNormal(m, f, face).dot(want) < 0.999999) continue;
        const d = near ? localCentroid(m, f, face).distanceTo(near) : 0;
        if (d < bestD) { bestD = d; best = face; }
    }
    if (!best) throw new Error(`no face with local normal ${want.toArray()}`);
    return best;
}


// ─── Curved solids (ADR-101 Phase 6) ─────────────────────────────────────────

/** How close a fixture coordinate must be to count as the one asked for.
 * @internal */
export const FIXTURE_EPS = TOLERANCES.facePlanarity;

const dir = (f: Frame, v: Vector3) => v.clone().transformDirection(f.m);

/**
 * A cylinder (or, with `scale ≠ 1`, a cone frustum) on the local z axis:
 * radius 1 at z = 0, radius `scale` at z = 1. `circle` draws the base as
 * one full circle (a wall with a seam); otherwise as two half circles.
 * @internal
 */
export function round(f: Frame, circle: boolean, scale = 1): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    if (circle) {
        const disk = m.makeCircleEdge(P(f, 0, 0, 0), f.s, dir(f, Z)).face;
        const bottom = disk.outerLoop!.twin!;
        m.extrudeFace(disk, f.s, undefined, scale);
        closeBottomFromNullFaceLoop(m, bottom);
        return m;
    }
    // Two half circles wind against their arcs, so the disc is drawn at
    // the top and raised downward.
    const v1 = m.addVertex(P(f, scale, 0, 1));
    const v2 = m.addVertex(P(f, -scale, 0, 1));
    const arc = (start: number): ArcCurve => ({
        type: 'arc', center: P(f, 0, 0, 1), normal: dir(f, Z), radius: scale * f.s,
        startAngle: start, sweepAngle: Math.PI, refAxis: dir(f, X),
    });
    m.makeArcEdge(v1, v2, arc(0));
    m.makeArcEdge(v1, v2, arc(Math.PI), false, true);
    const disk = [...m.faces.values()][0];
    const bottom = disk.outerLoop!.twin!;
    m.extrudeFace(disk, -f.s, undefined, 1 / scale);
    closeBottomFromNullFaceLoop(m, bottom);
    return m;
}

/**
 * Half a cylinder: the half disc y ≥ 0 of radius 1, from z = 0 to z = 1.
 * One curved wall, one flat back (y = 0), two half-disc caps.
 * @internal
 */
export function halfRound(f: Frame): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    const v1 = m.addVertex(P(f, 1, 0, 0));
    const v2 = m.addVertex(P(f, -1, 0, 0));
    m.makeFaceEdge(v2, v1);
    m.makeArcEdge(v1, v2, {
        type: 'arc', center: P(f, 0, 0, 0), normal: dir(f, Z), radius: f.s,
        startAngle: 0, sweepAngle: Math.PI, refAxis: dir(f, X),
    }, false, true);
    const disk = [...m.faces.values()][0];
    const bottom = disk.outerLoop!.twin!;
    m.extrudeFace(disk, f.s);
    closeBottomFromNullFaceLoop(m, bottom);
    return m;
}

/**
 * A D-shaft: the disc of radius 1 less the part below the chord y = −h
 * (0 < h < 1), from z = 0 to z = 1. One round wall of more than a half
 * turn, one flat (y = −h) whose plane misses the axis, two caps.
 * @internal
 */
export function dShaft(f: Frame, h: number): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    const c = Math.sqrt(1 - h * h);
    const v1 = m.addVertex(P(f, c, -h, 0));
    const v2 = m.addVertex(P(f, -c, -h, 0));
    m.makeFaceEdge(v2, v1);
    m.makeArcEdge(v1, v2, {
        type: 'arc', center: P(f, 0, 0, 0), normal: dir(f, Z), radius: f.s,
        startAngle: -Math.asin(h), sweepAngle: Math.PI + 2 * Math.asin(h), refAxis: dir(f, X),
    }, false, true);
    const disk = [...m.faces.values()][0];
    const bottom = disk.outerLoop!.twin!;
    m.extrudeFace(disk, f.s);
    closeBottomFromNullFaceLoop(m, bottom);
    return m;
}

/**
 * The area of a D-shaft's section: the disc of radius `r` less the
 * segment beyond the chord at distance `h` from the center.
 * @internal
 */
export const dShaftArea = (r: number, h: number): number =>
    Math.PI * r * r - (r * r * Math.acos(h / r) - h * Math.sqrt(r * r - h * h));

/** A point in the frame's local coordinates.
 * @internal */
export const toLocal = (f: Frame, p: Vector3): Vector3 => p.clone().applyMatrix4(f.m.clone().invert());

/**
 * The flat faces of `m` whose every vertex sits at local height `z`.
 * @internal
 */
export function flatAt(m: HalfEdgeMesh, f: Frame, z: number): Face {
    for (const face of m.faces.values()) {
        const vs = m.getFaceVertices(face, 'outer');
        if (vs.every((v) => Math.abs(toLocal(f, v.position).z - z) < FIXTURE_EPS)) return face;
    }
    throw new Error(`no flat face at local z = ${z}`);
}

/**
 * The faces of `m` that span local heights 0 to 1 and bulge (a vertex-to-vertex
 * chord is not the whole edge): the curved walls.
 * @internal
 */
export function curvedWalls(m: HalfEdgeMesh): Face[] {
    return [...m.faces.values()].filter((face) => {
        if (face.surface.kind !== 'ruled') return false;
        const { railA, railB } = face.surface;
        return railA.curve.type === 'arc' && railB.curve.type === 'arc'
            && railA.curve.center.distanceTo(railB.curve.center) > 0;
    });
}
