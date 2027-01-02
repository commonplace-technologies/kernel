/**
 * A frame inset at exactly the distance where the inner outline closes
 * builds the frame alone: a square's four triangles
 * meeting at its center, a rectangle's two triangles and two trapezoids
 * meeting along a ridge, an L whose narrow arm the frame fills. Past that
 * distance the inset is still refused, and the refusal names the closing
 * distance as the most the face allows.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { MeshHistory, meshVerbContext, type MeshHostContext } from '../commands/MeshHistory';
import {
    _resetMeshPostconditionGate,
    setMeshPostconditionGate,
    setMeshPostconditionRefusalHandler,
} from '../commands/MeshPostconditionGate';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { newellNormal } from '../half-edge/ShortCurvedLoop';
import { loadKernel } from '../kernelLoad';
import { drawPolyline } from './lineVerb';
import { offsetParams, offsetVerb } from './offsetVerb';

beforeAll(async () => {
    await loadKernel();
}, 60_000);

let refusals = 0;
beforeEach(() => {
    refusals = 0;
    setMeshPostconditionGate(true);
    setMeshPostconditionRefusalHandler(() => { refusals++; });
});
afterEach(() => { _resetMeshPostconditionGate(); });

function doc(): { ctx: MeshHostContext; mesh: HalfEdgeMesh; cm: MeshHistory } {
    const mesh = new HalfEdgeMesh();
    const cm = new MeshHistory();
    return { ctx: meshVerbContext(mesh, cm), mesh, cm };
}

const json = (mesh: HalfEdgeMesh) => JSON.stringify(mesh.toJSON());

/** The faces whose corners all have z = `z`. */
const facesAt = (mesh: HalfEdgeMesh, z: number): Face[] => [...mesh.faces.values()].filter((f) =>
    mesh.getFaceVertices(f).every((v) => Math.abs(v.position.z - z) < 1e-9));

const areaOf = (mesh: HalfEdgeMesh, f: Face): number => newellNormal(mesh.getFaceVertices(f).map((v) => v.position)).length() / 2;

const inset = (d: ReturnType<typeof doc>, face: Face, distance: number) =>
    offsetVerb(d.ctx, offsetParams.parse({ mode: 'inset', faceIds: [face.id], distance }));

/** A box `x` by `y` by 1; its top face. */
function box(d: ReturnType<typeof doc>, x: number, y: number): Face {
    addCuboidShell(d.mesh, { min: new Vector3(0, 0, 0), max: new Vector3(x, y, 1) });
    return facesAt(d.mesh, 1)[0];
}

/** Inset `face` by `distance`; one step, valid, undone back to the start. Returns the top's pieces' corner counts. */
async function closes(d: ReturnType<typeof doc>, face: Face, distance: number, check: (ids: string[]) => void): Promise<void> {
    const before = json(d.mesh);
    const volume = computeSignedVolume(d.mesh);
    const r = await inset(d, face, distance);
    expect(r.error).toBeUndefined();
    expect(r.ok).toBe(true);
    expect(d.cm.lastStep()?.name).toBe('Frame Inset');
    expect(validateMesh(d.mesh)).toEqual([]);
    expect(computeSignedVolume(d.mesh)).toBeCloseTo(volume, 12);
    check(r.value!.ids);
    d.cm.undo();
    expect(json(d.mesh)).toBe(before);
    expect(refusals).toBe(0);
}

const corners = (mesh: HalfEdgeMesh, z: number) => facesAt(mesh, z).map((f) => mesh.getFaceVertices(f).length).sort();

