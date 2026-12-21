/**
 * The `./fabrication` entry's verbs (`kernelFabrication.ts`): each one
 * names its face by id, answers `ok`, and refuses with a code.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from './math/linear';
import { HalfEdgeMesh } from './half-edge/HalfEdgeMesh';
import { makeQuadRuledSurface } from './half-edge/FaceSurface';
import { loadHostPatchImpl } from './half-edge/HostPatchCore';
import { materialFromSheetStock, type MaterialSpec } from './analysis/Material';
import { presetStock } from './analysis/Material.presets.testutil';
import { LINEAR_STOCK_LIBRARY } from './analysis/LinearStock';
import {
    checkMemberTwist, cutPlanJson, patternMembrane, placeReliefSlit, planCuts,
} from './kernelFabrication';

beforeAll(async () => { await loadHostPatchImpl(); });

function hypar(L: number, h: number): { mesh: HalfEdgeMesh; faceId: string } {
    const mesh = new HalfEdgeMesh();
    const c = [new Vector3(0, 0, 0), new Vector3(L, 0, 0), new Vector3(L, L, h), new Vector3(0, L, 0)];
    const v1 = mesh.addVertex(c[0]);
    const { vertex: v2 } = mesh.makeEdgeVertex(v1, c[1]);
    const { vertex: v3 } = mesh.makeEdgeVertex(v2, c[2]);
    const { vertex: v4 } = mesh.makeEdgeVertex(v3, c[3]);
    mesh.makeFaceEdge(v4, v1);
    const face = [...mesh.faces.values()][0];
    face.surface = makeQuadRuledSurface(mesh.getFaceHalfEdges(face));
    return { mesh, faceId: face.id };
}

const ply: MaterialSpec = materialFromSheetStock(presetStock('ply-birch-6'));
const membrane: MaterialSpec = {
    id: 'test-membrane', name: 'Test membrane', direction: 'warp',
    stretch: { along: { tension: 0.04, compression: 0 }, across: { tension: 0.04, compression: 0 } },
    compensation: { along: 0.01, across: 0.01, decompensateFixedEdges: false },
    seams: [{ type: 'welded', allowance: 0.04 }],
    stock: { form: 'roll', width: 1.2 },
    thickness: 0.0008, kerf: 0,
};

describe('planCuts', () => {
    it('plans strips by face id, with grain in degrees and counts named as counts', () => {
        const { mesh, faceId } = hypar(1, 0.2);
        const r = planCuts(mesh, { faceId, material: ply }, { markSpacing: 0.1, grain: { degrees: 0 } });
        if (!r.ok) throw new Error(r.error.message);
        expect(r.plan.faceId).toBe(faceId);
        expect(r.plan.route).toBe('strips');
        expect(r.plan.pieces.length).toBeGreaterThan(1);
        for (const p of r.plan.pieces) {
            expect(Number.isFinite(p.grainDegrees)).toBe(true);
            expect(Math.abs(p.grainDegrees)).toBeLessThanOrEqual(360);
            for (const s of p.seams) expect(Number.isInteger(s.markCount)).toBe(true);
        }
        const json = cutPlanJson(r.plan);
        expect(JSON.parse(JSON.stringify(json))).toEqual(json);
    });

    it('refuses an unknown face with a code', () => {
        const { mesh } = hypar(1, 0.2);
        const r = planCuts(mesh, { faceId: 'no-such-face', material: ply }, { markSpacing: 0.1 });
        expect(r).toMatchObject({ ok: false, error: { code: 'unknown-face' } });
    });
});

describe('patternMembrane', () => {
    it('keys each panel by face and index', () => {
        const { mesh, faceId } = hypar(2, 0.4);
        const r = patternMembrane(mesh, { faceId, material: membrane }, { markSpacing: 0.25 });
        if (!r.ok) throw new Error(r.error.message);
        r.pattern.panels.forEach((p, i) => expect(p.key).toBe(`${faceId}:${i}`));
        for (const p of r.pattern.panels) {
            for (const s of p.seams) {
                if (s.neighbor !== null) expect(r.pattern.panels.some((q) => q.key === s.neighbor)).toBe(true);
            }
        }
    });

    it('refuses sheet stock with a code', () => {
        const { mesh, faceId } = hypar(2, 0.4);
        const r = patternMembrane(mesh, { faceId, material: ply }, { markSpacing: 0.25 });
        expect(r.ok).toBe(false);
        if (!r.ok) expect(typeof r.error.code).toBe('string');
    });
});

describe('placeReliefSlit and checkMemberTwist', () => {
    it('answers ok or refuses with a code, never throws', () => {
        const { mesh, faceId } = hypar(1, 0.3);
        const r = placeReliefSlit(mesh, { faceId, material: ply });
        if (r.ok) expect(r.slit.faceId).toBe(faceId);
        else expect(typeof r.error.code).toBe('string');
    });

    it('checks a member by face id, and answers null for an unknown face', () => {
        const { mesh, faceId } = hypar(1, 0.2);
        const stock = LINEAR_STOCK_LIBRARY[0];
        expect(checkMemberTwist(mesh, { faceId: 'no-such-face', stock })).toBeNull();
        const c = checkMemberTwist(mesh, { faceId, stock });
        if (c) expect(c.faceId).toBe(faceId);
    });
});
