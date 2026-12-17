/**
 * Sweep / Sweep along path as a core verb: headless (Node, no
 * store), through the W13 gate, one undo step.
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
import type { ArcCurve } from '../half-edge/EdgeCurve';
import { validateMesh } from '../half-edge/MeshValidator';
import { pathSweep, pathSweepParams } from './pathSweepVerb';
import { activeMesh } from './VerbCore';

/** A unit quad profile in the XY plane, and a free path above it. */
function doc(path: Vector3[] = [new Vector3(0, 0, 2), new Vector3(4, 0, 2)]): {
    ctx: MeshHostContext; mesh: HalfEdgeMesh; profileId: string; pathIds: string[];
} {
    const ctx: MeshHostContext = meshVerbContext(new HalfEdgeMesh());
    const mesh = activeMesh(ctx);
    const v0 = mesh.addVertex(new Vector3(-0.5, -0.5, 0));
    const v1 = mesh.makeEdgeVertex(v0, new Vector3(0.5, -0.5, 0)).vertex;
    const v2 = mesh.makeEdgeVertex(v1, new Vector3(0.5, 0.5, 0)).vertex;
    const v3 = mesh.makeEdgeVertex(v2, new Vector3(-0.5, 0.5, 0)).vertex;
    const face = mesh.makeFaceEdge(v3, v0).face;
    if (!face) throw new Error('no profile face');
    let at = mesh.addVertex(path[0]);
    const pathIds: string[] = [];
    for (const p of path.slice(1)) {
        const { edge, vertex } = mesh.makeEdgeVertex(at, p);
        pathIds.push(edge.id);
        at = vertex;
    }
    return { ctx, mesh, profileId: face.id, pathIds };
}

const json = (m: HalfEdgeMesh) => JSON.stringify(m.toJSON());

// The first verb in a file loads its kernel chunks (dynamic imports).
vi.setConfig({ testTimeout: 60_000 });

beforeEach(() => {
    setMeshPostconditionGate(true);
    setMeshPostconditionRefusalHandler(() => {});
});
afterEach(() => { _resetMeshPostconditionGate(); });

