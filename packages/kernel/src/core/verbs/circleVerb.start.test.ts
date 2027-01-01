/**
 * `draw.circle` with a `start`: the circle's one vertex goes where the
 * caller says (the arc drag about a center that closes at 360° hands its
 * start over). On the ground, on a flat face, on a curved wall, and on a
 * vertex or an edge already there; a start off the circle is refused with
 * the mesh unchanged.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Vector3 } from '../math/linear';
import {
    _resetMeshPostconditionGate,
    setMeshPostconditionGate,
    setMeshPostconditionRefusalHandler,
} from '../commands/MeshPostconditionGate';
import { addCuboidShell, closeBottomFromNullFaceLoop } from '../half-edge/CuboidBuilder';
import { isSurfaceTrim } from '../half-edge/EdgeCurve';
import { hasRails } from '../half-edge/FaceSurface';
import { type Face, type HalfEdge, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { drawCircle } from './circleVerb';
import { activeMesh } from './VerbCore';
import { meshVerbContext, type MeshHostContext } from '../commands/MeshHistory';

function doc(): { ctx: MeshHostContext; mesh: HalfEdgeMesh } {
    const ctx = meshVerbContext(new HalfEdgeMesh());
    return { ctx, mesh: activeMesh(ctx) };
}

/** A box 4 × 4 × 2 on the ground; its top face (z = 2). */
function boxTop(mesh: HalfEdgeMesh): Face {
    addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(4, 4, 2) });
    const top = [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f, 'outer').every((v) => Math.abs(v.position.z - 2) < 1e-9));
    if (!top) throw new Error('no top face');
    return top;
}

/** A closed cylinder of radius 2, height 4 about +Z; its curved wall. */
function cylinderWall(mesh: HalfEdgeMesh): Face {
    const { face: disk } = mesh.makeCircleEdge(new Vector3(), 2, new Vector3(0, 0, 1));
    const bottom = disk.outerLoop!.twin!;
    mesh.extrudeFace(disk, 4);
    closeBottomFromNullFaceLoop(mesh, bottom);
    const wall = [...mesh.faces.values()].find((f) => hasRails(f.surface));
    if (!wall) throw new Error('no wall');
    return wall;
}

const json = (m: HalfEdgeMesh) => JSON.stringify(m.toJSON());
const at = (p: readonly [number, number, number]) => new Vector3(p[0], p[1], p[2]);

/** The drawn half-edges' end vertices. */
function drawnVertices(mesh: HalfEdgeMesh, edgeIds: readonly string[]): Vector3[] {
    return edgeIds.map((id) => mesh.halfEdges.get(id)).filter((h): h is HalfEdge => !!h)
        .flatMap((h) => [h.vertex.position, h.twin!.vertex.position]);
}

/** Does a drawn edge end at `p`? */
function drawnEndAt(mesh: HalfEdgeMesh, edgeIds: readonly string[], p: Vector3, tol = 1e-9): boolean {
    return drawnVertices(mesh, edgeIds).some((v) => v.distanceTo(p) <= tol);
}

vi.setConfig({ testTimeout: 60_000 });

beforeEach(() => {
    setMeshPostconditionGate(true);
    setMeshPostconditionRefusalHandler(() => {});
});
afterEach(() => { _resetMeshPostconditionGate(); });

