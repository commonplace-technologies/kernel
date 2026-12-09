/**
 * Sweep on an open chain of loose edges (2026-10-25, a chain that
 * could not be finished in an earlier build): (1) in its plane, past the distance where a
 * narrow notch's copy shrinks to nothing, the vanished segments are
 * trimmed and the copy commits — the preview had already drawn it so;
 * (2) out of its plane (up Z), the chain sweeps into a wall, one face per
 * edge, joined at the corners.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import type { ArcCurve } from '../half-edge/EdgeCurve';
import { MeshHistory } from '../commands/MeshHistory';
import { validateMesh } from '../half-edge/MeshValidator';
import { edgeChainOffsetPositions } from '../half-edge/EdgeChainOffset';
import { chainLiftStep, chainOffsetStep, planChainOffset, type OffsetNotice, type OffsetStepEnv } from './OffsetCore';

/** A free chain through `pts` in z = 0; its vertices in order. */
function freeChain(mesh: HalfEdgeMesh, pts: readonly [number, number][]) {
    let v = mesh.addVertex(new Vector3(pts[0][0], pts[0][1], 0));
    const out = [v];
    for (const [x, y] of pts.slice(1)) {
        v = mesh.makeEdgeVertex(v, new Vector3(x, y, 0)).vertex;
        out.push(v);
    }
    return out;
}

function env(): { env: OffsetStepEnv; notices: OffsetNotice[]; manager: MeshHistory } {
    const manager = new MeshHistory();
    const notices: OffsetNotice[] = [];
    return {
        manager,
        notices,
        env: {
            notify: (n) => notices.push(n),
            formatDistance: (d) => d.toFixed(3),
            execute: (command) => manager.execute(command),
        },
    };
}

/** The sharp V of the reported chain: two long arms with a narrow notch between. */
const SHARP_V: [number, number][] = [[-3, 2], [0, 0], [1.5, 3], [0.4, -2], [3, -1], [3, 2]];

describe('Sweep, an open chain in its plane', () => {
    it('past the notch\'s collapse, trims it and commits the band', () => {
        const mesh = new HalfEdgeMesh();
        const vs = freeChain(mesh, SHARP_V);
        const e = env();
        const plan = planChainOffset(vs.map((v) => v.position), new Vector3(0, 0, 1), undefined, e.env)!;
        expect(plan).not.toBeNull();
        // The notch's first arm vanishes near 0.25 on this side; the
        // offset goes on past it.
        const distance = -0.5;
        // The notch's arm from (0, 0) to (1.5, 3) is gone: its two corners are one.
        const copy = edgeChainOffsetPositions(plan, distance);
        expect(copy[1].equals(copy[2])).toBe(true);
        const step = chainOffsetStep(mesh, { vertexIds: vs.map((v) => v.id), plan, distance }, e.env);
        expect(e.notices).toEqual([]);
        expect(step.committed).toBe(true);
        expect(validateMesh(mesh)).toEqual([]);
        expect(mesh.faces.size).toBe(1);
        expect(e.manager.getUndoStackSize()).toBe(1);
    });

    it('a symmetric notch fills, and the copy runs straight across it', () => {
        const mesh = new HalfEdgeMesh();
        const vs = freeChain(mesh, [[-3, 0], [0, 0], [0.5, -3], [1, 0], [4, 0]]);
        const e = env();
        const plan = planChainOffset(vs.map((v) => v.position), new Vector3(0, 0, 1), undefined, e.env)!;
        expect(plan.max).toBeNull();
        const step = chainOffsetStep(mesh, { vertexIds: vs.map((v) => v.id), plan, distance: 1 }, e.env);
        expect(e.notices).toEqual([]);
        expect(step.committed).toBe(true);
        expect(validateMesh(mesh)).toEqual([]);
        expect(mesh.findVertexAt(new Vector3(-3, 1, 0))).toBeTruthy();
        expect(mesh.findVertexAt(new Vector3(4, 1, 0))).toBeTruthy();
        expect(mesh.faces.size).toBe(1);
    });
});

describe('Sweep, an open chain up out of its plane', () => {
    it('sweeps the chain into a wall: one face per edge, joined at the corners', () => {
        const mesh = new HalfEdgeMesh();
        const vs = freeChain(mesh, SHARP_V);
        const e = env();
        const step = chainLiftStep(mesh, { vertexIds: vs.map((v) => v.id), offset: new Vector3(0, 0, 2.5) }, e.env);
        expect(e.notices).toEqual([]);
        expect(step.committed).toBe(true);
        expect(validateMesh(mesh)).toEqual([]);
        expect(mesh.faces.size).toBe(SHARP_V.length - 1);
        expect(step.made).toHaveLength(SHARP_V.length - 1);
        // 6 corners and their 6 copies; 5 edges, 5 copies, 6 verticals.
        expect(mesh.vertices.size).toBe(12);
        for (const [x, y] of SHARP_V) expect(mesh.findVertexAt(new Vector3(x, y, 2.5))).toBeTruthy();
        expect(e.manager.getUndoStackSize()).toBe(1);
    });

    it('an arc in the chain sweeps its curved wall', () => {
        // (−2, 0) → (2, 0) along the upper half circle, then a line to (2, −2).
        const mesh = new HalfEdgeMesh();
        const a = mesh.addVertex(new Vector3(2, 0, 0));
        const b = mesh.addVertex(new Vector3(-2, 0, 0));
        const arc: ArcCurve = {
            type: 'arc', center: new Vector3(), normal: new Vector3(0, 0, 1), refAxis: new Vector3(1, 0, 0),
            radius: 2, startAngle: 0, sweepAngle: Math.PI,
        };
        mesh.makeArcEdge(a, b, arc);
        const c = mesh.makeEdgeVertex(a, new Vector3(2, -2, 0)).vertex;
        const e = env();
        const step = chainLiftStep(mesh, { vertexIds: [b.id, a.id, c.id], offset: new Vector3(0, 0, 1) }, e.env);
        expect(e.notices).toEqual([]);
        expect(step.committed).toBe(true);
        expect(validateMesh(mesh)).toEqual([]);
        expect(mesh.faces.size).toBe(2);
        const raised = [...mesh.halfEdges.values()].filter((h) => h.curve.type === 'arc' && Math.abs((h.curve as ArcCurve).center.z - 1) < 1e-9);
        expect(raised.length).toBeGreaterThan(0);
    });

    it('refuses a zero height, changing nothing', () => {
        const mesh = new HalfEdgeMesh();
        const vs = freeChain(mesh, SHARP_V);
        const e = env();
        const step = chainLiftStep(mesh, { vertexIds: vs.map((v) => v.id), offset: new Vector3() }, e.env);
        expect(step.committed).toBe(false);
        expect(e.notices.map((n) => n.message)).toEqual(['The wall needs a height.']);
        expect(mesh.faces.size).toBe(0);
    });
});
