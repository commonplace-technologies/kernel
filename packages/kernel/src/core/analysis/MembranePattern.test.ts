/**
 * The membrane route (`MembranePattern.ts`): roll-width panels, laid flat,
 * compensated, checked for compression once installed.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { makeQuadRuledSurface } from '../half-edge/FaceSurface';
import { loadHostPatchImpl } from '../half-edge/HostPatchCore';
import type { MaterialSpec } from './Material';
import { materialRoutes } from './Material';
import { membranePattern, type MembranePattern } from './MembranePattern';
import { bandSurfaceMap } from './StripSplit';
import { isRefusal, type FabricationRefusal } from './FabricationRefusal';

beforeAll(async () => { await loadHostPatchImpl(); });

function hypar(L: number, h: number): Face {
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

const membrane = (compensation: number, decompensate = false, rollWidth = 1.2): MaterialSpec => ({
    id: 'test-membrane', name: 'Test membrane', direction: 'warp',
    stretch: { along: { tension: 0.04, compression: 0 }, across: { tension: 0.04, compression: 0 } },
    compensation: { along: compensation, across: compensation, decompensateFixedEdges: decompensate },
    seams: [{ type: 'welded', allowance: 0.04 }],
    stock: { form: 'roll', width: rollWidth },
    thickness: 0.0008, kerf: 0,
});

const pattern = (r: MembranePattern | FabricationRefusal): MembranePattern => {
    if (isRefusal(r)) throw new Error(r.message);
    return r;
};

describe('membranePattern', () => {
    it('a membrane material takes the membrane route', () => {
        expect(materialRoutes(membrane(0.01))).toEqual(['membrane']);
    });

    it('cuts roll-width panels that cover the face edge to edge and fit the roll', () => {
        const face = hypar(3, 1);
        const r = pattern(membranePattern(face, membrane(0.01), { markSpacing: 0.5 }));
        expect(r.panels.length).toBeGreaterThanOrEqual(3);
        expect(r.panels[0].a0).toBe(0);
        expect(r.panels.at(-1)!.a1).toBe(1);
        for (let k = 1; k < r.panels.length; k++) expect(r.panels[k].a0).toBe(r.panels[k - 1].a1);
        for (const p of r.panels) {
            expect(p.fitsRoll).toBe(true);
            expect(p.size.across).toBeLessThanOrEqual(1.2);
            expect(p.seams.cutPathSimple).toBe(true);
        }
        expect(r.yield).toBeGreaterThan(0.5);
        expect(r.yield).toBeLessThanOrEqual(1);
    });

    it('neighboring panels share their seam key and match-mark count', () => {
        const face = hypar(3, 1);
        const r = pattern(membranePattern(face, membrane(0.01), { markSpacing: 0.5 }));
        for (let k = 1; k < r.panels.length; k++) {
            const key = `gore:${face.id}:${k}`;
            const a = r.panels[k - 1].seams.runs.find((x) => x.key === key)!;
            const b = r.panels[k].seams.runs.find((x) => x.key === key)!;
            expect(a.marks.length).toBe(b.marks.length);
        }
    });

    it('compensated, a panel is in tension everywhere; uncompensated, the flattening leaves it in compression', () => {
        const face = hypar(3, 1);
        const tight = pattern(membranePattern(face, membrane(0.02), { markSpacing: 0.5 }));
        for (const p of tight.panels) {
            expect(p.compressed).toBe(0);
            expect(p.installed.extreme.along).toBeGreaterThan(0.015);
        }
        expect(tight.withinLimits).toBe(true);
        const slack = pattern(membranePattern(face, membrane(0), { markSpacing: 0.5 }));
        expect(slack.panels.some((p) => p.compressed > 0)).toBe(true);
        expect(slack.withinLimits).toBe(false);
    });

    it('decompensated, a panel keeps its true width at the face\'s edges', () => {
        const face = hypar(3, 1);
        const c = 0.02;
        const ratio = (r: MembranePattern) => {
            const p = r.panels[1];
            const S = bandSurfaceMap(face, r.ruling)!;
            // The panel's end (t = 0): the first point of each long side.
            const flat = p.outline[0].distanceTo(p.outline[p.outline.length - 1]);
            return flat / S(p.a0, 0).distanceTo(S(p.a1, 0));
        };
        const fixed = ratio(pattern(membranePattern(face, membrane(c, true), { markSpacing: 0.5 })));
        const free = ratio(pattern(membranePattern(face, membrane(c, false), { markSpacing: 0.5 })));
        expect(Math.abs(fixed - 1)).toBeLessThan(0.003);
        expect(Math.abs(free - (1 - c))).toBeLessThan(0.003);
    });

    it('refuses a sheet material and a roll the seams fill', () => {
        const face = hypar(3, 1);
        const sheet: MaterialSpec = { ...membrane(0.01), stock: { form: 'sheet', length: 2, width: 1 } };
        expect(membranePattern(face, sheet, { markSpacing: 0.5 })).toMatchObject({ code: 'not-on-roll', message: expect.stringMatching(/not cut from a roll/) });
        expect(membranePattern(face, membrane(0.01, false, 0.08), { markSpacing: 0.5 })).toMatchObject({ code: 'roll-too-narrow', message: expect.stringMatching(/whole width of the roll/) });
    });
});
