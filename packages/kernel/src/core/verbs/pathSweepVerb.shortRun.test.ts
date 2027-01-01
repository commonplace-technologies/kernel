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

/** The profile (a circle radius 0.5 or a square side 1, in z = 0 about the origin) and the path as wires, in frame `f`. */
function doc(f: Frame, kind: Kind, path: readonly Vector3[]): { ctx: MeshHostContext; mesh: HalfEdgeMesh; profileId: string; pathIds: string[] } {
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
    return { ctx, mesh, profileId, pathIds };
}

/**
 * Whether local `q` is in the solid the profile passes through along each
 * run of `path` (square to it, the square's sides along x and y at the
 * start, turned by the least turn at each corner), each corner filled out
 * to its miter: each run's prism, beyond its square end only as far as
 * the miter there, before its square start only from the miter there.
 */
function inSwept(kind: Kind, path: readonly Vector3[], q: Vector3): boolean {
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
async function sweepsRight(f: Frame, kind: Kind, path: readonly Vector3[], volume: number): Promise<void> {
    const { ctx, mesh, profileId, pathIds } = doc(f, kind, path);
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
    const lo = path.reduce((a, p) => a.min(p), path[0].clone()).subScalar(0.8);
    const span = path.reduce((a, p) => a.max(p), path[0].clone()).addScalar(0.8).sub(lo);
    let misses = 0;
    const N = 400;
    for (let i = 0; i < N; i++) {
        const q = new Vector3(lo.x + span.x * rnd(), lo.y + span.y * rnd(), lo.z + span.z * rnd());
        if (inSwept(kind, path, q) !== inMesh(mesh, q.clone().applyMatrix4(f.m))) misses++;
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
});
