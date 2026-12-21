/**
 * The 2D corner Fillet as a core verb: headless (Node,
 * no store), through the W13 gate, one undo step.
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
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import type { HalfEdge } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { filletCornerParams, filletCornerVerb } from './filletCornerVerb';
import { activeMesh } from './VerbCore';
// (Loads the arrangement: a loop the fillet closes is filled from it, ADR-080 W23.)
import '../arrangement/ArrangementFaceSync';

function doc(): { ctx: MeshHostContext; mesh: HalfEdgeMesh } {
    const ctx: MeshHostContext = meshVerbContext(new HalfEdgeMesh());
    return { ctx, mesh: activeMesh(ctx) };
}

/** A free 2 × 2 square face at z = 0; the two edges at the origin. */
function quad(mesh: HalfEdgeMesh): { a: HalfEdge; b: HalfEdge } {
    const p = [[0, 0], [2, 0], [2, 2], [0, 2]].map(([x, y]) => mesh.addVertex(new Vector3(x, y, 0)));
    for (let i = 0; i < 4; i++) mesh.makeFaceEdge(p[i], p[(i + 1) % 4]);
    return { a: mesh.findHalfEdge(p[0], p[1])!, b: mesh.findHalfEdge(p[3], p[0])! };
}

const json = (m: HalfEdgeMesh) => JSON.stringify(m.toJSON());
const near = (mesh: HalfEdgeMesh, p: Vector3) =>
    [...mesh.vertices.values()].some((v) => v.position.distanceTo(p) < 1e-4);

// The first verb in a file loads its kernel chunks (dynamic imports).
vi.setConfig({ testTimeout: 60_000 });

beforeEach(() => {
    setMeshPostconditionGate(true);
    setMeshPostconditionRefusalHandler(() => {});
});
afterEach(() => { _resetMeshPostconditionGate(); });

