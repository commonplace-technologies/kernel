/**
 * A freeform face with a hole through it, pushed: the hole's edges are
 * walled as the outline's are, and move with the face (ABC 0007-00072947
 * and 00068453, refused before). The part here is a plate a bump of
 * degree (3, 5) sweeps, a square hole through it.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { meshVerbContext } from '../commands/MeshHistory';
import { _resetMeshPostconditionGate, setMeshPostconditionGate, setMeshPostconditionRefusalHandler } from '../commands/MeshPostconditionGate';
import { loadKernel } from '../kernelLoad';
import { computeMassProperties } from '../kernelApi';
import { pushFaceVerb } from '../verbs/offsetVerb';
import { sampleHalfEdgeUniform } from './EdgeTessellation';
import { freeformSweep } from './FreeformShift';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { HOLE, SIZE, buildGeneralBump } from './TrimmedGeneralNurbsFace.testutil';

beforeAll(async () => { await loadKernel(); }, 60_000);
beforeEach(() => {
    setMeshPostconditionGate(true);
    setMeshPostconditionRefusalHandler(() => {});
});
afterEach(() => { _resetMeshPostconditionGate(); });

const THICK = 4;

/** The plate the bump sweeps straight down, and its top face. */
function plate(): { mesh: HalfEdgeMesh; top: Face } {
    const sheet = new HalfEdgeMesh();
    const { face } = buildGeneralBump(sheet, true);
    const mesh = freeformSweep(sheet, face, new Vector3(0, 0, -THICK))!;
    expect(mesh).not.toBeNull();
    const top = [...mesh.faces.values()].filter((f) => f.surface.kind === 'trimmed-patch')
        .reduce((a, b) => (height(mesh, b) > height(mesh, a) ? b : a));
    return { mesh, top };
}

const height = (mesh: HalfEdgeMesh, f: Face) => Math.max(...mesh.getFaceVertices(f, 'outer').map((v) => v.position.z));

/** The face's vector area, its holes taken off: read off its loops (Stokes' theorem). */
function vectorArea(mesh: HalfEdgeMesh, f: Face): Vector3 {
    const sum = new Vector3();
    for (const loop of ['outer' as const, ...f.innerLoops.map((_, k) => k)]) {
        const pts = mesh.getFaceHalfEdges(f, loop).flatMap((h) => sampleHalfEdgeUniform(h, 400).slice(1));
        pts.forEach((p, i) => sum.add(new Vector3().crossVectors(p, pts[(i + 1) % pts.length])));
    }
    return sum.multiplyScalar(0.5);
}

describe('a freeform face with a hole', () => {
    it('sweeps a plate with the hole through it', () => {
        const { mesh, top } = plate();
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        // Two caps and a wall along each of the eight edges.
        expect(mesh.faces.size).toBe(10);
        expect(top.innerLoops).toHaveLength(1);
        const area = SIZE * SIZE * ((0.8 - 0.2) ** 2 - (HOLE[1] - HOLE[0]) ** 2);
        expect(computeMassProperties(mesh).volume).toBeCloseTo(area * THICK, 6);
    });

    it.each([0.5, -0.5])('pushed %s, the hole stays through it', async (d) => {
        const { mesh, top } = plate();
        const before = computeMassProperties(mesh).volume;
        const area = vectorArea(mesh, top).length();
        const r = await pushFaceVerb(meshVerbContext(mesh), { faceId: top.id, distance: d });
        expect(r.ok ? null : r.error).toBeNull();
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        // The push runs along the face's average normal, a little off the plate's walls: out, all it sweeps is new
        // but for the sliver it leans over, and in, all but the sliver that leans out.
        const change = computeMassProperties(mesh).volume - before;
        expect(change / d).toBeGreaterThan(area * 0.98);
        expect(change / d).toBeLessThan(area * 1.000001);
        const holed = [...mesh.faces.values()].filter((f) => f.surface.kind === 'trimmed-patch');
        expect(holed.every((f) => f.innerLoops.length === 1)).toBe(true);
    }, 60_000);
});