describe('frame inset to the closing distance', () => {
    it('a square box top inset by half its side: four triangles meeting at the center, no inner face', async () => {
        const d = doc();
        const top = box(d, 2, 2);
        await closes(d, top, 1, (ids) => {
            expect(ids).toEqual([]);
            expect(corners(d.mesh, 1)).toEqual([3, 3, 3, 3]);
            expect(d.mesh.findVertexAt(new Vector3(1, 1, 1))).toBeTruthy();
            expect(d.mesh.faces.size).toBe(5 + 4);
        });
    });

    it('a rectangular box top inset by half its short side: two triangles and two trapezoids along a ridge', async () => {
        const d = doc();
        const top = box(d, 3, 1.6);
        await closes(d, top, 0.8, (ids) => {
            expect(ids).toEqual([]);
            expect(corners(d.mesh, 1)).toEqual([3, 3, 4, 4]);
            const ridge = facesAt(d.mesh, 1).flatMap((f) => d.mesh.getFaceVertices(f)).filter((v) => Math.abs(v.position.y - 0.8) < 1e-9);
            expect(new Set(ridge.map((v) => v.position.x.toFixed(9)))).toEqual(new Set(['0.800000000', '2.200000000']));
        });
    });

    it('an L-shaped face inset by half its narrow arm: the frame fills the arm, the inner face is the rest of the wide arm', async () => {
        const d = doc();
        const r = await drawPolyline(d.ctx, { points: [[0, 0, 0], [4, 0, 0], [4, 1, 0], [1.6, 1, 0], [1.6, 3, 0], [0, 3, 0]], closed: true });
        expect(r.ok).toBe(true);
        const [face] = facesAt(d.mesh, 0);
        const total = areaOf(d.mesh, face);
        await closes(d, face, 0.5, (ids) => {
            expect(ids).toHaveLength(1);
            const inner = d.mesh.faces.get(ids[0])!;
            // The wide arm inside the frame: 0.5 ≤ x ≤ 1.1, 0.5 ≤ y ≤ 2.5.
            expect(areaOf(d.mesh, inner)).toBeCloseTo(0.6 * 2, 9);
            const pieces = facesAt(d.mesh, 0);
            expect(pieces).toHaveLength(6 + 1);
            expect(pieces.reduce((s, f) => s + areaOf(d.mesh, f), 0)).toBeCloseTo(total, 9);
        });
    });

    it('a free square inset to its center', async () => {
        const d = doc();
        await drawPolyline(d.ctx, { points: [[0, 0, 0], [2, 0, 0], [2, 2, 0], [0, 2, 0]], closed: true });
        const [face] = facesAt(d.mesh, 0);
        await closes(d, face, 1, () => {
            expect(corners(d.mesh, 0)).toEqual([3, 3, 3, 3]);
        });
    });

    it('a regular 48-gon inset to its inradius: 48 triangles to the center', async () => {
        const d = doc();
        const n = 48;
        const points = Array.from({ length: n }, (_, i) => [Math.cos(2 * Math.PI * i / n), Math.sin(2 * Math.PI * i / n), 0] as [number, number, number]);
        await drawPolyline(d.ctx, { points, closed: true });
        const [face] = facesAt(d.mesh, 0);
        await closes(d, face, Math.cos(Math.PI / n), () => {
            expect(corners(d.mesh, 0)).toEqual(Array(n).fill(3));
        });
    });

    it('past the closing distance it is still refused, naming the closing distance', async () => {
        const d = doc();
        const top = box(d, 2, 2);
        const before = json(d.mesh);
        const r = await inset(d, top, 1.2);
        expect(r.ok).toBe(false);
        expect(r.error?.code).toBe('too-far');
        expect(r.error?.message).toContain('about 1.');
        expect(r.error?.message).not.toContain('0.99');
        expect(r.error?.stops).toHaveLength(1);
        expect(r.error!.stops![0]).toBeCloseTo(1, 9);
        expect(json(d.mesh)).toBe(before);
    });

    it('a unit box top inset by 0.7 is still refused', async () => {
        const d = doc();
        const top = box(d, 1, 1);
        const r = await inset(d, top, 0.7);
        expect(r.ok).toBe(false);
        expect(r.error?.code).toBe('too-far');
    });
});
