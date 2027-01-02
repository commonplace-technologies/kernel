/**
 * A sweep along lines whose run is shorter than the profile reaches round
 * the corner beside it (#1766). The miter there stands behind the run's
 * start for part of the profile, so the mitered walls turned round and ran
 * back through the solid, and the result still passed the checks: along
 * (0, 0, 0), (0, 0, 0.5), (2, 0, −0.5) a square side 1 came out at volume
 * 1.494 and a circle radius 0.5 at 2.149. It is built in pieces now
 * (`SweepShortRuns.ts`): each run's prism, and each corner's miter outside
 * them, united exactly.
 *
 * The reference is the solid the profile passes through along each run,
 * each corner filled out to its miter, tested point by point
 * ({@link inSwept}); sampled at 150 to 400 million points its volume is
 * 2.1919 ± 0.0004 for the circle and 2.8315 ± 0.0005 for the square, and
 * 2.9266 ± 0.0010 for the circle along the fuzz path of
 * `Sweep.pinchedMiter.test.ts` (it came out at πr²L = 2.8126 before).
 *
 * The issue's path ended by an arc (#1780) folded the same way: the arc is
 * swept as a piece of its own, the profile revolved about its axis, and
 * adds its area times its length (Pappus's centroid theorem) to the runs.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Quaternion, Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { meshVerbContext, type MeshHostContext } from '../commands/MeshHistory';
import { _resetMeshPostconditionGate, setMeshPostconditionGate, setMeshPostconditionRefusalHandler } from '../commands/MeshPostconditionGate';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { findSolidShells } from '../half-edge/DisjointShells';
import { faceFillTriangles } from '../half-edge/FaceFillTriangles';
import { FRAMES, P, type Frame } from '../half-edge/PlaneResolve.testutil';
import { arcFromThreePoints } from '../math/ArcMath';
import { pathSweep, pathSweepParams } from './pathSweepVerb';
import { activeMesh } from './VerbCore';

vi.setConfig({ testTimeout: 120_000 });

beforeEach(() => {
    setMeshPostconditionGate(true);
    setMeshPostconditionRefusalHandler(() => {});
});
afterEach(() => { _resetMeshPostconditionGate(); });

type Kind = 'circle' | 'square';
/** The issue's path: a first run of 0.5, then a 116.6° turn. */
const PATH = [new Vector3(0, 0, 0), new Vector3(0, 0, 0.5), new Vector3(2, 0, -0.5)];
/** A fuzz run's path (`Sweep.pinchedMiter.test.ts`): 0.5 along −x, a 132° turn back, then a second corner. */
const PINCHED = [new Vector3(0, 0, 1), new Vector3(-0.5, 0, 1), new Vector3(0.5, -0.5, 2), new Vector3(0.5, -2, 1.5)];

/** The issue's path run on past its end, then bent 0.026° aside: a corner the tangent test alone let go (#1791). */
const BENT = [...PATH, new Vector3(4, 0, -1.5), new Vector3(8, 0.002, -3.5)];

/** An arc of radius 2 turning 60° on from the issue's path, tangent to its last run, in y = 0. */
interface Arc { center: Vector3; radius: number; turn: number; out: Vector3; along: Vector3; axis: Vector3 }
const ARC: Arc = (() => {
    const along = new Vector3(2, 0, -1).normalize();
    const out = new Vector3(-1, 0, -2).normalize();
    const radius = 2;
    return { center: PATH[2].clone().addScaledVector(out, -radius), radius, turn: Math.PI / 3, out, along, axis: out.clone().cross(along) };
})();
/** The point of {@link ARC} turned `a` from its start. */
const onArc = (a: number) => ARC.center.clone().addScaledVector(ARC.out, ARC.radius * Math.cos(a)).addScaledVector(ARC.along, ARC.radius * Math.sin(a));

