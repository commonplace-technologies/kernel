/**
 * Offset (push) beside a hole drawn as an ellipse and pushed into a
 * plate: the hole's wall is an elliptic cylinder (a `ruled` band between
 * two ellipses, one the other moved along the rulings). The plate's top,
 * holed by the ellipse, and the pocket's floor each slide in place, the
 * ellipse riding the held wall (`PlaneResolveFrames` `prism`,
 * `PlaneResolveEllipse`): the result keeps its exact ellipses, with no new
 * wall segment (outward) and no carve (inward). The wall itself is not
 * moved: the curve parallel to an ellipse is no ellipse.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { meshVerbContext, type MeshHostContext } from '../commands/MeshHistory';
import { Vector3 } from '../math/linear';
import {
    _resetMeshPostconditionGate,
    setMeshPostconditionGate,
    setMeshPostconditionRefusalHandler,
} from '../commands/MeshPostconditionGate';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import type { Face } from '../half-edge/HalfEdgeMesh';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { loadKernel } from '../kernelLoad';
import { drawEllipse } from './circleVerb';
import { pushFaceVerb } from './offsetVerb';
import { activeMesh } from './VerbCore';

beforeAll(async () => {
    await loadKernel();
}, 60_000);
beforeEach(() => {
    setMeshPostconditionGate(true);
    setMeshPostconditionRefusalHandler(() => {});
});
afterEach(() => { _resetMeshPostconditionGate(); });

const A = 3;
const B = 1.5;
const DEPTH = 1;
/** The plate's top less the ellipse. */
const RING = 100 - Math.PI * A * B;

/** A 10 × 10 × 2 plate with an elliptic pocket `DEPTH` deep in its top. */
async function pocket(): Promise<{ ctx: MeshHostContext; mesh: HalfEdgeMesh }> {
    const ctx: MeshHostContext = meshVerbContext(new HalfEdgeMesh());
    const mesh = activeMesh(ctx);
    addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(10, 10, 2) });
    const top = [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f).every((v) => Math.abs(v.position.z - 2) < 1e-9))!;
    expect((await drawEllipse(ctx, { center: [5, 5, 2], axis: [A, 0, 0], secondRadius: B, hostFaceId: top.id })).error).toBeUndefined();
    const disc = [...mesh.faces.values()].find((f) => mesh.getFaceHalfEdges(f, 'all').every((h) => h.curve.type === 'ellipse'))!;
    expect((await pushFaceVerb(ctx, { faceId: disc.id, distance: -DEPTH })).error).toBeUndefined();
    return { ctx, mesh };
}

const plateTop = (m: HalfEdgeMesh): Face => [...m.faces.values()].find((f) => f.innerLoops.length > 0)!;
const floor = (m: HalfEdgeMesh): Face => [...m.faces.values()].find((f) => m.getFaceHalfEdges(f, 'all').length === 1)!;
const wall = (m: HalfEdgeMesh): Face => [...m.faces.values()].find((f) => m.getFaceHalfEdges(f, 'all').some((h) => h.twin?.face === f))!;

/** Every ellipse curve's center height and semi-axes. */
const ellipses = (m: HalfEdgeMesh) => [...new Set([...m.halfEdges.values()].map((h) => h.curve))]
    .flatMap((c) => (c.type === 'ellipse' ? [{ z: c.center.z, a: c.axisU.length(), b: c.axisV.length() }] : []))
    .sort((p, q) => p.z - q.z);

describe('Offset (push) beside an elliptic hole', () => {
    it.each([0.5, -0.5])('the plate top slides by %s: the pocket deepens or shallows, both rims exact ellipses', async (d) => {
        const { ctx, mesh } = await pocket();
        const before = computeSignedVolume(mesh);
        const faces = mesh.faces.size;
        expect((await pushFaceVerb(ctx, { faceId: plateTop(mesh).id, distance: d })).error).toBeUndefined();
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(mesh.faces.size).toBe(faces);
        expect(computeSignedVolume(mesh) - before).toBeCloseTo(RING * d, 9);
        const [low, high] = ellipses(mesh);
        expect(low.z).toBeCloseTo(2 - DEPTH, 12);
        expect(high.z).toBeCloseTo(2 + d, 12);
        for (const e of [low, high]) expect([e.a, e.b]).toEqual([expect.closeTo(A, 12), expect.closeTo(B, 12)]);
    });

    it.each([0.5, -0.5])('the pocket floor slides by %s', async (d) => {
        const { ctx, mesh } = await pocket();
        const before = computeSignedVolume(mesh);
        const faces = mesh.faces.size;
        expect((await pushFaceVerb(ctx, { faceId: floor(mesh).id, distance: d })).error).toBeUndefined();
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(mesh.faces.size).toBe(faces);
        expect(computeSignedVolume(mesh) - before).toBeCloseTo(Math.PI * A * B * d, 9);
        expect(ellipses(mesh)[0].z).toBeCloseTo(2 - DEPTH + d, 12);
    });

    it('the plate top pushed past the pocket floor is not slid: the pocket is not turned inside out', async () => {
        const { ctx, mesh } = await pocket();
        const before = JSON.stringify(mesh.toJSON());
        const r = await pushFaceVerb(ctx, { faceId: plateTop(mesh).id, distance: -1.5 });
        if (r.error) { expect(JSON.stringify(mesh.toJSON())).toBe(before); return; } // a refusal leaves the plate as it was
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(ellipses(mesh).every((e) => e.z <= 2 - DEPTH + 1e-9)).toBe(true);
    });

    it.each([0.25, -0.25])('the wall is not moved by %s, and says why', async (d) => {
        const { ctx, mesh } = await pocket();
        const before = JSON.stringify(mesh.toJSON());
        const r = await pushFaceVerb(ctx, { faceId: wall(mesh).id, distance: d });
        expect(r.ok).toBe(false);
        expect(r.error?.message).toMatch(/elliptic wall/);
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
    });
});
