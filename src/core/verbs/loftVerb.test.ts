/**
 * Loft as a core verb: headless (Node, no store),
 * through the W13 gate, one undo step — the pairwise loft (equal and
 * unequal corner counts), the chain, and the loft along guide rails.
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
import { normalizeArcBasis, type ArcCurve } from '../half-edge/EdgeCurve';
import type { Face, Vertex } from '../half-edge/HalfEdgeMesh';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { loft, loftParams, type LoftParams } from './loftVerb';
import { activeMesh } from './VerbCore';
import { canRun } from '../kernelCanRun';

function doc(): { ctx: MeshHostContext; mesh: HalfEdgeMesh } {
    const ctx: MeshHostContext = meshVerbContext(new HalfEdgeMesh());
    return { ctx, mesh: activeMesh(ctx) };
}

/** A regular `n`-gon of circumradius `r` at (`cx`, `cy`, `z`), first corner on +x. */
function polygon(mesh: HalfEdgeMesh, n: number, cx: number, cy: number, z: number, r: number): { face: Face; corners: Vertex[] } {
    const pts = Array.from({ length: n }, (_, i) => {
        const a = (2 * Math.PI * i) / n + Math.PI / 4;
        return new Vector3(cx + r * Math.cos(a), cy + r * Math.sin(a), z);
    });
    const v0 = mesh.addVertex(pts[0]);
    let prev = v0;
    for (let i = 1; i < n; i++) prev = mesh.makeEdgeVertex(prev, pts[i]).vertex;
    const face = mesh.makeFaceEdge(prev, v0).face!;
    return { face, corners: mesh.getFaceVertices(face) };
}

/** The half circle from `a` to `b` bulging toward `w`. */
function halfCircle(a: Vector3, b: Vector3, w: Vector3): ArcCurve {
    const c = a.clone().add(b).multiplyScalar(0.5);
    const r = a.clone().sub(c).normalize();
    const bulge = w.clone().addScaledVector(r, -w.dot(r)).normalize();
    return normalizeArcBasis({ type: 'arc', center: c, normal: r.clone().cross(bulge), radius: a.distanceTo(c), startAngle: 0, sweepAngle: Math.PI, refAxis: r });
}

const json = (m: HalfEdgeMesh) => JSON.stringify(m.toJSON());
const atZ = (m: HalfEdgeMesh, z: number) => [...m.vertices.values()].filter((v) => Math.abs(v.position.z - z) < 1e-9).length;
const wires = (m: HalfEdgeMesh) => [...m.halfEdges.values()].filter((h) => !h.face && !h.twin?.face).length;

/** Run the verb; it committed one undo step, the solid is closed and valid, and undo restores the mesh. */
async function lofts(ctx: MeshHostContext, mesh: HalfEdgeMesh, params: LoftParams, faces?: number) {
    const before = json(mesh);
    const r = await loft(ctx, loftParams.parse(params));
    expect(r.error).toBeUndefined();
    expect(r.ok).toBe(true);
    if (faces !== undefined) expect(mesh.faces.size).toBe(faces);
    // The targets are consumed; both caps and every side are new faces.
    for (const id of params.targetFaceIds) expect(mesh.faces.has(id)).toBe(false);
    expect(r.created.faces.length).toBe(mesh.faces.size);
    expect(validateMesh(mesh, undefined, { expectClosed: true })).toEqual([]);
    expect(ctx.commandManager.getUndoStackSize()).toBe(1);
    ctx.commandManager.undo();
    expect(json(mesh)).toBe(before);
    expect(ctx.commandManager.canUndo()).toBe(false);
    const count = r.created.faces.length;
    ctx.commandManager.redo();
    expect(mesh.faces.size).toBe(count);
    return r;
}

// The first verb in a file loads its kernel chunks (dynamic imports).
vi.setConfig({ testTimeout: 60_000 });

