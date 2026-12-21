/**
 * K6: the cut report (`CutReport.ts`).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { makeQuadRuledSurface } from '../half-edge/FaceSurface';
import { loadHostPatchImpl } from '../half-edge/HostPatchCore';
import { materialFromSheetStock, type MaterialSpec } from './Material';
import { presetStock } from './Material.presets.testutil';
import { cutReportJson, faceCutReport, type CutReport } from './CutReport';
import { isRefusal, type FabricationRefusal } from './FabricationRefusal';

beforeAll(async () => { await loadHostPatchImpl(); });

function quad(L: number, h: number): { mesh: HalfEdgeMesh; face: Face } {
    const mesh = new HalfEdgeMesh();
    const c = [new Vector3(0, 0, 0), new Vector3(L, 0, 0), new Vector3(L, L, h), new Vector3(0, L, 0)];
    const v1 = mesh.addVertex(c[0]);
    const { vertex: v2 } = mesh.makeEdgeVertex(v1, c[1]);
    const { vertex: v3 } = mesh.makeEdgeVertex(v2, c[2]);
    const { vertex: v4 } = mesh.makeEdgeVertex(v3, c[3]);
    mesh.makeFaceEdge(v4, v1);
    const face = [...mesh.faces.values()][0];
    face.surface = makeQuadRuledSurface(mesh.getFaceHalfEdges(face));
    return { mesh, face };
}

const ply: MaterialSpec = materialFromSheetStock(presetStock('ply-birch-6'));
const report = (r: CutReport | FabricationRefusal): CutReport => {
    if (isRefusal(r)) throw new Error(r.message);
    return r;
};

describe('faceCutReport on a twisted quad', () => {
    it('one strip piece per strip; folds name the strip across; edges name no neighbor here', () => {
        const { mesh, face } = quad(1, 0.2);
        const r = report(faceCutReport(mesh, face, ply, { markSpacing: 0.1 }));
        expect(r.route).toBe('strips');
        expect(r.pieces.length).toBeGreaterThan(1);
        expect(r.totals.pieces).toBe(r.pieces.length);
        r.pieces.forEach((p, i) => {
            expect(p.kind).toBe('strip');
            expect(p.key).toBe(`${face.id}:${i}`);
            for (const s of p.seams) {
                if (s.kind === 'fold') {
                    const k = Number(s.key.split(':').at(-1));
                    expect(s.neighbor).toBe(`${face.id}:${k === i ? i + 1 : i - 1}`);
                } else {
                    expect(s.neighbor).toBeNull();
                }
            }
            expect(p.cutPathSimple).toBe(true);
            expect(Number.isFinite(p.strain.use.worst)).toBe(true);
        });
        // The strips cover the surface: its area, to the planner's strain.
        const surface = r.pieces.reduce((a, p) => a + p.area, 0);
        expect(surface).toBeGreaterThan(1);
        expect(surface).toBeLessThan(1.02);
        expect(r.bend).not.toBeNull();
        expect(r.withinLimits).toBe(r.worst.worst <= 1 && r.bend!.ok && r.pieces.every((p) => p.fitsStock && p.cutPathSimple));
    });

    it('kept whole: one folded piece with its fold lines', () => {
        const { mesh, face } = quad(1, 0.2);
        const cut = report(faceCutReport(mesh, face, ply, { markSpacing: 0.1 }));
        const whole = report(faceCutReport(mesh, face, ply, { markSpacing: 0.1, cutFolds: false }));
        expect(whole.pieces).toHaveLength(1);
        expect(whole.pieces[0].kind).toBe('folded');
        expect(whole.pieces[0].folds).toHaveLength(cut.pieces.length - 1);
        expect(whole.worst.worst).toBeCloseTo(cut.worst.worst, 12);
    });

    it('a piece longer than the stock does not fit, and the report is not within limits', () => {
        const { mesh, face } = quad(1, 0.2);
        const small: MaterialSpec = { ...ply, stock: { form: 'sheet', length: 0.5, width: 0.5 } };
        const r = report(faceCutReport(mesh, face, small, { markSpacing: 0.1 }));
        expect(r.pieces.some((p) => !p.fitsStock)).toBe(true);
        expect(r.withinLimits).toBe(false);
    });

    it('the grain across the width turns each piece\'s size a quarter turn', () => {
        const { mesh, face } = quad(1, 0.2);
        const a = report(faceCutReport(mesh, face, ply, { markSpacing: 0.1 }));
        const b = report(faceCutReport(mesh, face, ply, { markSpacing: 0.1, grain: 'width' }));
        a.pieces.forEach((p, i) => {
            expect(p.size.along).toBeGreaterThan(p.size.across);
            expect(b.pieces[i].size.along).toBeCloseTo(p.size.across, 6);
            expect(b.pieces[i].size.across).toBeCloseTo(p.size.along, 6);
        });
    });

    it('JSON: plain values, an exceeded zero limit as null', () => {
        const { mesh, face } = quad(1, 0.2);
        const membrane: MaterialSpec = {
            ...ply,
            stretch: { along: { tension: 0.01, compression: 0 }, across: { tension: 0.01, compression: 0 } },
        };
        const r = report(faceCutReport(mesh, face, membrane, { markSpacing: 0.1 }));
        expect(r.worst.worst).toBe(Infinity);
        const json = JSON.parse(JSON.stringify(cutReportJson(r))) as { worst: { worst: unknown }; pieces: Array<{ outline: unknown[] }> };
        expect(json.worst.worst).toBeNull();
        expect(json.pieces).toHaveLength(r.pieces.length);
        expect(json.pieces[0].outline[0]).toEqual([r.pieces[0].outline[0].x, r.pieces[0].outline[0].y]);
    }, 30_000);
});

describe('faceCutReport refusals', () => {
    it('a flat triangle has no strips or gores to cut', () => {
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(new Vector3(0, 0, 0));
        const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(1, 0, 0));
        const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(0, 1, 0));
        mesh.makeFaceEdge(v3, v1);
        const face = [...mesh.faces.values()][0];
        expect(faceCutReport(mesh, face, ply, { markSpacing: 0.1 })).toMatchObject({ code: 'not-ruled-or-patch', message: expect.stringMatching(/not a ruled surface or a patch/) });
    });

    it('a seam the material lacks', () => {
        const { mesh, face } = quad(1, 0.2);
        expect(faceCutReport(mesh, face, ply, { markSpacing: 0.1, seamType: 'sewn' })).toMatchObject({ code: 'no-such-seam', message: expect.stringMatching(/no sewn seam/) });
    });
});

describe('faceCutReport on a patch', () => {
    it('gores, each side naming the gore across', () => {
        const mesh = new HalfEdgeMesh();
        const controls: Vector3[] = [], weights: number[] = [];
        for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) {
            controls.push(new Vector3((i / 3) * 4, (j / 3) * 4, i > 0 && i < 3 && j > 0 && j < 3 ? 1 : 0));
            weights.push(1);
        }
        const face = mesh.makeRationalBezierBicubicPatchFace(controls, weights)!;
        const loose: MaterialSpec = { ...ply, stretch: { along: { tension: 0.002, compression: 0.002 }, across: { tension: 0.002, compression: 0.002 } } };
        const r = report(faceCutReport(mesh, face, loose, { markSpacing: 0.25 }));
        expect(r.route).toBe('gores');
        expect(r.pieces.every((p) => p.kind === 'gore')).toBe(true);
        const n = r.pieces.length;
        r.pieces.forEach((p, i) => {
            for (const s of p.seams.filter((x) => x.key.startsWith('gore:'))) {
                const k = Number(s.key.split(':').at(-1));
                const expected = k === 0 || k === n ? null : `${face.id}:${k === i ? i - 1 : i + 1}`;
                expect(s.neighbor).toBe(expected);
            }
        });
    });
});
