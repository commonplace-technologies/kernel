/**
 * ADR-125 D7 — the late Gothic corner through the Fillet verb: a round
 * on an edge whose corner already has a round runs on until it meets it,
 * and the joint is the crease where their surfaces cross. Each corner of
 * the rounded-corners options page (2026-12-09), in each order: every
 * point of every face lies on a plane of the block or on one of the
 * rounds' cylinders, the validator is clean, and one undo restores the
 * block. Refusals leave the mesh as it was.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Vector3 } from 'three';
import { meshVerbContext, type MeshHostContext } from '../commands/MeshHistory';
import { _resetMeshPostconditionGate, setMeshPostconditionGate, setMeshPostconditionRefusalHandler } from '../commands/MeshPostconditionGate';
import { addPolygonPrismShell } from '../half-edge/CuboidBuilder';
import { HalfEdgeMesh, type HalfEdge } from '../half-edge/HalfEdgeMesh';
import { kernelQuery } from '../half-edge/KernelQuery';
import { validateMesh } from '../half-edge/MeshValidator';
import { meshUnion, loadExactBooleanEngine } from '../bsp/MeshBoolean';
import { computeMassProperties } from '../half-edge/MassProperties';
import { filletSolidEdgeParams, filletSolidEdgeVerb } from './filletSolidEdgeVerb';
import { activeMesh } from './VerbCore';

vi.setConfig({ testTimeout: 120_000 });
beforeEach(() => {
    setMeshPostconditionGate(true);
    setMeshPostconditionRefusalHandler(() => {});
});
afterEach(() => { _resetMeshPostconditionGate(); });

type V = [number, number, number];
const vec = (p: V) => new Vector3(...p);

/** A prism over a convex plan, `h` high. */
function block(plan: V[], h: number): { ctx: MeshHostContext; mesh: HalfEdgeMesh } {
    const ctx: MeshHostContext = meshVerbContext(new HalfEdgeMesh());
    const mesh = activeMesh(ctx);
    addPolygonPrismShell(mesh, plan.map(vec), h);
    return { ctx, mesh };
}

/** A round as the test reads it: a point on the sharp edge's line, its direction, the in-face directions away from it. */
interface Round { p: V; d: V; u1: V; u2: V; r: number }

/** The round's cylinder axis: on the faces' bisector, `r / sin(α/2)` from the edge. */
function axisOf(e: Round): { point: Vector3; dir: Vector3; r: number } {
    const u1 = vec(e.u1).normalize(), u2 = vec(e.u2).normalize();
    const alpha = Math.acos(u1.dot(u2));
    const bis = u1.clone().add(u2).normalize();
    return { point: vec(e.p).addScaledVector(bis, e.r / Math.sin(alpha / 2)), dir: vec(e.d).normalize(), r: e.r };
}

/** The straight edge of the mesh on the round's line (what is left of the sharp edge). */
function edgeOn(mesh: HalfEdgeMesh, e: Round): HalfEdge {
    const p = vec(e.p), d = vec(e.d).normalize();
    const on = (q: Vector3) => { const v = q.clone().sub(p); return v.addScaledVector(d, -v.dot(d)).length() < 1e-9; };
    for (const h of mesh.halfEdges.values()) {
        if (h.face && h.twin?.face && h.curve.type === 'line' && on(h.vertex.position) && on(h.twin.vertex.position)) return h;
    }
    throw new Error('no edge on the round\'s line');
}

/**
 * Every face's surface (sampled on an 11 × 11 grid of its domain) lies on
 * a plane of the block or on one of the rounds' cylinders: the worst
 * distance, over the faces, to the nearest candidate.
 */