describe('pathSweep verb', () => {
    it("orientation 'keep' sweeps along a cubic Bézier exactly: the path on the long edges, walls paper, one undo step", async () => {
        const { ctx, mesh, profileId, pathIds } = doc([new Vector3(0, 0, 0), new Vector3(3, 1, 4)]);
        const { setEdgeCurve } = await import('../half-edge/RadialRingCore');
        const he = mesh.halfEdges.get(pathIds[0])!;
        const controls = [new Vector3(0, 0, 0), new Vector3(2, 0, 1), new Vector3(3, 2, 2), new Vector3(3, 1, 4)] as const;
        setEdgeCurve(he, { type: 'bezier-cubic', controls: [...controls] as [Vector3, Vector3, Vector3, Vector3] });
        const before = json(mesh);
        const r = await pathSweep(ctx, pathSweepParams.parse({ profileFaceId: profileId, pathEdgeIds: pathIds, orientation: 'keep' }));
        expect(r.ok).toBe(true);
        expect(validateMesh(mesh, undefined, { expectClosed: true })).toEqual([]);
        expect([...mesh.halfEdges.values()].filter((h) => h.curve.type === 'bezier-cubic').length).toBe(8);
        const { developabilityCertificate, isPaperCertificate } = await import('../analysis/DevelopabilityCertificate');
        for (const f of mesh.faces.values()) expect(isPaperCertificate(developabilityCertificate(mesh, f))).toBe(true);
        ctx.commandManager.undo();
        expect(json(mesh)).toBe(before);
    });

    it('sweeps the profile along an L-shaped path into a closed solid, in one undo step', async () => {
        const { ctx, mesh, profileId, pathIds } = doc([
            new Vector3(0, 0, 2), new Vector3(4, 0, 2), new Vector3(4, 4, 2),
        ]);
        const before = json(mesh);
        const r = await pathSweep(ctx, pathSweepParams.parse({ profileFaceId: profileId, pathEdgeIds: pathIds }));
        expect(r.ok).toBe(true);
        // The path is consumed and the sweep made faces: a closed solid.
        for (const id of pathIds) expect(mesh.halfEdges.has(id)).toBe(false);
        expect(r.created.faces.length).toBeGreaterThan(0);
        for (const id of r.created.faces) expect(mesh.faces.has(id)).toBe(true);
        expect(validateMesh(mesh, undefined, { expectClosed: true })).toEqual([]);
        expect(ctx.commandManager.getUndoStackSize()).toBe(1);
        ctx.commandManager.undo();
        expect(json(mesh)).toBe(before);
        expect(ctx.commandManager.canUndo()).toBe(false);
    });

    it('takes the path ids in any order, either half of each edge', async () => {
        const { ctx, mesh, profileId, pathIds } = doc([
            new Vector3(0, 0, 2), new Vector3(4, 0, 2), new Vector3(4, 4, 2),
        ]);
        const twins = pathIds.map((id) => mesh.halfEdges.get(id)!.twin!.id).reverse();
        const r = await pathSweep(ctx, { profileFaceId: profileId, pathEdgeIds: twins });
        expect(r.ok).toBe(true);
        expect(validateMesh(mesh, undefined, { expectClosed: true })).toEqual([]);
    });

    describe('a circle profile', () => {
        /** Swap the quad profile for a disc of radius 0.5 in z = 0. */
        const withDisc = (d: ReturnType<typeof doc>) => {
            d.mesh.deleteEntities(new Set([d.profileId]));
            return d.mesh.makeCircleEdge(new Vector3(), 0.5, new Vector3(0, 0, 1)).face!.id;
        };

        it('is swept exact round corners that leave the ground plane (rotation-minimizing frame)', async () => {
            // The fixed-up frame cannot carry the disc round
            // these corners, and the faceted sweep took straight edges only.
            const d = doc([new Vector3(0, 0, 2), new Vector3(2, 2, 4), new Vector3(4, 2, 6)]);
            const disc = withDisc(d);
            const r = await pathSweep(d.ctx, { profileFaceId: disc, pathEdgeIds: d.pathIds });
            expect(r.ok, r.error?.message).toBe(true);
            expect(validateMesh(d.mesh, undefined, { expectClosed: true })).toEqual([]);
            const kinds = r.created.faces.map((id) => d.mesh.faces.get(id)!.surface.kind);
            expect(kinds.filter((k) => k !== 'planar').length).toBeGreaterThan(0);
        });

        it('sweep.curved-profile-path: a sharp corner where the path meets an arc', async () => {
            const d = doc([new Vector3(0, 0, 2), new Vector3(4, 0, 2)]);
            const disc = withDisc(d);
            // A quarter arc in the plane x = 4, leaving the line's end at right angles.
            const end = [...d.mesh.vertices.values()].find((v) => v.position.distanceTo(new Vector3(4, 0, 2)) < 1e-9)!;
            const far = d.mesh.addVertex(new Vector3(4, 2, 4));
            const arc: ArcCurve = {
                type: 'arc', center: new Vector3(4, 0, 4), normal: new Vector3(1, 0, 0), radius: 2,
                startAngle: 0, sweepAngle: Math.PI / 2, refAxis: new Vector3(0, 0, -1),
            };
            const arcEdge = d.mesh.makeArcEdge(end, far, arc);
            const before = json(d.mesh);
            const r = await pathSweep(d.ctx, { profileFaceId: disc, pathEdgeIds: [...d.pathIds, arcEdge.id] });
            expect(r.ok).toBe(false);
            expect(r.error?.code).toBe('sweep.curved-profile-path');
            expect(r.error?.message).toMatch(/not supported yet/);
            expect(json(d.mesh)).toBe(before);
            expect(d.ctx.commandManager.canUndo()).toBe(false);
        });
    });

    describe('typed refusals leave the mesh and the undo stack alone', () => {
        const refuses = async (
            make: (d: ReturnType<typeof doc>) => { profileFaceId: string; pathEdgeIds: string[] },
            code: string,
            path?: Vector3[],
        ) => {
            const d = doc(path);
            const params = make(d);
            const before = json(d.mesh);
            const r = await pathSweep(d.ctx, params);
            expect(r.ok).toBe(false);
            expect(r.error?.code).toBe(code);
            expect(json(d.mesh)).toBe(before);
            expect(d.ctx.commandManager.canUndo()).toBe(false);
        };

        it('unknown-face', () => refuses((d) => ({ profileFaceId: 'no-such-face', pathEdgeIds: d.pathIds }), 'unknown-face'));

        it('unknown-edge', () => refuses((d) => ({ profileFaceId: d.profileId, pathEdgeIds: ['no-such-edge'] }), 'unknown-edge'));

        it('path-not-a-wire: an edge of the profile is not a path', () => refuses((d) => {
            const boundary = d.mesh.faces.get(d.profileId)!.outerLoop!.id;
            return { profileFaceId: d.profileId, pathEdgeIds: [boundary] };
        }, 'path-not-a-wire'));

        it('sweep.path-folds-back: the path turns straight back on itself', () => refuses(
            (d) => ({ profileFaceId: d.profileId, pathEdgeIds: d.pathIds }),
            'sweep.path-folds-back',
            [new Vector3(0, 0, 2), new Vector3(4, 0, 2), new Vector3(2, 0, 2)],
        ));

        // Nightly fuzz soak: a stretch exactly as long as the profile reaches
        // round the corner before it (here half the profile's width after a
        // square turn) left the faceted sweep a wall lying flat on its
        // neighbors, which only the commit's check refused, untyped.
        it('sweep.walls-fold-flat: a stretch exactly as long as the profile reaches round the corner', () => refuses(
            (d) => ({ profileFaceId: d.profileId, pathEdgeIds: d.pathIds }),
            'sweep.walls-fold-flat',
            [new Vector3(0, 0, 1), new Vector3(-1, 0, 1), new Vector3(-1, -0.5, 1)],
        ));

        // Fuzz hunt: the same stretch on a path in one plane square to the
        // profile's start: the wall inside the turn shrank to nothing (sides
        // of no length, no area) instead of folding, and only the commit's
        // check refused it, untyped.
        it('sweep.walls-fold-flat: a wall inside the turn shrunk to nothing', () => refuses(
            (d) => ({ profileFaceId: d.profileId, pathEdgeIds: d.pathIds }),
            'sweep.walls-fold-flat',
            [new Vector3(0, 0, 2), new Vector3(0, 1.5, 2), new Vector3(0.5, 1.5, 2)],
        ));

        // Fuzz hunt: the first stretch, straight down onto the profile, as
        // long as the profile reaches round the corner after it: a wall lay
        // in the start cap's plane, one side running back along another.
        it('sweep.walls-fold-flat: a first stretch as long as the profile reaches round the corner after it', () => refuses(
            (d) => ({ profileFaceId: d.profileId, pathEdgeIds: d.pathIds }),
            'sweep.walls-fold-flat',
            [new Vector3(0, 0, 1), new Vector3(0, 0, 0.5), new Vector3(0, 1, 0.5), new Vector3(0.5, 2.5, 0.5)],
        ));

        it('a first stretch a little longer than the profile reaches round the corner after it sweeps', async () => {
            const d = doc([new Vector3(0, 0, 1.25), new Vector3(0, 0, 0.5), new Vector3(0, 1, 0.5), new Vector3(0.5, 2.5, 0.5)]);
            const r = await pathSweep(d.ctx, { profileFaceId: d.profileId, pathEdgeIds: d.pathIds });
            expect(r.ok).toBe(true);
            expect(validateMesh(d.mesh, '+1')).toEqual([]);
        });

        it('a stretch a little longer than the profile reaches round the corner sweeps', async () => {
            const d = doc([new Vector3(0, 0, 1), new Vector3(-1, 0, 1), new Vector3(-1, -0.75, 1)]);
            const r = await pathSweep(d.ctx, { profileFaceId: d.profileId, pathEdgeIds: d.pathIds });
            expect(r.ok).toBe(true);
            expect(validateMesh(d.mesh, '+1')).toEqual([]);
        });

        it('path-not-open-chain: two wires that do not meet', () => refuses((d) => {
            const a = d.mesh.addVertex(new Vector3(10, 0, 2));
            const { edge } = d.mesh.makeEdgeVertex(a, new Vector3(12, 0, 2));
            return { profileFaceId: d.profileId, pathEdgeIds: [...d.pathIds, edge.id] };
        }, 'path-not-open-chain'));
    });

    it('malformed parameters fail the schema', () => {
        expect(pathSweepParams.safeParse({ profileFaceId: 'f', pathEdgeIds: [] }).success).toBe(false);
        expect(pathSweepParams.safeParse({ pathEdgeIds: ['e'] }).success).toBe(false);
    });
});
