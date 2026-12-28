// A whole solid turned from a Bézier or an ellipse takes a wall, and moves
// in place, as the full turn of its profile's fitted parallel
// (`RevolvedProfileCurve`); past the distance where the parallel folds it
// is refused, naming that distance.
import { describe, it, expect, beforeAll } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { validateMesh, computeSignedVolume, computeEulerPoincareCounts } from './MeshValidator';
import { revolveOpenProfile } from './Revolve';
import { exactRevolutionWalls, revolveStations } from './RevolveExact';
import { splitProfileSegments, type ProfileCurve } from './RevolvePatch';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { loadHostPatchImpl } from './HostPatchCore';
import { normalizeShellOrientation } from '../commands/ShellOrientationNormalizer';
import { loadRailSweep } from '../scene/railSweepLoader';
import { loadKernel } from '../kernelLoad';
import { meshVerbContext } from '../commands/MeshHistory';
import { activeMesh } from '../verbs/VerbCore';
import { offsetParams, offsetVerb } from '../verbs/offsetVerb';

beforeAll(async () => {
    await loadDevelopedArcEvaluator();
    await loadHostPatchImpl();
    await loadRailSweep();
    await loadKernel();
}, 60_000);

const V = (r: number, z: number) => new Vector3(r, 0, z);

/** An open profile in the xz-plane turned once about z, as the Revolve tool does it. */
function revolve(points: Vector3[], curves: (ProfileCurve | null)[]): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    const axis = { origin: new Vector3(), direction: new Vector3(0, 0, 1) };
    const sp = splitProfileSegments(points, curves, false, Math.PI / 2);
    const verts = sp.points.map((p) => mesh.addVertex(p.clone()));
    const stations = revolveStations(2 * Math.PI);
    const { sideFaces } = revolveOpenProfile(mesh, verts, axis, stations, 2 * Math.PI);
    exactRevolutionWalls(mesh, sideFaces, axis, (2 * Math.PI) / stations, sp.curves.map((curve, k) => ({ a: sp.points[k], b: sp.points[k + 1], curve })));
    normalizeShellOrientation(mesh);
    return mesh;
}

type Fn = { at: (t: number) => [number, number]; d1: (t: number) => [number, number] };
const VASE_CONTROLS: [number, number][] = [[1, 0], [2, 0.5], [0.2, 1.4], [0.8, 2]];
const vaseFn: Fn = {
    at: (t) => { const m = 1 - t, c = VASE_CONTROLS, b = [m * m * m, 3 * m * m * t, 3 * m * t * t, t * t * t]; return [0, 1].map((i) => b.reduce((s, w, k) => s + w * c[k][i], 0)) as [number, number]; },
    d1: (t) => { const m = 1 - t, c = VASE_CONTROLS, b = [-3 * m * m, 3 * m * m - 6 * m * t, 6 * m * t - 3 * t * t, 3 * t * t]; return [0, 1].map((i) => b.reduce((s, w, k) => s + w * c[k][i], 0)) as [number, number]; },
};
/** An ellipse arc in `(r, z)`: center, semi-axes along r and z, angles. */
const ellipseFn = (c: [number, number], a: number, b: number, t0: number, t1: number): Fn => ({
    at: (t) => { const th = t0 + (t1 - t0) * t; return [c[0] + a * Math.cos(th), c[1] + b * Math.sin(th)]; },
    d1: (t) => { const th = t0 + (t1 - t0) * t, w = t1 - t0; return [-a * w * Math.sin(th), b * w * Math.cos(th)]; },
});

/**
 * The true parallel of `fn` at `d` (outward: to the right of its run, away
 * from the solid), run on straight past its ends along its end tangents.
 */
function parallel(fn: Fn, d: number): (t: number) => [number, number] {
    const exact = (t: number): [number, number] => {
        const [r, z] = fn.at(t);
        const [dr, dz] = fn.d1(t);
        const l = Math.hypot(dr, dz);
        return [r + (d * dz) / l, z - (d * dr) / l];
    };
    const h = 1e-6;
    const tangent = (t: number) => { const p = exact(t + h), q = exact(t - h); return [(p[0] - q[0]) / (2 * h), (p[1] - q[1]) / (2 * h)]; };
    const [v0, v1] = [tangent(0), tangent(1)];
    return (t) => {
        if (t < 0) { const p = exact(0); return [p[0] + v0[0] * t, p[1] + v0[1] * t]; }
        if (t > 1) { const p = exact(1); return [p[0] + v1[0] * (t - 1), p[1] + v1[1] * (t - 1)]; }
        return exact(t);
    };
}

/** The `t` in `[lo, hi]` at which `f` changes sign, by bisection. */
function root(f: (t: number) => number, lo: number, hi: number): number {
    let a = lo, b = hi;
    const fa = f(a) > 0;
    for (let i = 0; i < 200; i++) { const m = 0.5 * (a + b); if ((f(m) > 0) === fa) a = m; else b = m; }
    return 0.5 * (a + b);
}