function onSurfaces(mesh: HalfEdgeMesh, planes: { n: Vector3; c: number }[], cylinders: ReturnType<typeof axisOf>[]): number {
    const q = kernelQuery(mesh)!;
    const offPlane = (p: Vector3, k: { n: Vector3; c: number }) => Math.abs(k.n.dot(p) - k.c);
    const offCylinder = (p: Vector3, c: ReturnType<typeof axisOf>) => {
        const v = p.clone().sub(c.point);
        return Math.abs(v.addScaledVector(c.dir, -v.dot(c.dir)).length() - c.r);
    };
    let worst = 0;
    for (const id of q.faceIds()) {
        const dom = q.faceDomain(id);
        if (!dom) return Infinity;
        const pts: Vector3[] = [];
        for (let i = 0; i <= 10; i++) {
            for (let j = 0; j <= 10; j++) {
                const p = q.facePointAt(id, dom.u[0] + (dom.u[1] - dom.u[0]) * i / 10, dom.v[0] + (dom.v[1] - dom.v[0]) * j / 10);
                if (!p) return Infinity;
                pts.push(new Vector3(p[0], p[1], p[2]));
            }
        }
        let best = Infinity;
        for (const k of planes) best = Math.min(best, Math.max(...pts.map((p) => offPlane(p, k))));
        for (const c of cylinders) best = Math.min(best, Math.max(...pts.map((p) => offCylinder(p, c))));
        worst = Math.max(worst, best);
    }
    return worst;
}

const planesOfBlock = (plan: V[], h: number): { n: Vector3; c: number }[] => {
    const out = [{ n: new Vector3(0, 0, 1), c: 0 }, { n: new Vector3(0, 0, 1), c: h }];
    for (let i = 0; i < plan.length; i++) {
        const a = vec(plan[i]), b = vec(plan[(i + 1) % plan.length]);
        const n = new Vector3(b.y - a.y, a.x - b.x, 0).normalize();
        out.push({ n, c: n.dot(a) });
    }
    return out;
};

async function roundAll(ctx: MeshHostContext, mesh: HalfEdgeMesh, rounds: Round[]): Promise<void> {
    for (const e of rounds) {
        const r = await filletSolidEdgeVerb(ctx, filletSolidEdgeParams.parse({ kind: 'edge', edgeId: edgeOn(mesh, e).id, radius: e.r }));
        expect(r.ok, r.error?.message).toBe(true);
    }
}

// A 3 × 2 × 1.5 box; the corner rounded is (3, 0, 1.5).
const BOX: V[] = [[0, 0, 0], [3, 0, 0], [3, 2, 0], [0, 2, 0]];
const top = (r: number): Round => ({ p: [3, 0, 1.5], d: [1, 0, 0], u1: [0, 1, 0], u2: [0, 0, -1], r });
const side = (r: number): Round => ({ p: [3, 0, 1.5], d: [0, 1, 0], u1: [-1, 0, 0], u2: [0, 0, -1], r });
const upright = (r: number): Round => ({ p: [3, 0, 0], d: [0, 0, 1], u1: [-1, 0, 0], u2: [0, 1, 0], r });

