/**
 * Fixtures and INDEPENDENT measures for decals on torsal hosts (ADR-026
 * slice 4c-T): oblique cylinders and cones, and developable-bezier
 * patches, each with no closed-form development.
 *
 * The measures read the 3D surface only — rails sampled through the
 * kernel's sampler, a point's (u, v) found by `projectPointToRuledUV` —
 * never the development, so a wrong development cannot confirm itself.
 * @internal
 */
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import type { BezierCurve } from './EdgeCurve';
import type { RulingFamily } from '../math/BezierMath';
import { hasRails } from './FaceSurface';
import { sampleHalfEdgeAtParameters } from './EdgeTessellation';
import { projectPointToRuledUV } from './PointLocation';
import { buildMonogonSolid, shearTopRail } from './DevelopedArcTrim.testutil';
// Registers the face builders `HalfEdgeMesh`'s facade calls (`CurvedSurfaceBuildersCore.ts`).
import './CurvedSurfaceBuilders';

/**
 * A torsal host: its mesh and wall, a decal that fits, and a length scale.
 * @internal
 */
export interface TorsalHost {
    name: string;
    mesh: HalfEdgeMesh;
    wall: Face;
    center: [number, number];
    r: number;
    scale: number;
    /** A closed solid (a through-cut has a far side to come out of). */
    solid: boolean;
}

function monogon(name: string, opts: { radius: number; height: number; scale?: number; center?: Vector3; axis?: Vector3 }, shift: Vector3, r: number): () => TorsalHost {
    return () => {
        const { mesh, wall } = buildMonogonSolid(opts);
        shearTopRail(wall, opts.center ?? new Vector3(), shift);
        return { name, mesh, wall, center: [0.3, 0.5], r, scale: Math.max(opts.radius, opts.height), solid: true };
    };
}

function bezier(name: string, family: RulingFamily, r: number): () => TorsalHost {
    return () => {
        const mesh = new HalfEdgeMesh();
        const curve: BezierCurve = {
            type: 'bezier-cubic',
            controls: [new Vector3(0, 0, 0), new Vector3(2, 4, 0), new Vector3(4, 4, 0), new Vector3(6, 0, 0)],
        };
        const v0 = mesh.addVertex(curve.controls[0].clone());
        const v3 = mesh.addVertex(curve.controls[3].clone());
        const rail = mesh.makeBezierEdge(v0, v3, curve);
        const wall = mesh.makeDevelopableBezierFaceFromRail(rail, family);
        if (!wall) throw new Error(`${name}: no patch`);
        return { name, mesh, wall, center: [0.5, 0.5], r, scale: 6, solid: false };
    };
}

const TILT_AXIS = new Vector3(0.31, -0.52, 0.79).normalize();
const TILT_E1 = new Vector3(1, 0, 0).addScaledVector(TILT_AXIS, -TILT_AXIS.x).normalize();

/** @internal */
export const TORSAL_HOSTS: Array<() => TorsalHost> = [
    monogon('oblique cylinder', { radius: 5, height: 8 }, new Vector3(2, 0.7, 0), 1.2),
    monogon('oblique cone', { radius: 5, height: 8, scale: 0.6 }, new Vector3(1.5, 0.5, 0), 1),
    monogon(
        'oblique cylinder, tilted + off-origin, building scale',
        { radius: 20, height: 40, center: new Vector3(250, -130, 12), axis: TILT_AXIS },
        TILT_E1.clone().multiplyScalar(7),
        5,
    ),
    bezier('cylinder over a Bézier', { kind: 'cylindrical', offset: new Vector3(0.8, 0.6, 3) }, 0.6),
    bezier('cone over a Bézier', { kind: 'conic', apex: new Vector3(3, 1, 9), scale: 0.5 }, 0.5),
];

/**
 * `S(u, v)` in the surface convention (rail B read at `1 − u`).
 * @internal
 */
export function surfaceOf(face: Face): (u: number, v: number) => Vector3 {
    if (!hasRails(face.surface)) throw new Error('no rails');
    const { railA, railB } = face.surface;
    return (u, v) => {
        const [a] = sampleHalfEdgeAtParameters(railA, [u]);
        const [b] = sampleHalfEdgeAtParameters(railB, [1 - u]);
        return a.multiplyScalar(1 - v).addScaledVector(b, v);
    };
}

/**
 * Distance from `p` to the host surface.
 * @internal
 */
export function offSurface(face: Face, p: Vector3): number {
    const uv = projectPointToRuledUV(p, face);
    return uv ? Math.sqrt(uv.distSq) : Infinity;
}

/** `|S_u × S_v|` at (u, v), by central differences on the 3D surface. */
function jacobian(S: (u: number, v: number) => Vector3, u: number, v: number): number {
    const h = 2 ** -20;
    const su = S(u + h, v).sub(S(u - h, v)).divideScalar(2 * h);
    const sv = S(u, 1).sub(S(u, 0));
    return su.cross(sv).length();
}

/** Dunavant degree-5 rule on a triangle (barycentrics, weights sum to 1). */
const TRI_RULE: Array<[number, number, number, number]> = (() => {
    const a1 = 0.059715871789770, b1 = 0.470142064105115, w1 = 0.132394152788506;
    const a2 = 0.797426985353087, b2 = 0.101286507323456, w2 = 0.125939180544827;
    return [
        [1 / 3, 1 / 3, 1 / 3, 0.225],
        [a1, b1, b1, w1], [b1, a1, b1, w1], [b1, b1, a1, w1],
        [a2, b2, b2, w2], [b2, a2, b2, w2], [b2, b2, a2, w2],
    ];
})();

/**
 * The 3D surface area inside a closed ring of 3D points lying on `face`:
 * the ring's (u, v) pre-image by projection (unwrapped on a closed band),
 * fanned from its centroid, and `|S_u × S_v|` integrated over each
 * triangle with a degree-5 rule. Independent of any development.
 * @internal
 */
export function areaInsideRing(face: Face, ring: readonly Vector3[]): number {
    if (!hasRails(face.surface)) throw new Error('no rails');
    const { railA, railB } = face.surface;
    const closed = railA.twin?.vertex === railA.vertex && railB.twin?.vertex === railB.vertex;
    const S = surfaceOf(face);
    const uv: Array<[number, number]> = [];
    for (const p of ring) {
        const q = projectPointToRuledUV(p, face);
        if (!q) throw new Error('a ring point does not invert');
        let u = q.u;
        if (closed && uv.length > 0) u += Math.round(uv[uv.length - 1][0] - u);
        uv.push([u, q.v]);
    }
    const wrap = (u: number) => (closed ? u - Math.floor(u) : u);
    const cu = uv.reduce((s, p) => s + p[0], 0) / uv.length;
    const cv = uv.reduce((s, p) => s + p[1], 0) / uv.length;
    let area = 0;
    for (let i = 0; i < uv.length; i++) {
        const [u1, v1] = uv[i];
        const [u2, v2] = uv[(i + 1) % uv.length];
        const tri = Math.abs((u1 - cu) * (v2 - cv) - (u2 - cu) * (v1 - cv)) / 2;
        let sum = 0;
        for (const [l0, l1, l2, w] of TRI_RULE) {
            const u = l0 * cu + l1 * u1 + l2 * u2;
            const v = l0 * cv + l1 * v1 + l2 * v2;
            sum += w * jacobian(S, wrap(u), v);
        }
        area += tri * sum;
    }
    return area;
}