/**
 * The volume a profile from the axis back to the axis turns out, by
 * Pappus's centroid theorem written as `π ∮ r² dz`, the curve sampled
 * finely (the composite trapezoid rule on each straight run is exact; on a
 * curve, 200,000 steps are good to ~1e-9 here).
 */
function turnedVolume(path: (t: number) => [number, number], t0: number, t1: number, ends: [number, number][]): number {
    const pts: [number, number][] = [ends[0]];
    const n = 200_000;
    for (let i = 0; i <= n; i++) pts.push(path(t0 + ((t1 - t0) * i) / n));
    pts.push(ends[1]);
    let v = 0;
    for (let i = 0; i + 1 < pts.length; i++) {
        const [r0, z0] = pts[i], [r1, z1] = pts[i + 1];
        v += ((r0 * r0 + r0 * r1 + r1 * r1) * (z1 - z0)) / 3;
    }
    return Math.abs(Math.PI * v);
}

/** The vase (flat bottom at z = 0, flat top at z = 2) grown by `d`, its corners where the parallel meets the moved flats. */
function vaseVolume(d: number): number {
    const p = parallel(vaseFn, d);
    const t0 = root((t) => p(t)[1] + d, -1, 0.5);
    const t1 = root((t) => p(t)[1] - (2 + d), 0.5, 3);
    return turnedVolume(p, t0, t1, [[0, -d], [0, 2 + d]]);
}
/** The tank (a cylinder of radius 1 from z = 0 to 2, under a 2:1 elliptical head) grown by `d`. */
function tankVolume(d: number): number {
    const head = parallel(ellipseFn([0, 2], 1, 0.5, 0, Math.PI / 2), d);
    const cylinder = Math.PI * (1 + d) ** 2 * (2 + d); // from z = −d to 2, radius 1 + d
    return cylinder + turnedVolume(head, 0, 1, [[1 + d, 2], [0, 2]]);
}
/** The egg (half axes 1 across, 1.5 along the axis) grown by `d`. */
function eggVolume(d: number): number {
    return turnedVolume(parallel(ellipseFn([0, 0], 1, 1.5, -Math.PI / 2, Math.PI / 2), d), 0, 1, [[0, -1.5 - d], [0, 1.5 + d]]);
}

const parts = {
    vase: {
        mesh: () => revolve([V(0, 0), V(1, 0), V(0.8, 2), V(0, 2)], [null, { type: 'bezier-cubic', controls: VASE_CONTROLS.map(([r, z]) => V(r, z)) as [Vector3, Vector3, Vector3, Vector3] }, null]),
        volume: vaseVolume,
    },
    tank: {
        mesh: () => revolve([V(0, 0), V(1, 0), V(1, 2), V(0, 2.5)], [null, null, { type: 'ellipse', center: V(0, 2), axisU: V(1, 0), axisV: V(0, 0.5), startAngle: 0, sweepAngle: Math.PI / 2 }]),
        volume: tankVolume,
    },
    egg: {
        mesh: () => revolve([V(0, 1.5), V(1, 0), V(0, -1.5)], [
            { type: 'ellipse', center: V(0, 0), axisU: V(1, 0), axisV: V(0, 1.5), startAngle: Math.PI / 2, sweepAngle: -Math.PI / 2 },
            { type: 'ellipse', center: V(0, 0), axisU: V(1, 0), axisV: V(0, 1.5), startAngle: 0, sweepAngle: -Math.PI / 2 },
        ]),
        volume: eggVolume,
    },
};

async function offsetAll(mesh: HalfEdgeMesh, mode: 'wall' | 'move', distance: number) {
    const ctx = meshVerbContext(new HalfEdgeMesh());
    activeMesh(ctx).fromJSON(mesh.toJSON());
    const r = await offsetVerb(ctx, offsetParams.parse({ mode, faceIds: [...activeMesh(ctx).faces.keys()], distance }));
    return { r, after: activeMesh(ctx) };
}

