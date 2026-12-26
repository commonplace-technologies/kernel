/**
 * Line as a core verb: Node, no store, the W13 gate
 * on. One undo step draws the whole polyline through the Line tool's
 * commit step (welds, splits, the surface-trim route on a curved host,
 * lineage, the imprint); a refusal is typed with the mesh unchanged.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { meshVerbContext, type MeshHostContext } from '../commands/MeshHistory';
import { Vector3 } from '../math/linear';
import {
    _resetMeshPostconditionGate,
    setMeshPostconditionGate,
    setMeshPostconditionRefusalHandler,
} from '../commands/MeshPostconditionGate';
import { addCuboidShell, closeBottomFromNullFaceLoop } from '../half-edge/CuboidBuilder';
import { isSurfaceTrim } from '../half-edge/EdgeCurve';
import type { Face } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { drawArc } from './arcVerb';
import { drawPolyline } from './lineVerb';
import { activeMesh } from './VerbCore';

function doc(): { ctx: MeshHostContext; mesh: HalfEdgeMesh } {
    const ctx: MeshHostContext = meshVerbContext(new HalfEdgeMesh());
    return { ctx, mesh: activeMesh(ctx) };
}

/** A monogon cylinder in `mesh` (radius 3, height 4); its ruled side face. */
function cylinder(mesh: HalfEdgeMesh): Face {
    const { face: disk } = mesh.makeCircleEdge(new Vector3(0, 0, 0), 3, new Vector3(0, 0, 1));
    const baseOuterTwin = disk.outerLoop!.twin!;
    mesh.extrudeFace(disk, 4);
    closeBottomFromNullFaceLoop(mesh, baseOuterTwin);
    const side = [...mesh.faces.values()].find((f) => f.surface.kind === 'ruled' && mesh.getFaceHalfEdges(f).length === 4);
    if (!side) throw new Error('cylinder side face not formed');
    return side;
}

const json = (m: HalfEdgeMesh) => JSON.stringify(m.toJSON());

// The first verb in a file loads its kernel chunks (dynamic imports).
vi.setConfig({ testTimeout: 60_000 });

beforeEach(() => {
    setMeshPostconditionGate(true);
    setMeshPostconditionRefusalHandler(() => {});
});
afterEach(() => { _resetMeshPostconditionGate(); });

