/**
 * Kernel issue 262: a sweep past an arc turn tighter than its profile is
 * built as overlapping closed shells (`SweepTightTurn.ts`), which the verb
 * unites into one solid before it commits (`uniteMadeShells.ts`). Before,
 * the shells were committed as they were, each valid, and the volume
 * summed them: 39.872 for the case below, the overlap counted twice.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Matrix4, Vector3 } from '../math/linear';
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

/**
 * Issue 262's sweep, in frame `f`: a circle of radius `r` normal to +z at
 * the origin, along a line up 2, a quarter arc of radius 1 about
 * (1, 0, 2), and a line along +x for 2.
 */
function doc(f: Frame, r: number): { ctx: MeshHostContext; mesh: HalfEdgeMesh; profileId: string; pathIds: string[] } {
    const ctx = meshVerbContext(new HalfEdgeMesh());
    const mesh = activeMesh(ctx);
    const o = P(f, 0, 0, 0);
    const dir = (x: number, y: number, z: number) => P(f, x, y, z).sub(o).normalize();
    const v0 = mesh.addVertex(P(f, 0, 0, 0));
    const v1 = mesh.addVertex(P(f, 0, 0, 2));
    const v2 = mesh.addVertex(P(f, 1, 0, 3));
    const v3 = mesh.addVertex(P(f, 3, 0, 3));
    const ids: string[] = [mesh.makeFaceEdge(v0, v1, true).id];
    ids.push(mesh.makeArcEdge(v1, v2, {
        type: 'arc', center: P(f, 1, 0, 2), normal: dir(0, 1, 0), radius: f.s,
        startAngle: 0, sweepAngle: Math.PI / 2, refAxis: dir(-1, 0, 0),
    }, true).id);
    ids.push(mesh.makeFaceEdge(v2, v3, true).id);
    const profileId = mesh.makeCircleEdge(P(f, 0, 0, 0), r * f.s, dir(0, 0, 1)).face.id;
    return { ctx, mesh, profileId, pathIds: ids };
}

/** Whether local `q` lies in the profile (radius `r`) at a station of the path, stations `h` apart. */
function inSwept(r: number, q: Vector3, h: number): boolean {
    const inDisc = (p: Vector3) => Math.abs(p.z) <= h && Math.hypot(p.x, p.y) <= r;
    // Up the first line.
    for (let z = 0; z <= 2; z += h) if (inDisc(q.clone().sub(new Vector3(0, 0, z)))) return true;
    // Round the arc: the profile turned by t about the axis through (1, 0, 2) along +y.
    const c = new Vector3(1, 0, 2);
    const n = Math.ceil((Math.PI / 2) * (1 + r) / h);
    for (let k = 0; k <= n; k++) {
        const m = new Matrix4().makeTranslation(c.x, c.y, c.z)
            .multiply(new Matrix4().makeRotationAxis(new Vector3(0, 1, 0), (Math.PI / 2) * (k / n)))
            .multiply(new Matrix4().makeTranslation(-c.x, -c.y, -c.z));
        if (inDisc(q.clone().applyMatrix4(m.invert()).sub(new Vector3(0, 0, 2)))) return true;
    }
    // Along the last line: the profile faces +x there.
    for (let x = 1; x <= 3; x += h) {
        const p = q.clone().sub(new Vector3(x, 0, 3));
        if (Math.abs(p.x) <= h && Math.hypot(p.y, p.z) <= r) return true;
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

/** The mesh's saved form, numbers to 9 places: an arc's axis read back from a save differs in its last bits. */
const roundedJSON = (m: HalfEdgeMesh) => JSON.stringify(m.toJSON(), (_k, v: unknown) => (typeof v === 'number' ? Number(v.toFixed(9)) : v));

describe.each(FRAMES)('a sweep past an arc tighter than its profile (issue 262) — $name', (f: Frame) => {
    it('commits one closed solid, the union of the pieces, holding what the profile sweeps; one undo step', async () => {
        const { ctx, mesh, profileId, pathIds } = doc(f, 1.5);
        const before = roundedJSON(mesh);
        const r = await pathSweep(ctx, pathSweepParams.parse({ profileFaceId: profileId, pathEdgeIds: pathIds }));
        expect(r.ok).toBe(true);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(findSolidShells(mesh).solids.length).toBe(1);
        // The four pieces summed came to 39.872 (local units); the union is less.
        const volume = computeSignedVolume(mesh) / f.s ** 3;
        expect(volume).toBeLessThan(39.5);
        expect(volume).toBeGreaterThan(38.5);

        // Points through the box round it read inside exactly when the
        // profile passes through them (stations 0.02 apart).
        let seed = 11;
        const rnd = () => {
            seed = (seed + 0x6d2b79f5) | 0;
            let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
            t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
            return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
        let misses = 0;
        const N = 400;
        for (let i = 0; i < N; i++) {
            const q = new Vector3(-2 + 5.5 * rnd(), -2 + 4 * rnd(), -0.5 + 5.5 * rnd());
            if (inSwept(1.5, q, 0.02) !== inMesh(mesh, q.clone().applyMatrix4(f.m))) misses++;
        }
        expect(misses).toBeLessThanOrEqual(N * 0.01);

        ctx.commandManager.undo();
        expect(roundedJSON(mesh)).toBe(before);
    });

    it('leaves a sweep whose turns are wider than the profile as it was: one shell, the volume of the theorem of Pappus', async () => {
        const { ctx, mesh, profileId, pathIds } = doc(f, 0.5);
        const r = await pathSweep(ctx, pathSweepParams.parse({ profileFaceId: profileId, pathEdgeIds: pathIds }));
        expect(r.ok).toBe(true);
        expect(findSolidShells(mesh).solids.length).toBe(1);
        expect(computeSignedVolume(mesh) / f.s ** 3).toBeCloseTo(Math.PI * 0.25 * (4 + Math.PI / 2), 6);
    });
});