describe('a solid turned from a Bézier or an ellipse offsets as its fitted copy', () => {
    it.each([
        ['vase', 0.1], ['vase', -0.1], ['vase', 0.3], ['vase', -0.3],
        ['tank', 0.1], ['tank', -0.1], ['tank', 0.8],
        ['egg', 0.1], ['egg', -0.1], ['egg', -0.6],
    ] as const)('the %s moves in place by %f to the volume of its true parallel', async (name, d) => {
        const { r, after } = await offsetAll(parts[name].mesh(), 'move', d);
        expect(r.ok, JSON.stringify(r.error)).toBe(true);
        expect(validateMesh(after, '+1', { expectClosed: true })).toEqual([]);
        expect(computeEulerPoincareCounts(after).C).toBe(1);
        // The fit holds the parallel to a millionth of the part's size; the volume follows.
        expect(computeSignedVolume(after)).toBeCloseTo(parts[name].volume(d), 4);
    }, 120_000);

    it.each([['vase', 0.1], ['vase', -0.1], ['tank', -0.1], ['egg', 0.1], ['egg', -0.1]] as const)('the %s takes a wall of %f', async (name, d) => {
        const { r, after } = await offsetAll(parts[name].mesh(), 'wall', d);
        expect(r.ok, JSON.stringify(r.error)).toBe(true);
        expect(validateMesh(after, '+1', { expectClosed: true })).toEqual([]);
        expect(computeEulerPoincareCounts(after).C).toBe(2);
        expect(computeSignedVolume(after)).toBeCloseTo(Math.abs(parts[name].volume(d) - parts[name].volume(0)), 4);
    }, 120_000);

    // A part of a turn: the full turn's fitted copy cut by its end caps'
    // planes moved by the distance (`RevolvedHollow.cutToEnds`). The vase
    // turned 180° and moved in by 0.1 is the shrunk vase's slice beyond
    // y = 0.1: by an independent integration over z of the circle segment
    // beyond that line, 2.0721432.
    it('a vase turned half way moves in place and takes a wall', async () => {
        const half = (): HalfEdgeMesh => {
            const mesh = new HalfEdgeMesh();
            const axis = { origin: new Vector3(), direction: new Vector3(0, 0, 1) };
            const sp = splitProfileSegments([V(0, 0), V(1, 0), V(0.8, 2), V(0, 2)], [null, { type: 'bezier-cubic', controls: VASE_CONTROLS.map(([r, z]) => V(r, z)) as [Vector3, Vector3, Vector3, Vector3] }, null], false, Math.PI / 2);
            const verts = sp.points.map((p) => mesh.addVertex(p.clone()));
            const stations = revolveStations(Math.PI);
            const { sideFaces } = revolveOpenProfile(mesh, verts, axis, stations, Math.PI);
            exactRevolutionWalls(mesh, sideFaces, axis, Math.PI / stations, sp.curves.map((curve, k) => ({ a: sp.points[k], b: sp.points[k + 1], curve })));
            normalizeShellOrientation(mesh);
            return mesh;
        };
        const v0 = computeSignedVolume(half());
        expect(v0).toBeCloseTo(parts.vase.volume(0) / 2, 9);
        const moved = await offsetAll(half(), 'move', -0.1);
        expect(moved.r.ok, JSON.stringify(moved.r.error)).toBe(true);
        expect(validateMesh(moved.after, '+1', { expectClosed: true })).toEqual([]);
        expect(computeSignedVolume(moved.after)).toBeCloseTo(2.0721432, 4);
        const wall = await offsetAll(half(), 'wall', -0.1);
        expect(wall.r.ok, JSON.stringify(wall.r.error)).toBe(true);
        expect(validateMesh(wall.after, '+1', { expectClosed: true })).toEqual([]);
        expect(computeSignedVolume(wall.after)).toBeCloseTo(v0 - 2.0721432, 4);
    }, 120_000);

    // The parallel folds where the distance reaches the curve's radius of
    // curvature on that side: the egg's tips (a²/b = 2/3), the head where it
    // meets the cylinder (b²/a = 1/4), the vase's belly going in and its
    // neck going out (the Bézier's tightest turns, by sampling).
    it.each([
        ['egg', 'wall', -1, 2 / 3], ['egg', 'move', -1, 2 / 3],
        ['tank', 'wall', -1, 0.25], ['tank', 'move', -1, 0.25],
        ['vase', 'wall', -1, NaN], ['vase', 'move', 1, NaN],
    ] as const)('the %s refuses a %s past the fold (%i side), naming it', async (name, mode, sign, limit) => {
        let expected = limit;
        if (Number.isNaN(expected)) {
            // The tightest radius on that side: 1 / max(±curvature).
            let k = 0;
            for (let i = 0; i <= 100_000; i++) {
                const t = i / 100_000;
                const [dr, dz] = vaseFn.d1(t);
                const h = 1e-6;
                const [er, ez] = vaseFn.d1(t + h), [fr, fz] = vaseFn.d1(t - h);
                const [ddr, ddz] = [(er - fr) / (2 * h), (ez - fz) / (2 * h)];
                // Curvature toward the outward side (the right of the run) is concave there.
                k = Math.max(k, (-sign * (dr * ddz - dz * ddr)) / Math.hypot(dr, dz) ** 3);
            }
            expected = 1 / k;
        }
        const mesh = parts[name].mesh();
        const before = JSON.stringify(mesh.toJSON());
        const { r } = await offsetAll(mesh, mode, sign * (expected + 0.05));
        expect(r.ok).toBe(false);
        const said = Number(/under ([0-9.]+)/.exec(r.error?.message ?? '')?.[1]);
        expect(said).toBeCloseTo(expected, 3);
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
        // Just short of it, it builds.
        expect((await offsetAll(mesh, mode, sign * (expected - 0.02))).r.ok).toBe(true);
    }, 120_000);
});
