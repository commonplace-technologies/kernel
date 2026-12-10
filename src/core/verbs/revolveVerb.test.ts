/**
 * Revolve as a core verb: headless (Node, no store),
 * through the W13 gate, one undo step, the walls exact where the Revolve
 * tool makes them so (the composed kernel, `RevolveCompose.ts`).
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
import { isArc } from '../half-edge/EdgeCurve';
import { validateMesh } from '../half-edge/MeshValidator';
import { revolveStations } from '../half-edge/RevolveExact';
import { revolveSweepOfDegrees } from '../half-edge/RevolveCompose';
import { Box3 } from '../math/linear';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { drawCircle } from './circleVerb';
import { revolveParams, revolveVerb, type RevolveParams } from './revolveVerb';
import { activeMesh } from './VerbCore';

/** A trapezoid in XZ beside the Z axis: inner side a cylinder, top a ring, outer side a cone. */
const TRAPEZOID = [new Vector3(2, 0, 0), new Vector3(4, 0, 0), new Vector3(3, 0, 2), new Vector3(2, 0, 2)];
const Z_AXIS: RevolveParams['axis'] = { from: [0, 0, 0], to: [0, 0, 1] };

function doc(): { ctx: MeshHostContext; mesh: HalfEdgeMesh } {
    const ctx: MeshHostContext = meshVerbContext(new HalfEdgeMesh());
    return { ctx, mesh: activeMesh(ctx) };
}

function face(mesh: HalfEdgeMesh, pts: Vector3[]): string {
    const v0 = mesh.addVertex(pts[0]);
    let prev = v0;
    for (let i = 1; i < pts.length; i++) prev = mesh.makeEdgeVertex(prev, pts[i]).vertex;
    const f = mesh.makeFaceEdge(prev, v0).face;
    if (!f) throw new Error('no profile face');
    return f.id;
}

function wire(mesh: HalfEdgeMesh, pts: Vector3[]): string[] {
    let at = mesh.addVertex(pts[0]);
    const ids: string[] = [];
    for (const p of pts.slice(1)) {
        const { edge, vertex } = mesh.makeEdgeVertex(at, p);
        ids.push(edge.id);
        at = vertex;
    }
    return ids;
}

const json = (m: HalfEdgeMesh) => JSON.stringify(m.toJSON());
const arcHalves = (m: HalfEdgeMesh) => [...m.halfEdges.values()].filter((h) => isArc(h.curve)).length;

// The first verb in a file loads its kernel chunks (dynamic imports).
vi.setConfig({ testTimeout: 60_000 });

beforeEach(() => {
    setMeshPostconditionGate(true);
    setMeshPostconditionRefusalHandler(() => {});
});
afterEach(() => { _resetMeshPostconditionGate(); });

