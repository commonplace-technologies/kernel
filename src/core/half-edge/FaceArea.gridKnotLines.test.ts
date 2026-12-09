/**
 * The area and volume of grid faces whose surface is only C⁰ at a knot.
 *
 * A STEP reader writes a circle as a rational B-spline with a triple
 * interior knot between its arcs: the surface is C⁰ there, and
 * `|S_u × S_v|` jumps. The grid route's quadrature cells were an even
 * grid of the unit domain, so a cell could straddle that knot, and its
 * 6-point rule then converges at first order: NIST FTC 11's cylinder and
 * torus bands came out 2.1e-6 under their closed forms, its volume
 * outside OpenCASCADE's by more than the corpus's 1e-6. The cells now
 * break at the surface's knot lines (`gridPieceLines`).
 *
 * The fixture is that shape of surface: a cylinder of two half-bands,
 * each `u` two exact rational quarter arcs on knots `0, 0, 0, 0, 1, 1, 1,
 * k, k, k, k` (`k` chosen so the knot falls on no even grid line), and two
 * flat caps. Closed forms: each band is `πRH`, the solid `πR²H`.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { buildBrepShell, isBrepShellRefusal, type BrepEdgeUse, type BrepShellSpec } from './BrepShellBuilder';
import type { RationalBezierCubic } from './EdgeCurve';
import type { FaceSurface } from './FaceSurface';
import type { NurbsSurfaceBicubic } from '../math/NurbsSurfaceMath';
import { computeFaceFlux, computeFaceSurfaceArea } from './FaceArea';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { gridPieceLines } from '../math/GridSurface';

beforeAll(async () => { await loadDevelopedArcEvaluator(); });

const R = 1.3, H = 0.7;
/** The far knot: `1 / K` is no multiple of `1 / n` for any cell count `n` the grid uses. */
const K = 2.718281828;

/** The rational cubic quarter arc from angle `a` to `a + π/2` at height `z`
 * (the conic `1, √2/2, 1` raised a degree): Euclidean controls, weights. */
function quarter(a: number, z: number): { controls: [Vector3, Vector3, Vector3, Vector3]; weights: [number, number, number, number] } {
    const at = (t: number, r = R) => new Vector3(r * Math.cos(t), r * Math.sin(t), z);
    const p0 = at(a), p1 = at(a + Math.PI / 4, R * Math.SQRT2), p2 = at(a + Math.PI / 2);
    const s = Math.SQRT1_2, w = (1 + 2 * s) / 3;
    const q1 = p0.clone().addScaledVector(p1, 2 * s).divideScalar(1 + 2 * s);
    const q2 = p2.clone().addScaledVector(p1, 2 * s).divideScalar(1 + 2 * s);
    return { controls: [p0, q1, q2, p2], weights: [1, w, w, 1] };
}

/** A half-band from angle `a` to `a + π`: `u` around (two arcs, triple knot), `v` up. */
function halfBand(a: number): NurbsSurfaceBicubic {
    const controls: Vector3[] = [], weights: number[] = [];
    const rows: { controls: Vector3[]; weights: number[] }[] = [];
    for (let j = 0; j < 4; j++) {
        const z = (H * j) / 3;
        const q0 = quarter(a, z), q1 = quarter(a + Math.PI / 2, z);
        rows.push({ controls: [...q0.controls, ...q1.controls.slice(1)], weights: [...q0.weights, ...q1.weights.slice(1)] });
    }
    // Index i * countV + j, i along u.
    for (let i = 0; i < 7; i++) for (let j = 0; j < 4; j++) { controls.push(rows[j].controls[i]); weights.push(rows[j].weights[i]); }
    return {
        degreeU: 3, degreeV: 3, countU: 7, countV: 4, controls, weights,
        knotsU: [0, 0, 0, 0, 1, 1, 1, K, K, K, K], knotsV: [0, 0, 0, 0, 1, 1, 1, 1],
    };
}

const arcCurve = (a: number, z: number): RationalBezierCubic => {
    const q = quarter(a, z);
    return { type: 'rational-bezier-cubic', controls: q.controls, weights: q.weights };
};

/** The cylinder: rim vertices every quarter turn, each rim edge one quarter arc. */
function nurbsCylinder(): HalfEdgeMesh {
    const vertices: Vector3[] = [];
    for (const z of [0, H]) for (let k = 0; k < 4; k++) vertices.push(new Vector3(R * Math.cos((k * Math.PI) / 2), R * Math.sin((k * Math.PI) / 2), z));
    const bot = (k: number) => k % 4, top = (k: number) => 4 + (k % 4);
    const edges: BrepShellSpec['edges'][number][] = [];
    for (let k = 0; k < 4; k++) edges.push({ from: bot(k), to: bot(k + 1), curve: arcCurve((k * Math.PI) / 2, 0) });
    for (let k = 0; k < 4; k++) edges.push({ from: top(k), to: top(k + 1), curve: arcCurve((k * Math.PI) / 2, H) });
    edges.push({ from: bot(0), to: top(0) }, { from: bot(2), to: top(2) });
    const fwd = (edge: number): BrepEdgeUse => ({ edge, reversed: false });
    const rev = (edge: number): BrepEdgeUse => ({ edge, reversed: true });
    const seam0 = 8, seam2 = 9;
    const band = (a: number): FaceSurface => ({ kind: 'nurbs-surface-bicubic', surface: halfBand(a) });
    const faces: BrepShellSpec['faces'] = [
        // u around, v up: counter-clockwise in (u, v), front S_u × S_v outward.
        { surface: band(0), loops: [[fwd(0), fwd(1), fwd(seam2), rev(5), rev(4), rev(seam0)]] },
        { surface: band(Math.PI), loops: [[fwd(2), fwd(3), fwd(seam0), rev(7), rev(6), rev(seam2)]] },
        { surface: { kind: 'planar' }, loops: [[rev(3), rev(2), rev(1), rev(0)]] },
        { surface: { kind: 'planar' }, loops: [[fwd(4), fwd(5), fwd(6), fwd(7)]] },
    ];
    const mesh = new HalfEdgeMesh();
    const r = buildBrepShell(mesh, { vertices, edges, faces });
    if (isBrepShellRefusal(r)) throw new Error(r.detail);
    return mesh;
}

describe('grid face area across a C⁰ knot', () => {
    it('the fixture is a circle at its knot, which no even grid line hits', () => {
        const s = halfBand(0);
        const p = s.controls[3 * 4];
        expect(Math.hypot(p.x, p.y)).toBeCloseTo(R, 14);
        const { u } = gridPieceLines({ kind: 'nurbs-surface-bicubic', surface: s });
        expect(u).toHaveLength(1);
        for (let n = 4; n <= 128; n++) expect(Math.abs(u[0] * n - Math.round(u[0] * n))).toBeGreaterThan(1e-3);
    });

    it('each half-band is πRH and the solid πR²H, to well under 1e-6', () => {
        const mesh = nurbsCylinder();
        const bands = [...mesh.faces.values()].filter((f) => f.surface.kind === 'nurbs-surface-bicubic');
        expect(bands).toHaveLength(2);
        for (const f of bands) {
            const a = computeFaceSurfaceArea(mesh, f);
            expect(Math.abs(a - Math.PI * R * H) / (Math.PI * R * H)).toBeLessThan(1e-9);
        }
        const o = new Vector3(0.2, -0.1, 0.3);
        let flux = 0;
        for (const f of mesh.faces.values()) flux += computeFaceFlux(mesh, f, o);
        const v = Math.PI * R * R * H;
        expect(Math.abs(flux / 3 - v) / v).toBeLessThan(1e-9);
    });
});