/** The profile (a circle radius 0.5 or a square side 1, in z = 0 about the origin) and the path as wires, in frame `f`. */
function doc(f: Frame, kind: Kind, path: readonly Vector3[], arc?: Arc): { ctx: MeshHostContext; mesh: HalfEdgeMesh; profileId: string; pathIds: string[] } {
    const ctx = meshVerbContext(new HalfEdgeMesh());
    const mesh = activeMesh(ctx);
    const o = P(f, 0, 0, 0);
    let profileId: string;
    if (kind === 'circle') {
        profileId = mesh.makeCircleEdge(o, 0.5 * f.s, P(f, 0, 0, 1).sub(o).normalize()).face.id;
    } else {
        const v = [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]].map(([x, y]) => mesh.addVertex(P(f, x, y, 0)));
        for (let i = 0; i < 3; i++) mesh.makeFaceEdge(v[i], v[i + 1], true);
        profileId = mesh.makeFaceEdge(v[3], v[0]).face!.id;
    }
    const verts = path.map((p) => mesh.addVertex(P(f, p.x, p.y, p.z)));
    const pathIds = verts.slice(1).map((v, i) => mesh.makeFaceEdge(verts[i], v, true).id);
    if (arc) {
        const at = (a: number) => { const p = onArc(a); return P(f, p.x, p.y, p.z); };
        const end = mesh.addVertex(at(arc.turn));
        pathIds.push(mesh.makeArcEdge(verts[verts.length - 1], end, arcFromThreePoints(at(0), at(arc.turn / 2), at(arc.turn)), true).id);
    }
    return { ctx, mesh, profileId, pathIds };
}

/**
 * Whether local `q` is in the solid the profile passes through along each
 * run of `path` (square to it, the square's sides along x and y at the
 * start, turned by the least turn at each corner), each corner filled out
 * to its miter: each run's prism, beyond its square end only as far as
 * the miter there, before its square start only from the miter there.
 */
function inSwept(kind: Kind, path: readonly Vector3[], q: Vector3, arc?: Arc): boolean {
    if (arc) {
        // The profile revolved about the arc's axis; the square's sides stay
        // along the axis and out from it (the path lies in one plane).
        const v = q.clone().sub(arc.center);
        const h = v.dot(arc.axis);
        const x = v.dot(arc.out), y = v.dot(arc.along);
        const a = Math.atan2(y, x), rho = Math.hypot(x, y) - arc.radius;
        const inProfile = kind === 'circle' ? rho * rho + h * h <= 0.25 : Math.abs(rho) <= 0.5 && Math.abs(h) <= 0.5;
        if (a >= 0 && a <= arc.turn && inProfile) return true;
    }
    const t = path.slice(1).map((p, k) => p.clone().sub(path[k]).normalize());
    let side = new Vector3(1, 0, 0);
    for (let k = 0; k < t.length; k++) {
        if (k > 0) side = side.clone().applyQuaternion(new Quaternion().setFromUnitVectors(t[k - 1], t[k]));
        const d = q.clone().sub(path[k]);
        const r = d.clone().addScaledVector(t[k], -d.dot(t[k]));
        const inProfile = kind === 'circle'
            ? r.length() <= 0.5
            : Math.abs(r.dot(side)) <= 0.5 && Math.abs(r.dot(t[k].clone().cross(side))) <= 0.5;
        if (!inProfile) continue;
        const start = q.clone().sub(path[k]);
        const end = q.clone().sub(path[k + 1]);
        const fromStart = start.dot(t[k]) >= 0 || (k > 0 && start.dot(t[k - 1].clone().add(t[k])) >= 0);
        const toEnd = end.dot(t[k]) <= 0 || (k + 1 < t.length && end.dot(t[k].clone().add(t[k + 1])) <= 0);
        if (fromStart && toEnd) return true;
    }
    return false;
}

/** Whether `q` is inside the mesh's closed shells (winding number over their fills). */
function inMesh(mesh: HalfEdgeMesh, q: Vector3): boolean {
    let w = 0;
    for (const face of mesh.faces.values()) {
        const t = faceFillTriangles(mesh, face) ?? [];
        for (let i = 0; i + 8 < t.length; i += 9) {
            const x = new Vector3(t[i], t[i + 1], t[i + 2]).sub(q);
            const y = new Vector3(t[i + 3], t[i + 4], t[i + 5]).sub(q);
            const z = new Vector3(t[i + 6], t[i + 7], t[i + 8]).sub(q);
            const lx = x.length(), ly = y.length(), lz = z.length();
            w += 2 * Math.atan2(x.dot(y.clone().cross(z)), lx * ly * lz + x.dot(y) * lz + y.dot(z) * lx + z.dot(x) * ly);
        }
    }
    return Math.round(w / (4 * Math.PI)) !== 0;
}