describe('revolve verb', () => {
    it('a closed profile through a partial turn: exact walls, one undo step', async () => {
        const { ctx, mesh } = doc();
        const faceId = face(mesh, TRAPEZOID);
        const before = json(mesh);
        const r = await revolveVerb(ctx, revolveParams.parse({ profile: { kind: 'face', faceId }, axis: Z_AXIS, degrees: 90 }));
        expect(r.error).toBeUndefined();
        expect(r.ok).toBe(true);
        expect(validateMesh(mesh, undefined, { expectClosed: true })).toEqual([]);
        // Exact, not faceted: every round edge is an arc, a quarter-turn
        // per station (4 corners × stations, two halves each).
        expect(arcHalves(mesh)).toBe(2 * 4 * revolveStations(Math.PI / 2));
        for (const f of mesh.faces.values()) {
            if (mesh.getFaceHalfEdges(f, 'outer').some((h) => isArc(h.curve))) {
                expect(['ruled', 'planar']).toContain(f.surface?.kind);
            }
        }
        expect(r.created.faces.length).toBeGreaterThan(0);
        expect(ctx.commandManager.getUndoStackSize()).toBe(1);
        ctx.commandManager.undo();
        expect(json(mesh)).toBe(before);
        expect(ctx.commandManager.canUndo()).toBe(false);
    });

    it('a full turn: a closed torus-class solid (χ = 0) with exact walls, one undo step', async () => {
        const { ctx, mesh } = doc();
        const faceId = face(mesh, TRAPEZOID);
        const r = await revolveVerb(ctx, { profile: { kind: 'face', faceId }, axis: Z_AXIS, degrees: 360 });
        expect(r.ok).toBe(true);
        expect(validateMesh(mesh, undefined, { expectClosed: true })).toEqual([]);
        expect(arcHalves(mesh)).toBe(2 * 4 * revolveStations(2 * Math.PI));
        expect(mesh.vertices.size - mesh.halfEdges.size / 2 + mesh.faces.size).toBe(0);
        expect(ctx.commandManager.getUndoStackSize()).toBe(1);
    });

    it('an open wire with both ends on the axis: the wire is consumed, the cone tips exact', async () => {
        const { ctx, mesh } = doc();
        const edgeIds = wire(mesh, [new Vector3(0, 0, 0), new Vector3(1, 0, 1), new Vector3(0, 0, 2)]);
        const r = await revolveVerb(ctx, {
            profile: { kind: 'wire', edgeIds: [...edgeIds].reverse() }, axis: Z_AXIS, degrees: 360,
        });
        expect(r.ok).toBe(true);
        for (const id of edgeIds) expect(mesh.halfEdges.has(id)).toBe(false);
        expect(validateMesh(mesh, undefined, { expectClosed: true })).toEqual([]);
        expect([...mesh.faces.values()].filter((f) => f.surface?.kind === 'trimmed-rail').length).toBeGreaterThan(0);
        expect(arcHalves(mesh)).toBeGreaterThan(0);
        expect(ctx.commandManager.getUndoStackSize()).toBe(1);
    });

    // Verb fuzz 2026-11-27: off the origin the facets fanning onto the
    // point where a circle touches its axis were read as a cone of scale
    // ~1e-16 and refused by rule 7c. Weekly fuzz 2026-11-28: the
    // solid built then held a copy of that point per station, joined by
    // edges of no length; a push on it welded them to the pinch and the
    // Boolean refused. A corner alone on the axis is refused up front,
    // typed, wherever the axis is.
    for (const [ox, oy] of [[0, 0], [2, 0.5], [-3.7, 11.1]]) {
        it(`a circle touching an axis through (${ox}, ${oy}): refused, typed, the mesh left alone`, async () => {
            const { ctx, mesh } = doc();
            const drawn = await drawCircle(ctx, { center: [ox + 1.5, oy, 1.5], radius: 1.5, normal: [0, 1, 0] });
            const faceId = drawn.created.faces[0];
            const before = json(mesh);
            const r = await revolveVerb(ctx, { profile: { kind: 'face', faceId }, axis: { from: [ox, oy, 0], to: [ox, oy, 1] }, degrees: 270 });
            expect(r.ok).toBe(false);
            expect(r.error?.code).toBe('corner-touches-axis');
            expect(json(mesh)).toBe(before);
        });
    }

    it('the sweep is the tool\'s: 360° is exactly 2π, 24 faceted stations a turn, never fewer than 3', () => {
        expect(revolveSweepOfDegrees(360)).toEqual({ radians: 2 * Math.PI, segments: 24 });
        expect(revolveSweepOfDegrees(90)).toEqual({ radians: Math.PI / 2, segments: 6 });
        expect(revolveSweepOfDegrees(10).segments).toBe(3);
    });

    describe('typed refusals leave the mesh and the undo stack alone', () => {
        const refuses = async (make: (mesh: HalfEdgeMesh) => RevolveParams, code: string) => {
            const { ctx, mesh } = doc();
            const params = make(mesh);
            const before = json(mesh);
            const r = await revolveVerb(ctx, params);
            expect(r.ok).toBe(false);
            expect(r.error?.code).toBe(code);
            expect(json(mesh)).toBe(before);
            expect(ctx.commandManager.canUndo()).toBe(false);
        };

        it('unknown-face', () => refuses(() => ({
            profile: { kind: 'face', faceId: 'no-such-face' }, axis: Z_AXIS, degrees: 90,
        }), 'unknown-face'));

        // Fuzz hunt bucket 75c2779e17's shrunk case: the verb called without the
        // schema turned through 0° and committed a solid of no volume.
        for (const degrees of [0, -90, 400]) {
            it(`invalid-operands: ${degrees}° is outside (0, 360]`, () => refuses((mesh) => ({
                profile: { kind: 'face', faceId: face(mesh, TRAPEZOID) }, axis: Z_AXIS, degrees,
            }), 'invalid-operands'));
        }

        it('degenerate-axis: the two axis points coincide', () => refuses((mesh) => ({
            profile: { kind: 'face', faceId: face(mesh, TRAPEZOID) }, axis: { from: [0, 0, 0], to: [0, 0, 0] }, degrees: 90,
        }), 'degenerate-axis'));

        it('axis-pierces-face: the axis passes through the face out of its plane', () => refuses((mesh) => ({
            profile: { kind: 'face', faceId: face(mesh, TRAPEZOID) }, axis: { from: [2.5, -1, 1], to: [2.5, 1, 1] }, degrees: 90,
        }), 'axis-pierces-face'));

        // Verb fuzz 2026-11-27: a profile drawn across another solid's
        // face threw part-way (the start cap's loop, or the full turn's
        // seam ring, was not free).
        for (const degrees of [90, 360]) {
            for (const x of [-1, 0]) {
                it(`profile-shares-edges: a face of a box, ${degrees}°, axis ${x < 0 ? 'beside it' : 'along its edge'}`, () => refuses((mesh) => {
                    addCuboidShell(mesh, new Box3(new Vector3(0, 0, 0), new Vector3(2, 2, 2)));
                    const side = [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f).every((v) => v.position.y === 0))!;
                    return { profile: { kind: 'face', faceId: side.id }, axis: { from: [x, 0, 0], to: [x, 0, 1] }, degrees };
                }, 'profile-shares-edges'));
            }
        }

        it('profile-not-a-wire: an edge of a face is not a wire profile', () => refuses((mesh) => {
            const f = mesh.faces.get(face(mesh, TRAPEZOID))!;
            return { profile: { kind: 'wire', edgeIds: [f.outerLoop!.id] }, axis: Z_AXIS, degrees: 90 };
        }, 'profile-not-a-wire'));

        it('profile-not-open-chain: two wires that do not meet', () => refuses((mesh) => ({
            profile: {
                kind: 'wire',
                edgeIds: [...wire(mesh, [new Vector3(1, 0, 0), new Vector3(1, 0, 1)]), ...wire(mesh, [new Vector3(3, 0, 0), new Vector3(3, 0, 1)])],
            },
            axis: Z_AXIS,
            degrees: 90,
        }), 'profile-not-open-chain'));
    });

    it('malformed parameters fail the schema', () => {
        expect(revolveParams.safeParse({ profile: { kind: 'face', faceId: 'f' }, axis: Z_AXIS, degrees: 0 }).success).toBe(false);
        expect(revolveParams.safeParse({ profile: { kind: 'face', faceId: 'f' }, axis: Z_AXIS, degrees: 400 }).success).toBe(false);
        expect(revolveParams.safeParse({ profile: { kind: 'wire', edgeIds: [] }, axis: Z_AXIS, degrees: 90 }).success).toBe(false);
        expect(revolveParams.safeParse({ profile: { kind: 'face', faceId: 'f' }, degrees: 90 }).success).toBe(false);
    });
});
