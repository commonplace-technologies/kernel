/**
 * ADR-100 amendment A5 — a twisted `ruled-chain` face as a Boolean
 * operand: cut into its bilinear strips (`RuledChainStrips.ts`), it is
 * read exactly by the exact engine. Before, every Boolean on such a face
 * was refused (`ruled-chain-unsupported`). And the rulings of a face that
 * is not convex stay inside it (`RuledChain.planRuledChain`): an L's
 * least-twisted pair swept its rulings across the notch.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { addCuboidShell, closeBottomFromNullFaceLoop } from './CuboidBuilder';
import { validateMesh } from './MeshValidator';
import { resolveMoveBend } from './BendResolve';
import { applyBendTopology } from '../verbs/VertexPlacement';
import { chainPoint, ruledChainRails } from './RuledChain';
import { ruledChainStrips } from './RuledChainStrips';
import { loadExactBooleanEngine, meshDifference, meshUnion } from '../bsp/MeshBoolean';
import { computeFaceFlux } from './FaceArea';

/** An L-shaped prism, its top's outer corner (3, 0, 1) lifted by `lift`. */
function twistedL(lift = 0.5): { m: HalfEdgeMesh; top: Face } {
    const m = new HalfEdgeMesh();
    const pts = [[0, 0], [3, 0], [3, 1], [1, 1], [1, 3], [0, 3]];
    const vs = [m.addVertex(new Vector3(pts[0][0], pts[0][1], 0))];
    for (let i = 1; i < pts.length; i++) vs.push(m.makeEdgeVertex(vs[i - 1], new Vector3(pts[i][0], pts[i][1], 0)).vertex);
    m.makeFaceEdge(vs[vs.length - 1], vs[0]);
    const base = [...m.faces.values()][0];
    const open = base.outerLoop!.twin!;
    m.extrudeFace(base, 1);
    closeBottomFromNullFaceLoop(m, open);
    const c = [...m.vertices.values()].find((v) => v.position.distanceTo(new Vector3(3, 0, 1)) < 1e-12)!;
    const d = new Vector3(0, 0, lift);
    const r = resolveMoveBend(m, [c.id], d, { mode: 'twist' });
    if (r.kind !== 'translate') throw new Error(`expected a twist, got ${r.kind}`);
    applyBendTopology(m, r);
    c.position.add(d);
    const top = [...m.faces.values()].find((f) => f.surface.kind === 'ruled-chain');
    if (!top) throw new Error('no ruled-chain top');
    return { m, top };
}

const inL = (x: number, y: number) => x >= -1e-9 && y >= -1e-9 && x <= 3 + 1e-9 && y <= 3 + 1e-9 && (x <= 1 + 1e-9 || y <= 1 + 1e-9);

function volume(m: HalfEdgeMesh): number {
    let v = 0;
    const o = new Vector3();
    for (const f of m.faces.values()) if (f.outerLoop) v += computeFaceFlux(m, f, o);
    return v / 3;
}

function box(min: [number, number, number], max: [number, number, number]): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    addCuboidShell(m, { min: new Vector3(...min), max: new Vector3(...max) });
    return m;
}

beforeAll(async () => { await loadExactBooleanEngine(); });

describe('a twisted L-shaped face', () => {
    it('is ruled inside its outline: every ruling of the surface lies over the L', () => {
        const { m, top } = twistedL();
        if (top.surface.kind !== 'ruled-chain') throw new Error('not ruled');
        const r = ruledChainRails(m, top, top.surface)!;
        for (let k = 1; k < 40; k++) {
            const u = k / 40;
            const p = chainPoint(r.a, r.ta, u), q = chainPoint(r.b, r.tb, u);
            for (const t of [0.1, 0.3, 0.5, 0.7, 0.9]) {
                const x = p.clone().lerp(q, t);
                expect(inL(x.x, x.y)).toBe(true);
            }
        }
    });

    it('cut into strips: ruled quads, each its strip of the surface, joined by soft rulings, the solid closed', () => {
        const { m, top } = twistedL();
        if (top.surface.kind !== 'ruled-chain') throw new Error('not ruled');
        const r = ruledChainRails(m, top, top.surface)!;
        const strips = ruledChainStrips(m)!;
        expect(strips).not.toBeNull();
        expect(m.faces.get(top.id)!.surface.kind).toBe('ruled-chain'); // the operand is not touched
        expect([...strips.faces.values()].some((f) => f.surface.kind === 'ruled-chain')).toBe(false);
        expect(validateMesh(strips, '+1', { expectClosed: true })).toEqual([]);
        const soft = [...strips.halfEdges.values()].filter((h) => h.isSoft);
        expect(soft.length).toBe(2 * (new Set([...r.ta, ...r.tb]).size - 2));
        // Every point of the surface is on a strip's own bilinear patch: the
        // strip whose corners bracket u.
        const quads = [...strips.faces.values()].filter((f) => strips.getFaceVertices(f).every((v) => v.position.z > 1 - 1e-9));
        for (let k = 1; k < 20; k++) {
            const u = k / 20;
            const p = chainPoint(r.a, r.ta, u).lerp(chainPoint(r.b, r.tb, u), 0.5);
            const near = quads.some((f) => {
                const [c0, c1, c2, c3] = strips.getFaceVertices(f).map((v) => v.position);
                // Coarse inverse: sample the strip's patch.
                for (let i = 0; i <= 50; i++) for (let j = 0; j <= 50; j++) {
                    const x = c0.clone().lerp(c1, i / 50).lerp(c3.clone().lerp(c2, i / 50), j / 50);
                    if (x.distanceTo(p) < 0.03) return true;
                }
                return false;
            });
            expect(near).toBe(true);
        }
        expect(volume(strips)).toBeCloseTo(volume(m), 2);
    });

    it('takes an exact Boolean: a hole through its twisted part, and a box joined through it', () => {
        for (const [op, other, delta] of [
            [meshDifference, box([2.2, 0.2, -1], [2.6, 0.6, 3]), -1],
            [meshUnion, box([1.5, 0.2, 0.5], [2, 0.7, 3]), 1],
        ] as const) {
            const { m } = twistedL();
            const r = op(m, other, { exactFirst: true });
            expect(r.ok).toBe(true);
            if (!r.ok) continue;
            expect(r.engine?.used).toBe('exact');
            expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
            expect(Math.sign(volume(r.mesh) - volume(m))).toBe(delta);
            expect([...r.mesh.halfEdges.values()].some((h) => h.isSoft)).toBe(true);
        }
    });

    it('a flat ruled-chain face and a mesh with none are left to the engines as they are', () => {
        expect(ruledChainStrips(box([0, 0, 0], [1, 1, 1]))).toBeNull();
    });
});
