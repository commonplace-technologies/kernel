/**
 * The compose converter on a wall that does not unroll.
 *
 * A rail-pair face `S(u, v) = (1 − v)·A(u) + v·B(u)` that twists (its
 * `S_uv` has a normal part) is gridded by its twist as well as by its
 * rails (`RuledTwistGrid`), and a trimmed face on it (a wall with a hole,
 * the disc in the hole) splits its columns into rows. These tests measure
 * the soup against the surface WITHOUT the converter: the hyperbolic
 * paraboloid's own equation `z = x·y`, and otherwise the nearest point on
 * the chart by Newton (`footOnWall`, central differences of the rails);
 * areas by quadrature of the chart (`enclosedArea`).
 *
 * Walls: the hypar, a general twisted quad, a ruled band between tilted
 * circles (a closed solid), and a box whose top is twisted; each in three
 * frames (axis-aligned; rotated about a skew axis off the origin; building
 * scale, tilted, off the origin).
 */
// The edit lane, registered at load: this file builds meshes as it is collected (its first-paint rule).
import '../kernel';
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import type { Face, HalfEdgeMesh } from './HalfEdgeMesh';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { RAIL_ACCESS } from './DevelopedArcTrim';
import { geodesicCircleUVAt } from './GeodesicCircleTrim';
import type { GeodesicCircleTrim } from './EdgeCurve';
import { imprintDevelopedCircle } from './DevelopedCircleImprint';
import { halfEdgeToMeshGL } from './MeshGLConverter';
import { computeFaceSurfaceArea } from './FaceArea';
import {
    FRAMES, enclosedArea, footOnWall, hyparSheet, tiltedBand, twistedQuad, twistedTopBox,
    type Frame, type GWall,
} from './GeodesicCircle.testutil';
import { deviationOfSurface } from './RenderDeviation';
import { RENDER_DEVIATION_REL } from '../math/tolerances/halfEdge';

beforeAll(async () => {
    await loadDevelopedArcEvaluator();
}, 120_000);

type Tri = [Vector3, Vector3, Vector3];

function render(mesh: HalfEdgeMesh) {
    const ids = new Map<string, number>();
    let k = 1;
    for (const face of mesh.faces.values()) ids.set(face.id, k++);
    return { gl: halfEdgeToMeshGL(mesh, 0, undefined, ids), ids };
}

function trianglesOf(s: ReturnType<typeof render>, face: Face): Tri[] {
    const id = s.ids.get(face.id)!;
    const { triVerts: tri, vertProperties: pos } = s.gl;
    const v = (i: number) => new Vector3(pos[3 * i], pos[3 * i + 1], pos[3 * i + 2]);
    const out: Tri[] = [];
    for (let t = 0; t < tri.length / 3; t++) {
        if (s.gl.faceID![t] === id) out.push([v(tri[3 * t]), v(tri[3 * t + 1]), v(tri[3 * t + 2])]);
    }
    return out;
}

const area = (ts: Tri[]) => ts.reduce((a, [p, q, r]) => a + q.clone().sub(p).cross(r.clone().sub(p)).length() / 2, 0);

/** Directed edges with no reverse. */
function openDirected(tri: Uint32Array): number {
    const count = new Map<string, number>();
    for (let i = 0; i < tri.length; i += 3) {
        for (let j = 0; j < 3; j++) {
            const e = `${tri[i + j]}>${tri[i + (j + 1) % 3]}`;
            count.set(e, (count.get(e) ?? 0) + 1);
        }
    }
    let open = 0;
    for (const [e, c] of count) {
        const [a, b] = e.split('>');
        open += Math.abs(c - (count.get(`${b}>${a}`) ?? 0));
    }
    return open;
}

/** A sheet's soup is open along its own outline only: count the open
 * directed edges whose midpoint is not on the sheet's four sides. */
function openOffOutline(s: ReturnType<typeof render>, w: GWall): number {
    const { triVerts: tri, vertProperties: pos } = s.gl;
    const P = (i: number) => new Vector3(pos[3 * i], pos[3 * i + 1], pos[3 * i + 2]);
    const corners = w.mesh.getFaceVertices(w.host).map((v) => v.position.clone());
    const onOutline = (m: Vector3) => corners.some((a, i) => {
        const b = corners[(i + 1) % corners.length];
        const ab = b.clone().sub(a);
        const t = m.clone().sub(a).dot(ab) / ab.lengthSq();
        return t > -1e-9 && t < 1 + 1e-9 && a.clone().addScaledVector(ab, t).distanceTo(m) < 1e-6 * w.scale;
    });
    const count = new Map<string, number>();
    for (let i = 0; i < tri.length; i += 3) {
        for (let j = 0; j < 3; j++) {
            const e = `${tri[i + j]}>${tri[i + (j + 1) % 3]}`;
            count.set(e, (count.get(e) ?? 0) + 1);
        }
    }
    let open = 0;
    for (const [e, c] of count) {
        const [a, b] = e.split('>').map(Number);
        if (c === (count.get(`${b}>${a}`) ?? 0)) continue;
        if (!onOutline(P(a).add(P(b)).multiplyScalar(0.5))) open++;
    }
    return open;
}

