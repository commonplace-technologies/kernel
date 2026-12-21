/**
 * ADR-113 D2 linear stock and the D3 member checks (`LinearStock.ts`), and
 * the sheet twist tolerance (`checkFaceTwist`, `SheetStock.ts`).
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { closeBottomFromNullFaceLoop } from '../half-edge/CuboidBuilder';
import { makeQuadRuledSurface } from '../half-edge/FaceSurface';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { loadHostPatchImpl } from '../half-edge/HostPatchCore';
import {
    LINEAR_STOCK_LIBRARY, memberTwistOf, checkMemberCurve, linearStockById, pickStockLength, validateLinearStock,
    type LinearStock,
} from './LinearStock';
import { checkFaceTwist, checkSheetBuild, type SheetStock } from './SheetStock';
import { presetStock } from './Material.presets.testutil';

beforeAll(async () => { await loadDevelopedArcEvaluator(); await loadHostPatchImpl(); });

const c24 = linearStockById('c24-47x150')!;
const ply6 = presetStock('ply-birch-6');

/** A hypar: the bilinear quad over an `L` square with one corner raised `h`. */
function hypar(L: number, h: number): { mesh: HalfEdgeMesh; face: Face } {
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

function cylinderWall(radius: number): { mesh: HalfEdgeMesh; face: Face } {
    const mesh = new HalfEdgeMesh();
    const { face: disk } = mesh.makeCircleEdge(new Vector3(), radius, new Vector3(0, 0, 1));
    const rim = disk.outerLoop!.twin!;
    mesh.extrudeFace(disk, 2 * radius);
    closeBottomFromNullFaceLoop(mesh, rim);
    return { mesh, face: [...mesh.faces.values()].find((f) => f.surface.kind === 'ruled')! };
}

/** The sentence a refused stock reads as, or '' when it reads. */
const why = (x: unknown): string => {
    const s = validateLinearStock(x);
    return s.ok ? '' : s.error.message;
};

describe('the linear stock library', () => {
    it('every shipped stock is valid, metric and imperial both ship, ids unique', () => {
        for (const s of LINEAR_STOCK_LIBRARY) expect(validateLinearStock(s)).toEqual({ ok: true, stock: s });
        expect(new Set(LINEAR_STOCK_LIBRARY.map((s) => s.id)).size).toBe(LINEAR_STOCK_LIBRARY.length);
        expect(linearStockById('lumber-2x4')!.depth).toBeCloseTo(3.5 * 0.0254, 12);
        expect(linearStockById('c24-47x150')!.lengths[0]).toBeCloseTo(2.4, 12);
        expect(linearStockById('c24-47x150')!.lengths.at(-1)).toBeCloseTo(6.0, 12);
    });

    it('a malformed project stock says why', () => {
        expect(why({ ...c24, lengths: [3, 2.4] })).toMatch(/shortest to longest/);
        expect(why({ ...c24, width: 1 })).toMatch(/larger side/);
        expect(why({ ...c24, maxTwistRateDegrees: 0 })).toMatch(/maxTwistRateDegrees/);
        expect(validateLinearStock(JSON.parse(JSON.stringify(c24)))).toEqual({ ok: true, stock: c24 });
    });
});

describe('pickStockLength and checkMemberCurve', () => {
    it('picks the shortest length that holds the member and a kerf, and splices past the longest', () => {
        expect(pickStockLength(c24, 2.0)).toEqual({ stockLength: c24.lengths[0], pieceCount: 1 });
        expect(pickStockLength(c24, 2.4).stockLength).toBeCloseTo(2.7, 12);
        expect(pickStockLength(c24, 13)).toEqual({ stockLength: c24.lengths.at(-1), pieceCount: 3 });
    });

    it('a curved member passes at or above the laminated radius', () => {
        expect(checkMemberCurve(c24, c24.minCurveRadiusLaminated).ok).toBe(true);
        expect(checkMemberCurve(c24, c24.minCurveRadiusLaminated / 2)).toMatchObject({ ok: false, margin: -0.5 });
    });
});

describe('memberTwistOf', () => {
    it('members along a cylinder\'s rulings do not twist', () => {
        const { mesh, face } = cylinderWall(1);
        expect(memberTwistOf(mesh, face, c24)).toMatchObject({ ok: true, ruling: null });
    });

    it('a hypar twists its members; a gentle one passes the budget, a steep one does not', () => {
        const gentle = hypar(4, 0.05), steep = hypar(4, 2);
        const g = memberTwistOf(gentle.mesh, gentle.face, c24)!;
        const s = memberTwistOf(steep.mesh, steep.face, c24)!;
        expect(g.twistDegrees).toBeGreaterThan(0);
        expect(s.twistDegrees).toBeGreaterThan(g.twistDegrees);
        expect(g.ok).toBe(true);
        expect(s.ok).toBe(false);
        expect(s.ruling).not.toBeNull();
        // The worst ruling of a hypar is an edge: its normals turn by atan(h/L) over L.
        expect(s.twistDegrees).toBeCloseTo(Math.atan(2 / 4) * 180 / Math.PI, 2);
    });

    it('a flat face has no rulings to read', () => {
        const mesh = new HalfEdgeMesh();
        const { face } = mesh.makeCircleEdge(new Vector3(), 1, new Vector3(0, 0, 1));
        expect(memberTwistOf(mesh, face, c24)).toBeNull();
    });

    it('a stock with a bigger budget passes the steep hypar', () => {
        const loose: LinearStock = { ...c24, maxTwistRateDegrees: 60 };
        const steep = hypar(4, 2);
        expect(memberTwistOf(steep.mesh, steep.face, loose)!.ok).toBe(true);
    });
});

describe('checkFaceTwist (sheet twist tolerance)', () => {
    it('a gentle hypar is one panel within plywood\'s strain; a steep one needs strips', () => {
        const gentle = hypar(1, 0.01), steep = hypar(1, 0.5);
        const g = checkFaceTwist(gentle.face, ply6)!;
        expect(g).toMatchObject({ route: 'strips', ok: true });
        const s = checkFaceTwist(steep.face, ply6)!;
        expect(s.ok).toBe(true);
        expect(s.pieces).toBeGreaterThan(g.pieces);
        expect(s.strain).toBeLessThanOrEqual(ply6.allowedStrain);
    });

    it('a tighter tolerance cuts more strips', () => {
        const steep = hypar(1, 0.5);
        const stiff: SheetStock = { ...ply6, allowedStrain: ply6.allowedStrain / 10 };
        expect(checkFaceTwist(steep.face, stiff)!.pieces).toBeGreaterThan(checkFaceTwist(steep.face, ply6)!.pieces);
    });

    it('checkSheetBuild gives a twisted face its twist check and its bend check', () => {
        const steep = hypar(1, 0.5);
        const r = checkSheetBuild(steep.mesh, steep.face, ply6)!;
        expect(r.buildClass).toBe('twisted-ruled');
        expect(r.twist!.ok).toBe(true);
        // Tightest radius 1/h·L² = 2 m at the saddle corner; 6 mm ply's
        // stricter radius is 5 ft (1.52 m).
        expect(r.bend!.ok).toBe(true);
        expect(r.bend!.tightestRadius).toBeCloseTo(2, 1);
    });

    it('a twisted face too tight for the stock fails its bend check at any strip count', () => {
        // The same hypar in 18 mm ply: its strips meet the strain, but the
        // sheet cannot bend to 2 m (its radii are 12 and 20 ft).
        const steep = hypar(1, 0.5);
        const ply18 = presetStock('ply-birch-18');
        const r = checkSheetBuild(steep.mesh, steep.face, ply18)!;
        expect(r.twist!.ok).toBe(true);
        expect(r.bend!.ok).toBe(false);
        expect(r.bend!.required).toBeCloseTo(20 * 0.3048, 6);
    });
});