beforeEach(() => {
    setMeshPostconditionGate(true);
    setMeshPostconditionRefusalHandler(() => {});
});
afterEach(() => { _resetMeshPostconditionGate(); });

describe('loft verb', () => {
    it('lofts one square to another: a box, the target consumed', async () => {
        const { ctx, mesh } = doc();
        const a = polygon(mesh, 4, 0, 0, 0, 1);
        const b = polygon(mesh, 4, 0, 0, 5, 1);
        await lofts(ctx, mesh, { sourceFaceId: a.face.id, targetFaceIds: [b.face.id] }, 6);
        expect(mesh.vertices.size).toBe(8);
        expect(Math.max(...[...mesh.vertices.values()].map((v) => v.position.z))).toBeCloseTo(5);
    });

    it('resamples unequal corner counts: a triangle to a hexagon densifies the source (S < T)', async () => {
        const { ctx, mesh } = doc();
        const a = polygon(mesh, 3, 0, 0, 0, 1);
        const b = polygon(mesh, 6, 0, 0, 4, 1);
        await lofts(ctx, mesh, { sourceFaceId: a.face.id, targetFaceIds: [b.face.id] }, 8);
        expect(atZ(mesh, 0)).toBe(6);
        expect(atZ(mesh, 4)).toBe(6);
    });

    it('resamples unequal corner counts: a hexagon to a triangle samples the target (S > T)', async () => {
        const { ctx, mesh } = doc();
        const a = polygon(mesh, 6, 0, 0, 0, 1);
        const b = polygon(mesh, 3, 0, 0, 4, 1);
        await lofts(ctx, mesh, { sourceFaceId: a.face.id, targetFaceIds: [b.face.id] }, 8);
        expect(atZ(mesh, 0)).toBe(6);
        expect(atZ(mesh, 4)).toBe(6);
    });

    it('pairs corners in the same place on each profile when the top is set off to one side (verb fuzz 2026-11-19)', async () => {
        // A narrow bottom and a wider top beside it. Nearest in world space
        // paired the bottom half a turn round the top: every side a bow tie,
        // the solid crossing itself with no word said.
        const { ctx, mesh } = doc();
        const rect = (pts: number[][]) => {
            const v0 = mesh.addVertex(new Vector3(...pts[0]));
            let prev = v0;
            for (const p of pts.slice(1)) prev = mesh.makeEdgeVertex(prev, new Vector3(...p)).vertex;
            return mesh.makeFaceEdge(prev, v0).face!;
        };
        const a = rect([[0, 0, 0], [0.5, 0, 0], [0.5, 3, 0], [0, 3, 0]]);
        const b = rect([[0.5, -1, 2], [1.5, -1, 2], [1.5, 0.5, 2], [0.5, 0.5, 2]]);
        const r = await lofts(ctx, mesh, { sourceFaceId: a.id, targetFaceIds: [b.id] }, 6);
        expect(r.notices.filter((n) => n.code.startsWith('selfCrossing'))).toEqual([]);
        // Every bottom corner joins the top corner on the same side of its center.
        for (const h of mesh.halfEdges.values()) {
            const p = h.twin!.vertex.position, q = h.vertex.position;
            if (!(p.z === 0 && q.z === 2)) continue;
            expect(Math.sign(p.x - 0.25)).toBe(Math.sign(q.x - 1));
            expect(Math.sign(p.y - 1.5)).toBe(Math.sign(q.y + 0.25));
        }
        // The prismatoid: h/6 (A0 + 4 Am + A1) = 2/6 (1.5 + 4 * 0.75 * 2.25 + 1.5).
        expect(computeSignedVolume(mesh)).toBeCloseTo(3.25, 9);
    });

    it('corners paired half a turn round: kept, and it says the surface crosses itself', async () => {
        const { ctx, mesh } = doc();
        const a = polygon(mesh, 4, 0, 0, 0, 1);
        // Smaller and set off, so each side is a lopsided bow tie (an even
        // one has no area and the loft refuses it) and they do not all
        // pinch through one point.
        const b = polygon(mesh, 4, 0.3, 0.2, 5, 0.5);
        const r = await loft(ctx, loftParams.parse({
            sourceFaceId: a.face.id, targetFaceIds: [b.face.id],
            sourceCornerId: a.corners[0].id, targetCornerId: b.corners[2].id,
        }));
        expect(r.error).toBeUndefined();
        expect(r.notices.some((n) => n.level === 'warning' && n.code === 'selfCrossing.rulings')).toBe(true);
    });

    it('a target corner fixes the correspondence (a quarter turn twists every side)', async () => {
        const { ctx, mesh } = doc();
        const a = polygon(mesh, 4, 0, 0, 0, 1);
        const b = polygon(mesh, 4, 0, 0, 5, 1);
        await lofts(ctx, mesh, {
            sourceFaceId: a.face.id, targetFaceIds: [b.face.id],
            sourceCornerId: a.corners[0].id, targetCornerId: b.corners[1].id,
        }, 6);
        // Each corner of the source now joins the target corner a quarter turn on: no vertical edge.
        const vertical = [...mesh.halfEdges.values()].filter((h) => {
            const p = h.twin!.vertex.position, q = h.vertex.position;
            return Math.abs(p.z - q.z) > 1 && Math.hypot(p.x - q.x, p.y - q.y) < 1e-9;
        });
        expect(vertical.length).toBe(0);
    });

    it('lofts through a chain of three profiles: one solid, no membranes, both targets consumed', async () => {
        const { ctx, mesh } = doc();
        const a = polygon(mesh, 4, 0, 0, 0, 1);
        const b = polygon(mesh, 4, 0, 0, 3, 1.5);
        const c = polygon(mesh, 4, 0, 0, 6, 1);
        await lofts(ctx, mesh, { sourceFaceId: a.face.id, targetFaceIds: [b.face.id, c.face.id] }, 10);
        expect(mesh.vertices.size).toBe(12);
    });

    it('lofts along a guide rail: the rail is consumed and recorded', async () => {
        const { ctx, mesh } = doc();
        const a = polygon(mesh, 4, -3, 0, 0, 1);
        const b = polygon(mesh, 4, 3, 0, 5, 1);
        const arc = halfCircle(a.corners[0].position, b.corners[0].position, new Vector3(0, -1, 0));
        const rail = mesh.makeArcEdge(a.corners[0], b.corners[0], arc, true);
        const r = await lofts(ctx, mesh, { sourceFaceId: a.face.id, targetFaceIds: [b.face.id], railEdgeIds: [rail.id] });
        expect(wires(mesh)).toBe(0);
        expect(mesh.records.loftRails.size).toBe(1);
        expect(r.notices.some((n) => n.code === 'loft.rail-faceted')).toBe(false);
    });

    describe('typed refusals leave the mesh and the undo stack alone', () => {
        const refuses = async (make: (mesh: HalfEdgeMesh) => LoftParams, code: string) => {
            const { ctx, mesh } = doc();
            const params = make(mesh);
            const before = json(mesh);
            const r = await loft(ctx, params);
            expect(r.ok).toBe(false);
            expect(r.error?.code).toBe(code);
            expect(json(mesh)).toBe(before);
            expect(ctx.commandManager.canUndo()).toBe(false);
            return r;
        };

        it('unknown-face', () => refuses((mesh) => {
            const a = polygon(mesh, 4, 0, 0, 0, 1);
            return { sourceFaceId: a.face.id, targetFaceIds: ['no-such-face'] };
        }, 'unknown-face'));

        it('same-face', () => refuses((mesh) => {
            const a = polygon(mesh, 4, 0, 0, 0, 1);
            return { sourceFaceId: a.face.id, targetFaceIds: [a.face.id] };
        }, 'same-face'));

        it('chain-unequal-counts', () => refuses((mesh) => {
            const a = polygon(mesh, 4, 0, 0, 0, 1);
            const b = polygon(mesh, 4, 0, 0, 3, 1);
            const c = polygon(mesh, 3, 0, 0, 6, 1);
            return { sourceFaceId: a.face.id, targetFaceIds: [b.face.id, c.face.id] };
        }, 'chain-unequal-counts'));

        it('rail-not-a-wire: an edge of a profile', () => refuses((mesh) => {
            const a = polygon(mesh, 4, 0, 0, 0, 1);
            const b = polygon(mesh, 4, 0, 0, 5, 1);
            return { sourceFaceId: a.face.id, targetFaceIds: [b.face.id], railEdgeIds: [mesh.getFaceHalfEdges(a.face, 'outer')[0].id] };
        }, 'rail-not-a-wire'));

        it('rail-misses-profile: a loose edge that does not reach the target', () => refuses((mesh) => {
            const a = polygon(mesh, 4, 0, 0, 0, 1);
            const b = polygon(mesh, 4, 0, 0, 5, 1);
            const stray = mesh.makeEdgeVertex(a.corners[0], new Vector3(9, 9, 2));
            return { sourceFaceId: a.face.id, targetFaceIds: [b.face.id], railEdgeIds: [stray.edge.id] };
        }, 'rail-misses-profile'));

        it('not-in-operand: a corner of the source given as the target\'s', () => refuses((mesh) => {
            const a = polygon(mesh, 4, 0, 0, 0, 1);
            const b = polygon(mesh, 4, 0, 0, 5, 1);
            return { sourceFaceId: a.face.id, targetFaceIds: [b.face.id], targetCornerId: a.corners[0].id };
        }, 'not-in-operand'));

        it('unknown-corner', () => refuses((mesh) => {
            const a = polygon(mesh, 4, 0, 0, 0, 1);
            const b = polygon(mesh, 4, 0, 0, 5, 1);
            return { sourceFaceId: a.face.id, targetFaceIds: [b.face.id], targetCornerId: 'no-such-vertex' };
        }, 'unknown-corner'));

        it('canRun refuses a corner outside its profile as the loft does: not-in-operand', async () => {
            const { ctx, mesh } = doc();
            const a = polygon(mesh, 4, 0, 0, 0, 1);
            const b = polygon(mesh, 4, 0, 0, 5, 1);
            const asked = await canRun(ctx, 'loft', { sourceFaceId: a.face.id, targetFaceIds: [b.face.id], targetCornerId: a.corners[0].id });
            expect(asked.ok ? 'ok' : asked.error.code).toBe('not-in-operand');
        });

        it('uncorrespondable-profiles: a source corner spacing the target cannot resolve', async () => {
            const r = await refuses((mesh) => {
                const pts = [[0, 0], [6, 0], [6, 5e-6], [3, 1], [0, 1]].map(([x, y]) => new Vector3(x, y, 0));
                const v0 = mesh.addVertex(pts[0]);
                let prev = v0;
                for (let i = 1; i < pts.length; i++) prev = mesh.makeEdgeVertex(prev, pts[i]).vertex;
                const source = mesh.makeFaceEdge(prev, v0).face!;
                const target = polygon(mesh, 4, 20, 0, 5, 0.35);
                return { sourceFaceId: source.id, targetFaceIds: [target.face.id] };
            }, 'uncorrespondable-profiles');
            expect(r.error?.message).toMatch(/fall on the same point of the target/);
        });
    });

    it('malformed parameters fail the schema', () => {
        expect(loftParams.safeParse({ sourceFaceId: 'f', targetFaceIds: [] }).success).toBe(false);
        expect(loftParams.safeParse({ targetFaceIds: ['g'] }).success).toBe(false);
        expect(loftParams.safeParse({ sourceFaceId: 'f', targetFaceIds: ['g'], railEdgeIds: [''] }).success).toBe(false);
    });
});