/**
 * How far a point is from the wall, measured without the converter: the
 * hypar's own equation, else the chart's nearest point.
 */
function offWall(w: GWall & { offSurface?: (p: Vector3) => number }, host: Face, p: Vector3): number {
    if (w.offSurface) return w.offSurface(p);
    return footOnWall(host, p)!.point.distanceTo(p);
}

/** The farthest any triangle's centroid or edge midpoint is from the wall. */
function maxSag(w: GWall & { offSurface?: (p: Vector3) => number }, host: Face, ts: Tri[]): number {
    let worst = 0;
    for (const [a, b, c] of ts) {
        for (const m of [
            a.clone().add(b).add(c).divideScalar(3),
            a.clone().add(b).multiplyScalar(0.5),
            b.clone().add(c).multiplyScalar(0.5),
            c.clone().add(a).multiplyScalar(0.5),
        ]) worst = Math.max(worst, offWall(w, host, m));
    }
    return worst;
}

/** The disc radius each wall takes (local units). */
const WALLS: Array<{ make: (f: Frame) => GWall & { offSurface?: (p: Vector3) => number }; r: number; solid: boolean }> = [
    { make: hyparSheet, r: 0.8, solid: false },
    { make: twistedQuad, r: 0.9, solid: false },
    { make: (f) => tiltedBand(f), r: 1.5, solid: true },
    { make: twistedTopBox, r: 0.8, solid: true },
];

/**
 * The budget a soup point may sit off the wall. The grid holds the wall's
 * own chord deviation (`deviationOfSurface`) in each cell; the chart's foot is found to ~1e-9 of the
 * scale, and a coordinate is rounded to float32 in the soup (`|p|·2⁻²⁴`
 * — 1.7e-5 at the building-scale frame's offset).
 */
function budget(w: GWall): number {
    const reach = w.mesh.getFaceVertices(w.host).reduce((m, v) => Math.max(m, v.position.length()), 0) + w.scale;
    return deviationOfSurface(w.host) * 1.02 + 4 * reach * 2 ** -24;
}

describe('the compose converter on a wall that does not unroll', () => {
    for (const f of FRAMES) {
        for (const c of WALLS) {
            const name = c.make(f).name;

            it(`[${name}] the plain wall's soup lies on the wall within the render deviation`, () => {
                const w = c.make(f);
                const s = render(w.mesh);
                const ts = trianglesOf(s, w.host);
                expect(ts.length).toBeGreaterThan(0);
                expect(maxSag(w, w.host, ts)).toBeLessThan(budget(w));
                if (c.solid) expect(openDirected(s.gl.triVerts)).toBe(0);
            }, 120_000);

            it(`[${name}] a circle on it: wall and disc lie on the wall, the disc has the ring's area, the soup closes`, () => {
                const plain = c.make(f);
                const plainArea = area(trianglesOf(render(plain.mesh), plain.host));
                const w = c.make(f);
                const res = imprintDevelopedCircle(w.mesh, w.host, w.center, c.r * f.k);
                const s = render(w.mesh);
                if (c.solid) expect(openDirected(s.gl.triVerts)).toBe(0);
                else expect(openOffOutline(s, w)).toBe(0);
                const host = w.mesh.faces.get(w.host.id)!;
                const wall = trianglesOf(s, host);
                const disc = trianglesOf(s, res.disc);
                expect(maxSag(w, host, wall)).toBeLessThan(budget(w));
                expect(maxSag(w, host, disc)).toBeLessThan(budget(w));
                const uvs = geodesicCircleUVAt(res.trim as GeodesicCircleTrim, host, RAIL_ACCESS,
                    Array.from({ length: 256 }, (_, i) => i / 256));
                const exact = enclosedArea(host, w.center, uvs);
                // The disc is cut on the wall's cells, within the wall's
                // own render deviation δ: it encloses up to ~(4/3)·δ/r less.
                const rimDeficit = (4 / 3) * deviationOfSurface(host) / (c.r * f.k);
                expect(Math.abs(area(disc) / exact - 1)).toBeLessThan(1.1 * rimDeficit + 5e-4);
                // The hole is exactly the disc: wall + disc = the plain wall.
                expect(Math.abs((area(wall) + area(disc)) / plainArea - 1)).toBeLessThan(RENDER_DEVIATION_REL / 2);
                // And both agree with the faces' own (analytic) areas.
                expect(Math.abs(area(disc) / computeFaceSurfaceArea(w.mesh, res.disc) - 1)).toBeLessThan(1.1 * rimDeficit + 5e-4);
            }, 120_000);
        }
    }
});