describe('ADR-125 D7: Fillet creases a round into the rounds at its corner', () => {
    beforeEach(async () => { await loadExactBooleanEngine(); });

    it.each([
        ['top edge, then the upright edge it meets', [top(0.4), upright(0.4)]],
        ['upright edge, then the top edge', [upright(0.4), top(0.4)]],
        ['two top edges (the rim miter)', [top(0.4), side(0.4)]],
        ['all three edges, top edges first', [top(0.4), side(0.4), upright(0.4)]],
        ['all three edges, upright first', [upright(0.4), top(0.4), side(0.4)]],
        ['a big upright round, then small top rounds', [upright(0.7), top(0.15), side(0.15)]],
        ['a small upright round, then big top rounds', [upright(0.2), top(0.6), side(0.6)]],
        ['unequal top and upright', [top(0.25), upright(0.6)]],
    ] as const)('%s: every face on its plane or cylinder, valid, one undo each', async (_name, rounds) => {
        const { ctx, mesh } = block(BOX, 1.5);
        const before = JSON.stringify(mesh.toJSON());
        const volume0 = computeMassProperties(mesh).volume!;
        await roundAll(ctx, mesh, [...rounds]);
        expect(validateMesh(mesh, undefined, { expectClosed: true })).toEqual([]);
        expect(onSurfaces(mesh, planesOfBlock(BOX, 1.5), rounds.map(axisOf))).toBeLessThan(1e-9);
        expect(computeMassProperties(mesh).volume!).toBeLessThan(volume0);
        // A crease face for each round: no facets.
        expect(mesh.faces.size).toBeLessThanOrEqual(6 + rounds.length);
        for (let i = 0; i < rounds.length; i++) ctx.commandManager.undo();
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
    });

    // A block whose plan is a parallelogram: a 60° corner at the origin, a 120° one at (3, 0).
    const k = Math.sqrt(3);
    const PARA: V[] = [[0, 0, 0], [3, 0, 0], [4, k, 0], [1, k, 0]];
    it.each([
        ['60° corner', [
            { p: [0, 0, 0], d: [0, 0, 1], u1: [1, 0, 0], u2: [0.5, k / 2, 0], r: 0.3 },
            { p: [0, 0, 1.5], d: [1, 0, 0], u1: [0, 1, 0], u2: [0, 0, -1], r: 0.3 },
            { p: [0, 0, 1.5], d: [0.5, k / 2, 0], u1: [k / 2, -0.5, 0], u2: [0, 0, -1], r: 0.3 },
        ]],
        ['120° corner', [
            { p: [3, 0, 1.5], d: [1, 0, 0], u1: [0, 1, 0], u2: [0, 0, -1], r: 0.3 },
            { p: [3, 0, 1.5], d: [0.5, k / 2, 0], u1: [-k / 2, 0.5, 0], u2: [0, 0, -1], r: 0.3 },
            { p: [3, 0, 0], d: [0, 0, 1], u1: [-1, 0, 0], u2: [0.5, k / 2, 0], r: 0.3 },
        ]],
    ] as [string, Round[]][])('%s: every face on its plane or cylinder, valid', async (_name, rounds) => {
        const { ctx, mesh } = block(PARA, 1.5);
        await roundAll(ctx, mesh, rounds);
        expect(validateMesh(mesh, undefined, { expectClosed: true })).toEqual([]);
        expect(onSurfaces(mesh, planesOfBlock(PARA, 1.5), rounds.map(axisOf))).toBeLessThan(1e-9);
    });

    it('refuses a top edge running into an inside round, and leaves the block as it was', async () => {
        const { ctx, mesh } = block([[0, 0, 0], [3, 0, 0], [3, 1.5, 0], [0, 1.5, 0]], 1.2);
        const leg = new HalfEdgeMesh();
        addPolygonPrismShell(leg, ([[0, 1.5, 0], [1.5, 1.5, 0], [1.5, 3, 0], [0, 3, 0]] as V[]).map(vec), 1.2);
        const united = meshUnion(mesh, leg, { exactFirst: true, exactOnly: true });
        expect(united.ok).toBe(true);
        if (!united.ok) return;
        mesh.fromJSON(united.mesh.toJSON());
        await roundAll(ctx, mesh, [{ p: [1.5, 1.5, 0], d: [0, 0, 1], u1: [1, 0, 0], u2: [0, 1, 0], r: 0.4 }]);
        const before = JSON.stringify(mesh.toJSON());
        const into = edgeOn(mesh, { p: [3, 1.5, 1.2], d: [1, 0, 0], u1: [0, -1, 0], u2: [0, 0, -1], r: 0.2 });
        const r = await filletSolidEdgeVerb(ctx, filletSolidEdgeParams.parse({ kind: 'edge', edgeId: into.id, radius: 0.2 }));
        expect(r.ok).toBe(false);
        expect(r.error?.code).toBe('vertex-blend');
        expect(r.error?.message).toMatch(/past its corner/);
        expect(r.error?.message).not.toMatch(/vertex blend/);
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
    });

    it('refuses cleanly, never with facets, where the exact Boolean cannot cut the crease', async () => {
        // Two small top rounds, then a big upright one (the other order works).
        const { ctx, mesh } = block(BOX, 1.5);
        await roundAll(ctx, mesh, [top(0.15), side(0.15)]);
        const before = JSON.stringify(mesh.toJSON());
        const e = upright(0.7);
        const r = await filletSolidEdgeVerb(ctx, filletSolidEdgeParams.parse({ kind: 'edge', edgeId: edgeOn(mesh, e).id, radius: e.r }));
        if (r.ok) {
            // Once the exact Boolean takes it, the result must be exact too.
            expect(onSurfaces(mesh, planesOfBlock(BOX, 1.5), [top(0.15), side(0.15), e].map(axisOf))).toBeLessThan(1e-9);
            return;
        }
        expect(r.error?.code).toBe('vertex-blend');
        expect(r.error?.message).toMatch(/another order/);
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
    });
});
