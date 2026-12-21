/**
 * A revolve of one piece of a divided sheet (`RevolveSharedProfile.ts`): a
 * 4 × 2 rectangle divided by lines across it, one piece turned about an
 * axis. The piece is revolved as if it stood alone, and the pieces beside
 * it stay joined to the solid along the edges they shared with it (a new
 * use of the solid's edge). A shared edge on the axis of a full turn
 * sweeps to nothing and the neighbor keeps it open. A piece the axis
 * crosses is revolved in its two halves (`RevolveAcrossAxis.ts`). A piece of a solid's
 * face is still refused.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { meshVerbContext } from '../commands/MeshHistory';
import { _resetMeshPostconditionGate, setMeshPostconditionGate, setMeshPostconditionRefusalHandler } from '../commands/MeshPostconditionGate';
import { validateMesh } from '../half-edge/MeshValidator';
import { computeMassProperties } from '../half-edge/MassProperties';
import { FRAMES, P, type Frame } from '../half-edge/PlaneResolve.testutil';
import { drawPolyline } from './lineVerb';
import { pushFaceVerb } from './offsetVerb';
import { revolveVerb } from './revolveVerb';
import { activeMesh } from './VerbCore';

vi.setConfig({ testTimeout: 120_000 });

beforeEach(() => {
    setMeshPostconditionGate(true);
    setMeshPostconditionRefusalHandler(() => {});
});
afterEach(() => { _resetMeshPostconditionGate(); });

type XYZ = [number, number, number];
const at = (f: Frame, x: number, y: number, z = 0): XYZ => P(f, x, y, z).toArray() as XYZ;

/** The 4 × 2 rectangle on z = 0, divided by lines x = `cuts[i]`; the piece between x = `from` and `to`. */
async function dividedSheet(f: Frame, cuts: number[], from: number, to: number) {
    const ctx = meshVerbContext(new HalfEdgeMesh());
    const mesh = activeMesh(ctx);
    expect((await drawPolyline(ctx, { points: [at(f, 0, 0), at(f, 4, 0), at(f, 4, 2), at(f, 0, 2)], closed: true })).ok).toBe(true);
    for (const x of cuts) expect((await drawPolyline(ctx, { points: [at(f, x, 0), at(f, x, 2)] })).ok).toBe(true);
    const local = (p: { x: number; y: number; z: number }) => P({ ...f, m: f.m.clone().invert() }, p.x, p.y, p.z);
    const piece = [...mesh.faces.values()].find((face) => {
        const xs = mesh.getFaceVertices(face).map((v) => local(v.position).x);
        return Math.min(...xs) > from - 1e-6 && Math.max(...xs) < to + 1e-6;
    })!;
    expect(piece).toBeDefined();
    return { ctx, mesh, piece };
}

/** The edges with more than one use (a stored radial ring), counted once each. */
function edgesWithRings(mesh: HalfEdgeMesh): number {
    const seen = new Set<string>();
    let n = 0;
    for (const h of mesh.halfEdges.values()) {
        if (!h.radialNext || seen.has(h.id)) continue;
        n++;
        // Every use's halves of this edge.
        for (let x: typeof h | null = h.radialNext; x && !seen.has(x.id); x = x.radialNext) { seen.add(x.id); if (x.twin) seen.add(x.twin.id); }
        seen.add(h.id);
        if (h.twin) seen.add(h.twin.id);
    }
    return n;
}

describe.each(FRAMES)('a revolve of one piece of a divided sheet — $name', (f: Frame) => {
    it.each([
        { name: 'the left piece about its own outer edge, a quarter turn', cuts: [2], piece: [0, 2], axis: [0, 0], degrees: 90, volume: 2 * Math.PI, joined: 1 },
        { name: 'the left piece about its own outer edge, a full turn', cuts: [2], piece: [0, 2], axis: [0, 0], degrees: 360, volume: 8 * Math.PI, joined: 1 },
        { name: 'the left piece about the shared edge, a quarter turn', cuts: [2], piece: [0, 2], axis: [2, 2], degrees: 90, volume: 2 * Math.PI, joined: 1 },
        { name: 'the left piece about the shared edge, a full turn', cuts: [2], piece: [0, 2], axis: [2, 2], degrees: 360, volume: 8 * Math.PI, joined: 0 },
        { name: 'the left piece about an axis across it, a quarter turn', cuts: [2], piece: [0, 2], axis: [1, 1], degrees: 90, volume: Math.PI, joined: 1, shells: 2 },
        { name: 'the left piece about an axis across it, a full turn', cuts: [2], piece: [0, 2], axis: [1, 1], degrees: 360, volume: 2 * Math.PI, joined: 1 },
        { name: 'the middle of three pieces, a quarter turn', cuts: [1, 3], piece: [1, 3], axis: [1, 1], degrees: 90, volume: 2 * Math.PI, joined: 2 },
        { name: 'the middle of three pieces, a full turn', cuts: [1, 3], piece: [1, 3], axis: [1, 1], degrees: 360, volume: 8 * Math.PI, joined: 1 },
    ])('$name: built, the neighbors joined along the shared edges, the solid\'s volume', async ({ cuts, piece: [a, b], axis: [x0], degrees, volume, joined, shells }) => {
        const { ctx, mesh, piece } = await dividedSheet(f, cuts, a, b);
        const r = await revolveVerb(ctx, { profile: { kind: 'face', faceId: piece.id }, axis: { from: at(f, x0, 0), to: at(f, x0, 2) }, degrees });
        expect(r.error).toBeUndefined();
        expect(validateMesh(mesh, '+1')).toEqual([]);
        expect(edgesWithRings(mesh)).toBe(joined);
        const solids = computeMassProperties(mesh).shells.filter((s) => s.closed);
        // A quarter turn across the axis leaves its two halves touching, apart.
        expect(solids).toHaveLength(shells ?? 1);
        expect(solids.reduce((sum, x) => sum + x.volume!, 0) / f.s ** 3).toBeCloseTo(volume, 6);
    });

    it('a piece of a solid\'s face is still refused', async () => {
        const ctx = meshVerbContext(new HalfEdgeMesh());
        const mesh = activeMesh(ctx);
        await drawPolyline(ctx, { points: [at(f, 0, 0), at(f, 4, 0), at(f, 4, 2), at(f, 0, 2)], closed: true });
        const base = [...mesh.faces.values()][0];
        expect((await pushFaceVerb(ctx, { faceId: base.id, distance: f.s })).ok).toBe(true);
        const ys = [0, 2].map((y) => at(f, 2, y, 0));
        expect((await drawPolyline(ctx, { points: ys })).ok).toBe(true);
        const faces = [...mesh.faces.values()].filter((face) => mesh.getFaceVertices(face).every((v) => Math.abs(v.position.clone().sub(P(f, 0, 0, 0)).dot(P(f, 0, 0, 1).sub(P(f, 0, 0, 0)))) < 1e-6 * f.s * f.s));
        expect(faces.length).toBe(2);
        const r = await revolveVerb(ctx, { profile: { kind: 'face', faceId: faces[0].id }, axis: { from: at(f, 0, 0), to: at(f, 0, 2) }, degrees: 90 });
        expect(r.error?.code).toBe('profile-shares-edges');
    });
});