/** The sweep committed as one valid solid holding what the profile passes through, undone in one step. */
async function sweepsRight(f: Frame, kind: Kind, path: readonly Vector3[], volume: number, arc?: Arc): Promise<void> {
    const { ctx, mesh, profileId, pathIds } = doc(f, kind, path, arc);
    const before = JSON.stringify(mesh.toJSON());
    const r = await pathSweep(ctx, pathSweepParams.parse({ profileFaceId: profileId, pathEdgeIds: pathIds }));
    expect(r.ok).toBe(true);
    expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
    expect(findSolidShells(mesh).solids.length).toBe(1);
    expect(computeSignedVolume(mesh) / f.s ** 3).toBeCloseTo(volume, 2);

    let seed = 5;
    const rnd = () => {
        seed = (seed + 0x6d2b79f5) | 0;
        let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const through = arc ? [...path, ...[1, 2, 3, 4].map((i) => onArc((arc.turn * i) / 4))] : path;
    const lo = through.reduce((a, p) => a.min(p), through[0].clone()).subScalar(0.8);
    const span = through.reduce((a, p) => a.max(p), through[0].clone()).addScalar(0.8).sub(lo);
    let misses = 0;
    const N = 400;
    for (let i = 0; i < N; i++) {
        const q = new Vector3(lo.x + span.x * rnd(), lo.y + span.y * rnd(), lo.z + span.z * rnd());
        if (inSwept(kind, path, q, arc) !== inMesh(mesh, q.clone().applyMatrix4(f.m))) misses++;
    }
    expect(misses).toBeLessThanOrEqual(N * 0.005);

    ctx.commandManager.undo();
    expect(JSON.stringify(mesh.toJSON())).toBe(before);
}

describe.each(FRAMES)('a circle swept along a run too short to miter — $name', (f: Frame) => {
    it('is one valid solid: each run swept, the corner filled out to its miter', () => sweepsRight(f, 'circle', PATH, 2.192));
});

describe('a sweep along a run too short to miter', () => {
    it('a square: one valid solid, each run swept, the corner filled out to its miter', () => sweepsRight(FRAMES[0], 'square', PATH, 2.8314));
    it('a circle round two corners out of one plane: the same', () => sweepsRight(FRAMES[0], 'circle', PINCHED, 2.926));
    it('a square, run on past a slight bend: the same, the bend mitered', () => sweepsRight(FRAMES[0], 'square', BENT, 2.8314 + 3 * Math.sqrt(5)));
    it('the slight bend loses nothing: a miter keeps area times length, where a square joint left a gap of 5.6e-5', async () => {
        const volumeOf = async (path: readonly Vector3[]) => {
            const { ctx, mesh, profileId, pathIds } = doc(FRAMES[0], 'square', path);
            const r = await pathSweep(ctx, pathSweepParams.parse({ profileFaceId: profileId, pathEdgeIds: pathIds }));
            expect(r.ok).toBe(true);
            return computeSignedVolume(mesh);
        };
        const straight = [...BENT.slice(0, 4), new Vector3(8, 0, -3.5)];
        const added = BENT[4].distanceTo(BENT[3]) - straight[4].distanceTo(straight[3]);
        expect(Math.abs(await volumeOf(BENT) - await volumeOf(straight) - added)).toBeLessThan(1e-6);
    });
    // The runs' 2.8315 and 2.1919, and the arc's area × 2π/3 (#1780).
    it('a square, the path ended by an arc: the same, and the arc swept round its axis', () => sweepsRight(FRAMES[0], 'square', PATH, 4.926, ARC));
    it('a circle, the path ended by an arc: the same', () => sweepsRight(FRAMES[0], 'circle', PATH, 3.837, ARC));
});
