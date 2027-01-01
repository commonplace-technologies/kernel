/**
 * Hidden-line removal on the grid kinds: a Bézier patch
 * occludes on its true surface, and its silhouette is traced on
 * `N · n = 0` point by point; a tangent-developable's silhouettes are
 * its rulings, emitted exact.
 */
import { describe, expect, it } from 'vitest';
import { Matrix4, Vector3 } from '../../math/linear';

import { HalfEdgeMesh } from '../../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../../half-edge/CuboidBuilder';
import { makeRationalBezierBicubicPatchFace, makeTangentDevelopableFace } from '../../half-edge/CurvedSurfaceBuilders';
import type { BezierCurve } from '../../half-edge/EdgeCurve';
import { projectionPlaneFrame, type ProjectionPlaneFrame } from './ProjectionPlaneFrame';
import { projectMeshesToPlane, type ProjectableMeshItem, type ProjectedEntity } from './ProjectedEntities';
import type { CutConvention } from './CutConventions';
import { buildVisibilityTester } from './HiddenLine';

const SOUTH: ProjectionPlaneFrame = projectionPlaneFrame({ position: [0, -20, 0], lookAt: [0, -10, 0], up: [0, 0, 1] });
const HALFSPACE: CutConvention = { kind: 'halfspace' };
const item = (mesh: HalfEdgeMesh): ProjectableMeshItem => ({ mesh, worldMatrix: new Matrix4() });

/** Bernstein cubic basis and its derivative. */
const B = (t: number) => [(1 - t) ** 3, 3 * t * (1 - t) ** 2, 3 * t * t * (1 - t), t ** 3];
const dB = (t: number) => [-3 * (1 - t) ** 2, 3 * (1 - t) ** 2 - 6 * t * (1 - t), 6 * t * (1 - t) - 3 * t * t, 3 * t * t];

/** Dome heights h_ij: zero on the border, raised inside, lopsided in v. */
const H = [
    [0, 0, 0, 0],
    [0, 1.5, 2.0, 0],
    [0, 1.2, 1.8, 0],
    [0, 0, 0, 0],
];
/** The dome is the graph z = f(x, y) over [0, 3]², x = 3u, y = 3v. */
const f = (u: number, v: number) => {
    const bu = B(u), bv = B(v);
    let z = 0;
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) z += bu[i] * bv[j] * H[i][j];
    return z;
};
const fu = (u: number, v: number) => {
    const bu = dB(u), bv = B(v);
    let z = 0;
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) z += bu[i] * bv[j] * H[i][j];
    return z;
};
const fv = (u: number, v: number) => {
    const bu = B(u), bv = dB(v);
    let z = 0;
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) z += bu[i] * bv[j] * H[i][j];
    return z;
};

function dome(): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    const controls: Vector3[] = [];
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) controls.push(new Vector3(i, j, H[i][j]));
    expect(makeRationalBezierBicubicPatchFace(mesh, controls, new Array(16).fill(1))).not.toBeNull();
    return mesh;
}

function project(items: ProjectableMeshItem[], frame = SOUTH): ProjectedEntity[] {
    return projectMeshesToPlane(items, frame, HALFSPACE, buildVisibilityTester(items, frame, HALFSPACE, [], []));
}

/** Golden-section maximum of a unimodal function on [a, b]. */
function maximize(g: (t: number) => number, a: number, b: number): number {
    const r = (Math.sqrt(5) - 1) / 2;
    let x1 = b - r * (b - a), x2 = a + r * (b - a);
    let f1 = g(x1), f2 = g(x2);
    for (let k = 0; k < 200 && b - a > 1e-15; k++) {
        if (f1 < f2) { a = x1; x1 = x2; f1 = f2; x2 = a + r * (b - a); f2 = g(x2); }
        else { b = x2; x2 = x1; f2 = f1; x1 = b - r * (b - a); f1 = g(x1); }
    }
    return g((a + b) / 2);
}

