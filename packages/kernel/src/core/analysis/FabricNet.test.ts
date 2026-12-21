/**
 * The net route (`FabricNet.ts`): a woven fabric laid as a Chebyshev net,
 * cut on the straight grain, split where it would lock.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector2, Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { makeQuadRuledSurface } from '../half-edge/FaceSurface';
import { loadHostPatchImpl } from '../half-edge/HostPatchCore';
import { materialRoutes, type MaterialSpec } from './Material';
import { chebyshevNode, fabricNet, type FabricNet } from './FabricNet';
import { isRefusal, type FabricationRefusal } from './FabricationRefusal';

beforeAll(async () => { await loadHostPatchImpl(); });

function quad(L: number, h: number): Face {
    const mesh = new HalfEdgeMesh();
    const c = [new Vector3(0, 0, 0), new Vector3(L, 0, 0), new Vector3(L, L, h), new Vector3(0, L, 0)];
    const v1 = mesh.addVertex(c[0]);
    const { vertex: v2 } = mesh.makeEdgeVertex(v1, c[1]);
    const { vertex: v3 } = mesh.makeEdgeVertex(v2, c[2]);
    const { vertex: v4 } = mesh.makeEdgeVertex(v3, c[3]);
    mesh.makeFaceEdge(v4, v1);
    const face = [...mesh.faces.values()][0];
    face.surface = makeQuadRuledSurface(mesh.getFaceHalfEdges(face));
    return face;
}

const cloth = (maxShear: number): MaterialSpec => ({
    id: 'test-cloth', name: 'Test cloth', direction: 'warp',
    stretch: { along: { tension: 0.01, compression: 0.01 }, across: { tension: 0.01, compression: 0.01 } },
    bias: { maxShearDegrees: maxShear * 180 / Math.PI }, fiberStrain: 0,
    seams: [{ type: 'sewn', allowance: 0.015 }],
    stock: { form: 'roll', width: 1.5 },
    thickness: 0.0005, kerf: 0,
});

const net = (r: FabricNet | FabricationRefusal): FabricNet => {
    if (isRefusal(r)) throw new Error(r.message);
    return r;
};

function area(loop: readonly Vector2[]): number {
    let a = 0;
    for (let i = 0; i < loop.length; i++) { const p = loop[i], q = loop[(i + 1) % loop.length]; a += p.x * q.y - q.x * p.y; }
    return a / 2;
}

describe('chebyshevNode', () => {
    it('on a plane, completes the square', () => {
        const S = (a: number, b: number) => new Vector3(a, b, 0);
        const r = chebyshevNode(S, new Vector3(1, 0, 0), new Vector3(0, 1, 0), 1, new Vector2(0.9, 1.1))!;
        expect(r.at.distanceTo(new Vector3(1, 1, 0))).toBeLessThan(1e-9);
    });
});

describe('fabricNet', () => {
    it('a cloth with a bias limit and inextensible yarns takes the net route', () => {
        expect(materialRoutes(cloth(0.5))[0]).toBe('net');
    });

    it('a flat square: one panel, square to the grain, no shear', () => {
        const r = net(fabricNet(quad(1, 0), cloth(0.3), { markSpacing: 0.1 }));
        expect(r.panels).toHaveLength(1);
        const p = r.panels[0];
        expect(p.maxShear).toBeLessThan(1e-6);
        expect(area(p.outline)).toBeCloseTo(1, 3);
        expect(p.laths.warp.length).toBeGreaterThan(10);
        expect(r.withinLimits).toBe(true);
    });

    it('a twisted quad: the yarns shear, and the flat cloth covers at least the surface', () => {
        const r = net(fabricNet(quad(1, 0.5), cloth(0.6), { markSpacing: 0.1 }));
        const shear = Math.max(...r.panels.map((p) => p.maxShear));
        expect(shear).toBeGreaterThan(0.05);
        expect(r.withinLimits).toBe(true);
        // A rhombus of side h covers h² cos γ: the square grid is never smaller than the surface.
        const flat = r.panels.reduce((a, p) => a + area(p.outline), 0);
        expect(flat).toBeGreaterThan(1.0);
    });

    it('a tighter bias limit needs more panels', () => {
        const face = quad(1, 0.5);
        const loose = net(fabricNet(face, cloth(0.6), { markSpacing: 0.1 }));
        const tight = net(fabricNet(face, cloth(0.05), { markSpacing: 0.1 }));
        expect(tight.panels.length).toBeGreaterThan(loose.panels.length);
        for (const p of tight.panels) expect(p.shearUse).toBeLessThanOrEqual(1);
        expect(tight.withinLimits).toBe(true);
        // Neighboring panels share their seam key and match-mark count.
        for (let k = 1; k < tight.panels.length; k++) {
            const key = `gore:${face.id}:${k}`;
            const a = tight.panels[k - 1].seams.runs.find((x) => x.key === key)!;
            const b = tight.panels[k].seams.runs.find((x) => x.key === key)!;
            expect(a.marks.length).toBe(b.marks.length);
        }
    });

    it('a material without a bias limit is refused', () => {
        const sheet: MaterialSpec = { ...cloth(0.5), bias: undefined };
        expect(fabricNet(quad(1, 0.5), sheet, { markSpacing: 0.1 })).toMatchObject({ code: 'no-bias-limit', message: expect.stringMatching(/no bias limit/) });
    });
});