describe('drawCircle with a start', () => {
    it('on the ground: the monogon\'s one vertex is at the start', async () => {
        const { ctx, mesh } = doc();
        const start: [number, number, number] = [1 + 1.5 * Math.cos(2), 2 + 1.5 * Math.sin(2), 0];
        const r = await drawCircle(ctx, { center: [1, 2, 0], radius: 1.5, start });
        expect(r.ok).toBe(true);
        expect(r.value?.edgeIds).toHaveLength(1);
        const rim = mesh.halfEdges.get(r.value!.edgeIds[0])!;
        expect(rim.vertex).toBe(rim.twin!.vertex);
        expect(rim.vertex.position.distanceTo(at(start))).toBeLessThan(1e-12);
        expect(rim.curve.type === 'arc' && rim.curve.radius).toBeCloseTo(1.5, 12);
        expect(validateMesh(mesh)).toEqual([]);
        expect(ctx.commandManager.recentSteps(10)).toEqual(['Draw Circle']);
    });

    it('far from the origin: a start on the circle is taken', async () => {
        const { ctx, mesh } = doc();
        const r = await drawCircle(ctx, { center: [1e6, 0, 0], radius: 1, start: [1e6, 1, 0] });
        expect(r.ok).toBe(true);
        const rim = mesh.halfEdges.get(r.value!.edgeIds[0])!;
        expect(rim.vertex.position.distanceTo(new Vector3(1e6, 1, 0))).toBeLessThan(1e-9);
    });

    it('in a tilted plane: the start fixes the seam, whatever the normal', async () => {
        const { ctx, mesh } = doc();
        const n = new Vector3(1, 1, 1).normalize();
        const u = new Vector3(1, -1, 0).normalize();
        const start = u.clone().multiplyScalar(2).add(new Vector3(0, 0, 1));
        const r = await drawCircle(ctx, { center: [0, 0, 1], radius: 2, normal: [n.x, n.y, n.z], start: [start.x, start.y, start.z] });
        expect(r.ok).toBe(true);
        const rim = mesh.halfEdges.get(r.value!.edgeIds[0])!;
        expect(rim.vertex.position.distanceTo(start)).toBeLessThan(1e-12);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('on a flat face: the circle imprints as a monogon with its vertex at the start', async () => {
        const { ctx, mesh } = doc();
        const top = boxTop(mesh);
        const start: [number, number, number] = [2, 1, 2];
        const r = await drawCircle(ctx, { center: [2, 2, 2], radius: 1, hostFaceId: top.id, start });
        expect(r.ok).toBe(true);
        expect(top.innerLoops).toHaveLength(1);
        expect(mesh.faces.size).toBe(7);
        expect(r.value?.edgeIds).toHaveLength(1);
        expect(drawnEndAt(mesh, r.value!.edgeIds, at(start))).toBe(true);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('a start on an edge of the face: the circle\'s vertex splits that edge', async () => {
        const { ctx, mesh } = doc();
        const top = boxTop(mesh);
        const vertices = mesh.vertices.size;
        // Touching the top's edge y = 4 from inside, at the start.
        const start: [number, number, number] = [2, 4, 2];
        const r = await drawCircle(ctx, { center: [2, 3, 2], radius: 1, hostFaceId: top.id, start });
        expect(r.ok).toBe(true);
        expect(drawnEndAt(mesh, r.value!.edgeIds, at(start))).toBe(true);
        const v = mesh.findVertexAt(at(start), 1e-9)!;
        expect(v).toBeTruthy();
        // One vertex there, on the box's edge and on the circle.
        expect([...mesh.vertices.values()].filter((w) => w.position.distanceTo(at(start)) < 1e-9)).toHaveLength(1);
        expect(mesh.vertices.size).toBeGreaterThan(vertices);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('a start on a corner already there: the circle welds to it', async () => {
        const { ctx, mesh } = doc();
        const top = boxTop(mesh);
        const corner = mesh.findVertexAt(new Vector3(4, 4, 2), 1e-9)!;
        expect(corner).toBeTruthy();
        const start: [number, number, number] = [4, 4, 2];
        const r = await drawCircle(ctx, { center: [3, 3, 2], radius: Math.SQRT2, hostFaceId: top.id, start });
        expect(r.ok).toBe(true);
        expect(drawnEndAt(mesh, r.value!.edgeIds, at(start))).toBe(true);
        expect(mesh.vertices.get(corner.id)).toBe(corner);
        expect([...mesh.vertices.values()].filter((w) => w.position.distanceTo(at(start)) < 1e-9)).toHaveLength(1);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('on a curved wall: the on-surface circle\'s vertex is at the start', async () => {
        for (const [name, start] of [
            ['up the wall', [2, 0, 2.5]],
            ['round the wall', [2 * Math.cos(0.25), 2 * Math.sin(0.25), 2]],
        ] as const) {
            const { ctx, mesh } = doc();
            const wall = cylinderWall(mesh);
            const r = await drawCircle(ctx, { center: [2, 0, 2], radius: 0.5, hostFaceId: wall.id, start: [...start] });
            expect(r.ok, name).toBe(true);
            expect(r.value?.onCurvedWall).toBe(true);
            const rim = mesh.halfEdges.get(r.value!.edgeIds[0])!;
            expect(isSurfaceTrim(rim.curve)).toBe(true);
            expect(rim.vertex.position.distanceTo(at(start)), name).toBeLessThan(1e-9);
            expect(validateMesh(mesh)).toEqual([]);
        }
    });

    it('on a curved wall, a start on the wall\'s rim: the circle meets the rim there', async () => {
        const { ctx, mesh } = doc();
        const wall = cylinderWall(mesh);
        const start: [number, number, number] = [2, 0, 4];
        const r = await drawCircle(ctx, { center: [2, 0, 3.5], radius: 0.5, hostFaceId: wall.id, start });
        expect(r.ok, r.error?.message).toBe(true);
        expect(drawnEndAt(mesh, r.value!.edgeIds, at(start), 1e-9)).toBe(true);
        expect([...mesh.vertices.values()].filter((w) => w.position.distanceTo(at(start)) < 1e-9)).toHaveLength(1);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('a start off the circle: refused `start-off-circle`, nothing changed', async () => {
        const { ctx, mesh } = doc();
        const top = boxTop(mesh);
        const before = json(mesh);
        const refused = async (params: Parameters<typeof drawCircle>[1]) => {
            const r = await drawCircle(ctx, params);
            expect(r.ok).toBe(false);
            expect(r.error?.code).toBe('start-off-circle');
            expect(r.error?.message).toMatch(/^The start is not on the circle\./);
        };
        // Too far from the center, too near, out of the plane, on the center.
        await refused({ center: [2, 2, 2], radius: 1, hostFaceId: top.id, start: [3.5, 2, 2] });
        await refused({ center: [2, 2, 2], radius: 1, hostFaceId: top.id, start: [2.5, 2, 2] });
        await refused({ center: [2, 2, 2], radius: 1, hostFaceId: top.id, start: [3, 2, 2.5] });
        await refused({ center: [2, 2, 2], radius: 1, hostFaceId: top.id, start: [2, 2, 2] });
        await refused({ center: [9, 9, 0], radius: 1, start: [9, 9, 1] });
        // Far from the origin the tolerance is still the circle's own.
        await refused({ center: [1e9, 0, 0], radius: 1, start: [1e9 + 2, 0, 0] });
        await refused({ center: [1e9, 0, 0], radius: 1, start: [1e9 + 1, 1e-2, 0] });
        expect(json(mesh)).toBe(before);
        expect(ctx.commandManager.canUndo()).toBe(false);
    });

    it('on a curved wall, a start off the circle or off the wall: refused, nothing changed', async () => {
        const { ctx, mesh } = doc();
        const wall = cylinderWall(mesh);
        const before = json(mesh);
        for (const start of [[2, 0, 2.8], [2.5, 0, 2.5], [2, 0, 2]] as const) {
            const r = await drawCircle(ctx, { center: [2, 0, 2], radius: 0.5, hostFaceId: wall.id, start: [...start] });
            expect(r.error?.code).toBe('start-off-circle');
        }
        expect(json(mesh)).toBe(before);
        expect(ctx.commandManager.canUndo()).toBe(false);
    });
});