describe('hidden-line removal — grid kinds', () => {
    it('a Bézier dome hides a line behind it exactly where its true profile rises above it', () => {
        const zc = 0.6;
        const back = new HalfEdgeMesh();
        addCuboidShell(back, { min: new Vector3(-1, 5, zc), max: new Vector3(4, 6, zc + 3) });
        const es = project([item(dome()), item(back)]);
        const hidden = es.filter((e) => e.kind === 'edge' && e.cutClass === 'occluded'
            && e.points.every((p) => Math.abs(p.y - zc) < 1e-9));
        // The box's front and back bottom edges both project to v = zc.
        expect(hidden.length).toBe(2);
        // Independently: seen from the south the dome covers (x, zc) iff
        // max over y of f exceeds zc. Bisect x for the profile's crossing.
        const profile = (x: number) => maximize((v) => f(x / 3, v), 0, 1);
        const crossing = (lo: number, hi: number) => {
            const up = profile(hi) > zc;
            for (let k = 0; k < 80; k++) {
                const m = (lo + hi) / 2;
                if ((profile(m) > zc) === up) hi = m; else lo = m;
            }
            return (lo + hi) / 2;
        };
        const left = crossing(0, 1.5);
        const right = crossing(3, 1.5);
        for (const e of hidden) {
            const xs = e.points.map((p) => p.x);
            expect(Math.abs(Math.min(...xs) - left)).toBeLessThan(1e-7);
            expect(Math.abs(Math.max(...xs) - right)).toBeLessThan(1e-7);
        }
    });

    it('the dome\'s silhouette: every traced point is on the surface and on N · n = 0', () => {
        // An oblique view so the contour is off the parameter grid lines.
        const alpha = Math.atan(0.3);
        const d = new Vector3(0, Math.cos(alpha), Math.sin(alpha)); // toward the model
        const eye = new Vector3(1.5, 1.5, 1).addScaledVector(d, -30);
        const frame = projectionPlaneFrame({ position: eye.toArray() as [number, number, number], lookAt: [1.5, 1.5, 1], up: [0, 0, 1] });
        const items = [item(dome())];
        const sil = buildVisibilityTester(items, frame, HALFSPACE, [], []).silhouettes(items[0]);
        expect(sil.length).toBeGreaterThan(0);
        let count = 0;
        for (const s of sil) {
            expect(s.exact).toBe(false);
            for (const p of s.points) {
                const u = p.x / 3, v = p.y / 3;
                expect(Math.abs(p.z - f(u, v))).toBeLessThan(1e-12);
                // N ∝ (−f_x, −f_y, 1) with f_x = f_u / 3, f_y = f_v / 3.
                const N = new Vector3(-fu(u, v) / 3, -fv(u, v) / 3, 1);
                expect(Math.abs(N.dot(d)) / N.length()).toBeLessThan(1e-8);
                count++;
            }
        }
        expect(count).toBeGreaterThan(20);
    });

    it('a tangent-developable\'s silhouettes are its rulings, emitted exact', () => {
        const mesh = new HalfEdgeMesh();
        const directrix: BezierCurve = {
            type: 'bezier-cubic',
            controls: [new Vector3(0, 0, 0), new Vector3(3, 0, 0), new Vector3(3, 3, 0), new Vector3(3, 3, 3)],
        };
        expect(makeTangentDevelopableFace(mesh, directrix, [0.3, 1])).not.toBeNull();
        const c = (t: number) => {
            const b = B(t);
            return directrix.controls.reduce((acc, P, i) => acc.addScaledVector(P, b[i]), new Vector3());
        };
        const dc = (t: number) => {
            const b = dB(t);
            return directrix.controls.reduce((acc, P, i) => acc.addScaledVector(P, b[i]), new Vector3());
        };
        const ddc = (t: number) => {
            // c'' of a cubic Bézier: 6[(1−t)(P2 − 2P1 + P0) + t(P3 − 2P2 + P1)].
            const [P0, P1, P2, P3] = directrix.controls;
            const a0 = P2.clone().sub(P1.clone().multiplyScalar(2)).add(P0);
            const a1 = P3.clone().sub(P2.clone().multiplyScalar(2)).add(P1);
            return a0.multiplyScalar(6 * (1 - t)).addScaledVector(a1, 6 * t);
        };
        // The normal along the ruling at t is ∝ c'' × c'. Look along a
        // direction perpendicular to it at t = 0.43 (off the grid lines),
        // so N · n changes sign there: a silhouette ruling.
        const t0 = 0.43;
        const binormal = ddc(t0).cross(dc(t0));
        const view = binormal.clone().cross(dc(t0)).normalize().add(dc(t0).normalize().multiplyScalar(0.3)).normalize();
        const center = c(t0);
        const eye = center.clone().addScaledVector(view, -30);
        const frame = projectionPlaneFrame({ position: eye.toArray() as [number, number, number], lookAt: center.toArray() as [number, number, number], up: [0, 0, 1] });
        const items = [item(mesh)];
        const sil = buildVisibilityTester(items, frame, HALFSPACE, [], []).silhouettes(items[0]);
        expect(sil.length).toBeGreaterThan(0);
        for (const s of sil) {
            expect(s.exact).toBe(true);
            expect(s.points).toHaveLength(2);
            const [a, b] = s.points;
            // Both ends lie on one ruling c(t) + s·c'(t): find t by the
            // distance of both ends to the ruling's line.
            const off = (t: number) => {
                const base = c(t), dir = dc(t).normalize();
                const da = a.clone().sub(base), db = b.clone().sub(base);
                return da.sub(dir.clone().multiplyScalar(da.dot(dir))).length()
                    + db.sub(dir.clone().multiplyScalar(db.dot(dir))).length();
            };
            let best = 0, bestOff = Infinity;
            for (let i = 0; i <= 2000; i++) { const o = off(i / 2000); if (o < bestOff) { bestOff = o; best = i / 2000; } }
            // The least summed distance of the ends from one ruling: zero when
            // both lie on it.
            const gap = -maximize((x) => -off(x), Math.max(0, best - 1e-3), Math.min(1, best + 1e-3));
            expect(gap).toBeLessThan(1e-8);
        }
    });
});