describe('filletCorner verb', () => {
    it.each([false, true])('rounds a corner of a face with a tangent arc and trims the wings, in one undo step (twin halves: %s)', async (twin) => {
        const { ctx, mesh } = doc();
        const { a, b } = quad(mesh);
        const before = json(mesh);
        const r = await filletCornerVerb(ctx, filletCornerParams.parse({ kind: 'corner',
            firstEdgeId: twin ? a.twin!.id : a.id,
            secondEdgeId: twin ? b.twin!.id : b.id,
            radius: 0.5,
        }));
        expect(r.ok).toBe(true);
        const arcIds = r.value!.arcIds;
        expect(arcIds.length).toBe(1);
        const arc = mesh.halfEdges.get(arcIds[0])!.curve;
        if (arc.type !== 'arc') throw new Error('not an arc');
        expect(arc.radius).toBeCloseTo(0.5, 6);
        expect(arc.center.distanceTo(new Vector3(0.5, 0.5, 0))).toBeLessThan(1e-6);
        expect(r.created.halfEdges).toContain(arcIds[0]);
        // The wings and the corner are trimmed; the face keeps one loop.
        expect(near(mesh, new Vector3(0, 0, 0))).toBe(false);
        expect(near(mesh, new Vector3(0.5, 0, 0))).toBe(true);
        expect(near(mesh, new Vector3(0, 0.5, 0))).toBe(true);
        expect(mesh.faces.size).toBe(1);
        expect(validateMesh(mesh)).toEqual([]);
        expect(ctx.commandManager.undoCount()).toBe(1);
        ctx.commandManager.undo();
        expect(json(mesh)).toBe(before);
        expect(ctx.commandManager.canUndo()).toBe(false);
    });

    it('keeps the given sides on two lines that cross (no shared vertex: nothing trimmed)', async () => {
        const { ctx, mesh } = doc();
        const a = mesh.makeFaceEdge(mesh.addVertex(new Vector3(-1, 0, 0)), mesh.addVertex(new Vector3(2, 0, 0)));
        const b = mesh.makeFaceEdge(mesh.addVertex(new Vector3(0, -1, 0)), mesh.addVertex(new Vector3(0, 2, 0)));
        const r = await filletCornerVerb(ctx, { kind: 'corner',
            firstEdgeId: a.id, secondEdgeId: b.id, radius: 0.5,
            firstSide: { x: -1, y: 0, z: 0 }, secondSide: { x: 0, y: -1, z: 0 },
        });
        expect(r.ok).toBe(true);
        const arc = mesh.halfEdges.get(r.value!.arcIds[0])!.curve;
        if (arc.type !== 'arc') throw new Error('not an arc');
        expect(arc.center.distanceTo(new Vector3(-0.5, -0.5, 0))).toBeLessThan(1e-6);
        expect(validateMesh(mesh)).toEqual([]);
        expect(ctx.commandManager.undoCount()).toBe(1);
    });

    it('on two edges of a solid\'s face rounds the solid edge at the corner, as the tool does', async () => {
        const { ctx, mesh } = doc();
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(2, 3, 4) });
        // The top face's corner at (0, 0, 4): edges along +x and +y.
        const at = (x: number, y: number, z: number) => [...mesh.vertices.values()].find((v) => v.position.equals(new Vector3(x, y, z)))!;
        const c = at(0, 0, 4);
        const a = mesh.findHalfEdge(c, at(2, 0, 4)) ?? mesh.findHalfEdge(at(2, 0, 4), c);
        const b = mesh.findHalfEdge(c, at(0, 3, 4)) ?? mesh.findHalfEdge(at(0, 3, 4), c);
        const r = await filletCornerVerb(ctx, { kind: 'corner', firstEdgeId: a!.id, secondEdgeId: b!.id, radius: 0.5 });
        expect(r.ok).toBe(true);
        expect(mesh.faces.get(r.value!.faceId!)?.surface.kind).toBe('ruled');
        expect(validateMesh(mesh, undefined, { expectClosed: true })).toEqual([]);
        expect(ctx.commandManager.undoCount()).toBe(1);
    });

    describe('typed refusals leave the mesh and the undo stack alone', () => {
        const refuses = async (
            make: (mesh: HalfEdgeMesh) => { firstEdgeId: string; secondEdgeId: string; radius: number },
            code: string,
        ) => {
            const { ctx, mesh } = doc();
            const params = make(mesh);
            const before = json(mesh);
            const r = await filletCornerVerb(ctx, { kind: 'corner', ...params });
            expect(r.ok).toBe(false);
            expect(r.error?.code).toBe(code);
            expect(json(mesh)).toBe(before);
            expect(ctx.commandManager.canUndo()).toBe(false);
            return r;
        };

        it('unknown-edge', () => refuses((mesh) => ({ firstEdgeId: quad(mesh).a.id, secondEdgeId: 'nope', radius: 0.5 }), 'unknown-edge'));

        it('invalid-geometry: the radius does not fit', () => refuses((mesh) => {
            const { a, b } = quad(mesh);
            return { firstEdgeId: a.id, secondEdgeId: b.id, radius: 5 };
        }, 'invalid-geometry'));

        it('same-edge', () => refuses((mesh) => {
            const { a } = quad(mesh);
            return { firstEdgeId: a.id, secondEdgeId: a.twin!.id, radius: 0.5 };
        }, 'same-edge'));

        it('not-a-line: an arc operand', () => refuses((mesh) => {
            const { a, b } = quad(mesh);
            const arc = mesh.halfEdges.get(a.id)!;
            arc.curve = {
                type: 'arc', center: new Vector3(1, 1, 0), normal: new Vector3(0, 0, 1), radius: Math.SQRT2,
                startAngle: 0, sweepAngle: 1, refAxis: new Vector3(1, 0, 0),
            };
            return { firstEdgeId: a.id, secondEdgeId: b.id, radius: 0.5 };
        }, 'not-a-line'));
    });

    it('malformed parameters fail the schema', () => {
        expect(filletCornerParams.safeParse({ firstEdgeId: 'a', secondEdgeId: 'b', radius: 0 }).success).toBe(false);
        expect(filletCornerParams.safeParse({ firstEdgeId: 'a', radius: 1 }).success).toBe(false);
        expect(filletCornerParams.safeParse({ firstEdgeId: 'a', secondEdgeId: 'b', radius: 1, firstSide: { x: 1 } }).success).toBe(false);
    });
});
