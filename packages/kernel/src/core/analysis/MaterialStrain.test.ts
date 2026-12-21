/**
 * K4: strain in the material's own axes (`MaterialStrain.ts`).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Matrix4, Vector2, Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { makeQuadRuledSurface } from '../half-edge/FaceSurface';
import { loadHostPatchImpl } from '../half-edge/HostPatchCore';
import { goreSplit, splitToTolerance, stretchFlatten } from './StripSplit';
import type { MaterialSpec } from './Material';
import {
    axisStrainUse, goreMaterialStrain, pieceMaterialStrain, stretchMaterialStrain,
    stripSplitMaterialStrain, triangleAxisStrain,
} from './MaterialStrain';

beforeAll(async () => { await loadHostPatchImpl(); });

const sheet = (along: number, across: number, extra: Partial<MaterialSpec> = {}): MaterialSpec => ({
    id: 'test', name: 'Test', direction: 'grain',
    stretch: { along: { tension: along, compression: along }, across: { tension: across, compression: across } },
    seams: [{ type: 'butt', allowance: 0 }], stock: { form: 'sheet', length: 2.4, width: 1.2 },
    thickness: 0.006, kerf: 0.003, ...extra,
});

const T2 = (a: [number, number], b: [number, number], c: [number, number]) =>
    [new Vector2(...a), new Vector2(...b), new Vector2(...c)] as [Vector2, Vector2, Vector2];
const lift = (t: [Vector2, Vector2, Vector2], f: (p: Vector2) => Vector3) => t.map(f) as [Vector3, Vector3, Vector3];
const flat = T2([0, 0], [1, 0], [0, 1]);

describe('triangleAxisStrain', () => {
    it('reads no strain for a triangle laid flat unchanged, at any grain angle', () => {
        for (const g of [0, 0.3, Math.PI / 2]) {
            const s = triangleAxisStrain(flat, lift(flat, (p) => new Vector3(p.x, p.y, 0)), g)!;
            expect(Math.abs(s.along) + Math.abs(s.across) + Math.abs(s.shear)).toBeLessThan(1e-12);
        }
    });

    it('a 1 % stretch along x reads along the grain at 0, across it at 90°', () => {
        const space = lift(flat, (p) => new Vector3(1.01 * p.x, p.y, 0));
        const a = triangleAxisStrain(flat, space, 0)!;
        expect(a.along).toBeCloseTo(0.01, 12);
        expect(a.across).toBeCloseTo(0, 12);
        const b = triangleAxisStrain(flat, space, Math.PI / 2)!;
        expect(b.across).toBeCloseTo(0.01, 12);
        expect(b.along).toBeCloseTo(0, 12);
    });

    it('a simple shear reads as shear; rotating the grain a quarter turn swaps along and across', () => {
        const space = lift(flat, (p) => new Vector3(p.x + 0.02 * p.y, p.y, 0.3 * p.x));
        const a = triangleAxisStrain(flat, space, 0.4)!;
        const b = triangleAxisStrain(flat, space, 0.4 + Math.PI / 2)!;
        expect(b.along).toBeCloseTo(a.across, 12);
        expect(b.across).toBeCloseTo(a.along, 12);
        expect(b.shear).toBeCloseTo(-a.shear, 12);
        const pure = triangleAxisStrain(flat, lift(flat, (p) => new Vector3(p.x + 0.01 * p.y, p.y, 0)), 0)!;
        expect(pure.shear).toBeCloseTo(Math.asin(0.01 / Math.hypot(1, 0.01)), 12);
    });
});

describe('axisStrainUse', () => {
    it('divides each part by its own limit', () => {
        const m = sheet(0.002, 0.001);
        const u = axisStrainUse({ along: 0.001, across: -0.0005, shear: 0 }, m);
        expect(u.along).toBeCloseTo(0.5, 12);
        expect(u.across).toBeCloseTo(0.5, 12);
        const v = axisStrainUse({ along: 0, across: 0.002, shear: 0 }, m);
        expect(v.worst).toBeCloseTo(2, 12);
        expect(v.governing).toBe('across');
    });

    it('a sheet limits shear through its diagonals; a fabric by its bias limit', () => {
        const pureShear = { along: 0, across: 0, shear: 0.002 };
        // A shear γ stretches the diagonals by about γ/2.
        expect(axisStrainUse(pureShear, sheet(0.001, 0.001)).shear).toBeCloseTo(1, 2);
        // A pre-tensioned membrane: sheared, but no direction in compression.
        const membrane = sheet(0.04, 0.04, { stretch: { along: { tension: 0.04, compression: 0 }, across: { tension: 0.04, compression: 0 } } });
        expect(axisStrainUse({ along: 0.02, across: 0.02, shear: 0.002 }, membrane).worst).toBeLessThan(1);
        const cloth = sheet(0.001, 0.001, { bias: { maxShearDegrees: 0.004 * 180 / Math.PI } });
        expect(axisStrainUse(pureShear, cloth).shear).toBeCloseTo(0.5, 12);
    });

    it('a material that takes no compression is over at any compression past the resolution', () => {
        const membrane = sheet(0.01, 0.01, {
            stretch: { along: { tension: 0.01, compression: 0 }, across: { tension: 0.01, compression: 0 } },
        });
        expect(axisStrainUse({ along: -1e-4, across: 0, shear: 0 }, membrane).along).toBe(Infinity);
        expect(axisStrainUse({ along: 1e-12, across: 0, shear: 0 }, membrane).along).toBeLessThan(1e-6);
    });
});

describe('pieceMaterialStrain', () => {
    it('keeps each part\'s worst and each triangle\'s use', () => {
        const pts = [new Vector2(0, 0), new Vector2(1, 0), new Vector2(0, 1), new Vector2(1, 1)];
        const space = [new Vector3(0, 0, 0), new Vector3(1.001, 0, 0), new Vector3(0, 1, 0), new Vector3(1.001, 1.002, 0)];
        const r = pieceMaterialStrain(pts, space, [[0, 1, 2], [1, 3, 2]], sheet(0.002, 0.002), 0);
        expect(r.triangleUse).toHaveLength(2);
        expect(r.use.along).toBeGreaterThan(0.49);
        expect(r.use.across).toBeGreaterThan(0.99);
        expect(r.use.worst).toBe(Math.max(r.use.along, r.use.across, r.use.shear));
        expect(r.extreme.across).toBeGreaterThan(0);
    });
});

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

describe('strips, gores and the stretch layout', () => {
    it('a strip split: one result per strip; turning the grain swaps along and across', () => {
        const face = hypar(1, 0.5);
        const split = splitToTolerance(face, { mode: 'strain', value: 0.001 })!;
        const m = sheet(0.001, 0.001);
        const byLength = stripSplitMaterialStrain(face, split, m, 'length')!;
        const byWidth = stripSplitMaterialStrain(face, split, m, 'width')!;
        expect(byLength).toHaveLength(split.strips);
        for (let k = 0; k < split.strips; k++) {
            const a = byLength[k], b = byWidth[k];
            expect(a.use.worst).toBeGreaterThan(0);
            expect(Number.isFinite(a.use.worst)).toBe(true);
            expect(b.extreme.along).toBeCloseTo(a.extreme.across, 9);
            expect(b.extreme.across).toBeCloseTo(a.extreme.along, 9);
        }
    });

    it('narrower strips use less of the material', () => {
        const face = hypar(1, 0.5);
        const m = sheet(0.001, 0.001);
        const worst = (tol: number) => Math.max(...stripSplitMaterialStrain(
            face, splitToTolerance(face, { mode: 'strain', value: tol })!, m)!.map((r) => r.use.worst));
        expect(worst(0.0005)).toBeLessThan(worst(0.004));
    });

    it('gores on a patch: one result per gore, all finite', () => {
        const mesh = new HalfEdgeMesh();
        const controls: Vector3[] = [], weights: number[] = [];
        for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) {
            controls.push(new Vector3((i / 3) * 4, (j / 3) * 4, i > 0 && i < 3 && j > 0 && j < 3 ? 1 : 0).applyMatrix4(new Matrix4()));
            weights.push(1);
        }
        const face = mesh.makeRationalBezierBicubicPatchFace(controls, weights)!;
        const g = goreSplit(face, { mode: 'strain', value: 0.002 })!;
        const r = goreMaterialStrain(face, g, sheet(0.002, 0.002))!;
        expect(r).toHaveLength(g.gores.length);
        for (const p of r) {
            expect(Number.isFinite(p.use.worst)).toBe(true);
            expect(p.use.worst).toBeGreaterThan(0);
        }
    });

    it('the stretch layout: an even material\'s worst use is its largest principal strain', () => {
        const face = hypar(1, 0.3);
        const st = stretchFlatten(face)!;
        const limit = 0.001;
        const r = stretchMaterialStrain(st, sheet(limit, limit));
        const principal = Math.max(st.maxStretch, st.maxCompression);
        // An even material's worst is its largest principal strain (Float32 positions: a percent of slack).
        expect(r.use.worst * limit).toBeCloseTo(principal, 4);
    });
});

describe('pieceMaterialStrain: a triangle it cannot measure', () => {
    const material = sheet(0.01, 0.01);
    const space = [new Vector3(0, 0, 0), new Vector3(1, 0, 0), new Vector3(0, 1, 0)];

    it('reads a triangle laid flat as a sliver over one with area as unbounded, not unstrained', () => {
        const flat = [new Vector2(0, 0), new Vector2(1, 0), new Vector2(2, 0)];
        const r = pieceMaterialStrain(flat, space, [[0, 1, 2]], material, 0);
        expect(r.unmeasured).toBe(1);
        expect(r.triangleUse[0]).toBe(Infinity);
        expect(r.use.worst).toBe(Infinity);
    });

    it('skips a triangle degenerate on both sides (an apex), and measures the rest', () => {
        const flat = [new Vector2(0, 0), new Vector2(1, 0), new Vector2(0, 1), new Vector2(2, 0)];
        const sp = [...space, new Vector3(2, 0, 0)];
        const r = pieceMaterialStrain(flat, sp, [[0, 1, 2], [0, 1, 3]], material, 0);
        expect(r.unmeasured).toBe(0);
        expect(r.triangleUse[1]).toBe(0);
        expect(r.use.worst).toBeCloseTo(0, 12);
    });

    it('still reads a strain-free piece as 0 with nothing unmeasured', () => {
        const flat = [new Vector2(0, 0), new Vector2(1, 0), new Vector2(0, 1)];
        const r = pieceMaterialStrain(flat, space, [[0, 1, 2]], material, 0);
        expect(r.unmeasured).toBe(0);
        expect(r.use.worst).toBeCloseTo(0, 12);
    });
});

describe('axisStrainUse: the worst direction with limits that differ along and across', () => {
    // A dense sweep of directions (0.05°) as the oracle: the use there is
    // a lower bound on the true worst, which the reading must not fall below.
    function denseWorst(s: { along: number; across: number; shear: number }, m: MaterialSpec): number {
        const la = 1 + s.along, ln = 1 + s.across;
        const c11 = la * la, c22 = ln * ln, c12 = la * ln * Math.sin(s.shear);
        let worst = 0;
        for (let k = 0; k < 3600; k++) {
            const t = (k / 3600) * Math.PI;
            const e = Math.sqrt(c11 * Math.cos(t) ** 2 + 2 * c12 * Math.sin(t) * Math.cos(t) + c22 * Math.sin(t) ** 2) - 1;
            const along = m.stretch.along, across = m.stretch.across;
            const c2 = Math.cos(t) ** 2;
            const limit = e >= 0 ? along.tension * c2 + across.tension * (1 - c2) : along.compression * c2 + across.compression * (1 - c2);
            worst = Math.max(worst, Math.abs(e) / limit);
        }
        return worst;
    }

    it('finds a direction that is neither an axis nor principal (it read a third of the worst before)', () => {
        const m = sheet(0.047434741886332635, 0.001541746465023607);
        const s = { along: -0.01012952635064721, across: -0.0004060921352356672, shear: 0.018931315764784813 };
        const dense = denseWorst(s, m);
        expect(dense).toBeGreaterThan(1.3);
        expect(axisStrainUse(s, m).worst).toBeGreaterThanOrEqual(dense * (1 - 1e-9));
    });

    it('is never below the dense sweep, over random strains and limits', () => {
        let seed = 7;
        const rnd = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 2 ** 32; };
        for (let n = 0; n < 300; n++) {
            const m = sheet(0.001 + rnd() * 0.05, 0.001 + rnd() * 0.05);
            const s = { along: (rnd() - 0.5) * 0.04, across: (rnd() - 0.5) * 0.04, shear: (rnd() - 0.5) * 0.04 };
            const u = axisStrainUse(s, m).worst;
            const dense = denseWorst(s, m);
            expect(u).toBeGreaterThanOrEqual(dense * (1 - 1e-9));
            expect(u).toBeLessThanOrEqual(dense * (1 + 1e-4));
        }
    });
});