describe('drawPolyline', () => {
    it('a closed triangle: three edges and a face, each segment its own lineage, one undo step', async () => {
        const { ctx, mesh } = doc();
        const before = json(mesh);
        const r = await drawPolyline(ctx, { points: [[0, 0, 0], [2, 0, 0], [0, 2, 0]], closed: true });
        expect(r.ok).toBe(true);
        expect(r.value?.vertexIds).toHaveLength(3);
        expect(mesh.vertices.size).toBe(3);
        expect(mesh.halfEdges.size).toBe(6);
        expect(mesh.faces.size).toBe(1);
        const ops = new Set([...mesh.halfEdges.values()].map((he) => he.lineage?.operationId));
        expect(ops.size).toBe(3);
        expect(validateMesh(mesh)).toEqual([]);
        expect(ctx.commandManager.undoCount()).toBe(1);
        ctx.commandManager.undo();
        expect(json(mesh)).toBe(before);
    });

    it('an open polyline welds to a box corner and splits the top face along a chord', async () => {
        const { ctx, mesh } = doc();
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(2, 2, 2) });
        const before = json(mesh);
        const vertices = mesh.vertices.size;
        const faces = mesh.faces.size;
        const r = await drawPolyline(ctx, { points: [[0, 0, 2], [2, 2, 2]] });
        expect(r.ok).toBe(true);
        expect(mesh.vertices.size).toBe(vertices);
        expect(mesh.faces.size).toBe(faces + 1);
        expect(validateMesh(mesh)).toEqual([]);
        expect(ctx.commandManager.undoCount()).toBe(1);
        ctx.commandManager.undo();
        expect(json(mesh)).toBe(before);
    });

    it('on a curved host, a window\'s horizontal edges become surface trims (the tool\'s route)', async () => {
        const { ctx, mesh } = doc();
        const side = cylinder(mesh);
        const before = json(mesh);
        const at = (theta: number, z: number): [number, number, number] => [3 * Math.cos(theta), 3 * Math.sin(theta), z];
        const r = await drawPolyline(ctx, {
            points: [at(Math.PI / 4, 1), at(Math.PI / 4, 3), at((3 * Math.PI) / 4, 3), at((3 * Math.PI) / 4, 1)],
            closed: true,
            surfaceHostFaceId: side.id,
        });
        expect(r.ok, r.error?.message).toBe(true);
        expect(validateMesh(mesh)).toEqual([]);
        const trims = [...mesh.halfEdges.values()].filter((he) => isSurfaceTrim(he.curve));
        // Two horizontal window edges, two halves each.
        expect(trims).toHaveLength(4);
        for (const he of trims) {
            if (isSurfaceTrim(he.curve)) expect(he.curve.hostFaceId).toBe(side.id);
        }
        expect(ctx.commandManager.undoCount()).toBe(1);
        ctx.commandManager.undo();
        expect(json(mesh)).toBe(before);
    });

    it('refuses a segment of no length, with nothing changed', async () => {
        const { ctx, mesh } = doc();
        const before = json(mesh);
        const r = await drawPolyline(ctx, { points: [[0, 0, 0], [1, 0, 0], [1, 0, 0]] });
        expect(r.ok).toBe(false);
        expect(r.error?.code).toBe('zero-length-segment');
        expect(json(mesh)).toBe(before);
        expect(ctx.commandManager.undoCount()).toBe(0);
    });

    it('refuses a closed polyline of two points, and a host that is missing or not ruled', async () => {
        const { ctx, mesh } = doc();
        // A triangle: planar, not a ruled quad.
        const a = mesh.addVertex(new Vector3(0, 0, 1));
        const { vertex: b } = mesh.makeEdgeVertex(a, new Vector3(1, 0, 1));
        const { vertex: c } = mesh.makeEdgeVertex(b, new Vector3(0, 1, 1));
        mesh.makeFaceEdge(c, a);
        const before = json(mesh);
        const two = await drawPolyline(ctx, { points: [[0, 0, 0], [1, 1, 1]], closed: true });
        expect(two.error?.code).toBe('invalid-operands');
        const missing = await drawPolyline(ctx, { points: [[0, 0, 1], [0.5, 0.25, 1]], surfaceHostFaceId: 'no-such-face' });
        expect(missing.error?.code).toBe('unknown-face');
        const flat = [...mesh.faces.keys()][0];
        expect(mesh.faces.get(flat)?.surface.kind).toBe('planar');
        const planar = await drawPolyline(ctx, { points: [[0, 0, 1], [0.5, 0.25, 1]], surfaceHostFaceId: flat });
        expect(planar.error?.code).toBe('not-a-ruled-host');
        expect(json(mesh)).toBe(before);
        expect(ctx.commandManager.undoCount()).toBe(0);
    });

    // DeepCAD corpus (2026-11-11): a free end within a fixed 0.1 of an edge
    // already drawn split that edge at its own end, a zero-length edge the
    // sketch plane refused, and the loop closed with no face. A free end
    // welds within the weld tolerance only.
    it.each([[0.09, 1], [0.01, 1], [1e-3, 1e-3]])('a closed %s × %s rectangle forms its face', async (w, h) => {
        const { ctx, mesh } = doc();
        const r = await drawPolyline(ctx, { points: [[0, 0, 0], [w, 0, 0], [w, h, 0], [0, h, 0]], closed: true });
        expect(r.ok).toBe(true);
        expect(mesh.vertices.size).toBe(4);
        expect(mesh.halfEdges.size).toBe(8);
        expect(mesh.faces.size).toBe(1);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('draws lines beside an arc that runs through a corner of the region they close', async () => {
        const { ctx } = doc();
        const steps = [
            () => drawPolyline(ctx, { points: [[0, 0, 0], [0, 2, 0]] }),
            () => drawPolyline(ctx, { points: [[0, 0, 0], [2, 2, 2], [0, 2, 0]] }),
            () => drawArc(ctx, { start: [3, 2, 0], through: [1, 2, 1], end: [0, 2, 0] }),
            () => drawPolyline(ctx, { points: [[0, 0, 0], [0, 2, 2], [4, 2, 0], [1, 2, 0], [0, 2, 1]] }),
        ];
        for (const step of steps) {
            expect((await step()).ok).toBe(true);
            expect(validateMesh(activeMesh(ctx))).toEqual([]);
        }
    });
});
