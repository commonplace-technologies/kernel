/**
 * A trimmed-patch face's vector area and volume terms are bounded by its
 * EDGES, not by their images on its surface.
 *
 * An imported edge may lie off its face's surface by the file's
 * tolerance (NIST CTC 02's B-spline tubes: up to 1.5e-5 m). The region
 * integral covers the surface up to the edges' projections, so the faces
 * either side of such an edge stopped at two different curves, and a
 * closed shell's `Σ ∬ dA⃗` was not zero: CTC 02 summed to (1.06e-6,
 * −6.5e-9, 8.1e-7) m², and its volume moved with the integration origin.
 * Each face now adds the strip from its edges' images to the edges
 * themselves (`edgeGapStrips`). And an imported edge whose `(u, v)`
 * pre-image is curved is chorded finer in the Richardson pass, as a cut
 * curve is (`straightInUV`): before, only cut curves were, so a trim
 * edge's chords cut slivers off the region at 1e-4 of its area.
 *
 * Fixtures: a cylinder whose two half-bands are trimmed patches of radius
 * `R`, its top rim and cap at `R(1 + ε)` (the rim off the bands by `Rε`),
 * and a flat patch trimmed to a circle of rational arcs.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { buildBrepShell, isBrepShellRefusal, type BrepEdgeUse, type BrepShellSpec } from './BrepShellBuilder';
import type { RationalBezierCubic } from './EdgeCurve';
import type { FaceSurface } from './FaceSurface';
import type { NurbsSurfaceBicubic } from '../math/NurbsSurfaceMath';
import { computeFaceFlux, computeFaceMoments, computeFaceSurfaceArea } from './FaceArea';
import { M_Q, M_VEC } from './SurfaceMoments';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';

beforeAll(async () => { await loadDevelopedArcEvaluator(); });

const R = 1.3, H = 0.7;

/** The rational cubic quarter arc of radius `r` from angle `a` at height `z`. */
function quarter(a: number, z: number, r = R): { controls: [Vector3, Vector3, Vector3, Vector3]; weights: [number, number, number, number] } {
    const at = (t: number, rr = r) => new Vector3(rr * Math.cos(t), rr * Math.sin(t), z);
    const p0 = at(a), p1 = at(a + Math.PI / 4, r * Math.SQRT2), p2 = at(a + Math.PI / 2);
    const s = Math.SQRT1_2, w = (1 + 2 * s) / 3;
    const q1 = p0.clone().addScaledVector(p1, 2 * s).divideScalar(1 + 2 * s);
    const q2 = p2.clone().addScaledVector(p1, 2 * s).divideScalar(1 + 2 * s);
    return { controls: [p0, q1, q2, p2], weights: [1, w, w, 1] };
}

const arc = (a: number, z: number, r = R): RationalBezierCubic => ({ type: 'rational-bezier-cubic', ...quarter(a, z, r) });

/** A half-band of radius `R` from angle `a` to `a + π`: `u` around, `v` up. */
function halfBand(a: number): NurbsSurfaceBicubic {
    const rows: { controls: Vector3[]; weights: number[] }[] = [];
    for (let j = 0; j < 4; j++) {
        const z = (H * j) / 3;
        const q0 = quarter(a, z), q1 = quarter(a + Math.PI / 2, z);
        rows.push({ controls: [...q0.controls, ...q1.controls.slice(1)], weights: [...q0.weights, ...q1.weights.slice(1)] });
    }
    const controls: Vector3[] = [], weights: number[] = [];
    for (let i = 0; i < 7; i++) for (let j = 0; j < 4; j++) { controls.push(rows[j].controls[i]); weights.push(rows[j].weights[i]); }
    return { degreeU: 3, degreeV: 3, countU: 7, countV: 4, controls, weights, knotsU: [0, 0, 0, 0, 1, 1, 1, 2, 2, 2, 2], knotsV: [0, 0, 0, 0, 1, 1, 1, 1] };
}

/** The cylinder, its top rim and cap at radius `R(1 + eps)`. */
function cylinder(eps: number): HalfEdgeMesh {
    const rt = R * (1 + eps);
    const vertices: Vector3[] = [];
    for (const [z, r] of [[0, R], [H, rt]]) for (let k = 0; k < 4; k++) vertices.push(new Vector3(r * Math.cos((k * Math.PI) / 2), r * Math.sin((k * Math.PI) / 2), z));
    const bot = (k: number) => k % 4, top = (k: number) => 4 + (k % 4);
    const edges: BrepShellSpec['edges'][number][] = [];
    for (let k = 0; k < 4; k++) edges.push({ from: bot(k), to: bot(k + 1), curve: arc((k * Math.PI) / 2, 0) });
    for (let k = 0; k < 4; k++) edges.push({ from: top(k), to: top(k + 1), curve: arc((k * Math.PI) / 2, H, rt) });
    edges.push({ from: bot(0), to: top(0) }, { from: bot(2), to: top(2) });
    const fwd = (edge: number): BrepEdgeUse => ({ edge, reversed: false });
    const rev = (edge: number): BrepEdgeUse => ({ edge, reversed: true });
    const seam0 = 8, seam2 = 9;
    const band = (a: number): FaceSurface => ({ kind: 'trimmed-patch', patch: { kind: 'nurbs-surface-bicubic', surface: halfBand(a) }, reversed: false });
    const faces: BrepShellSpec['faces'] = [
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

const shellSums = (mesh: HalfEdgeMesh, o: Vector3) => {
    const vec = new Vector3();
    let q = 0, flux = 0;
    for (const f of mesh.faces.values()) {
        const m = computeFaceMoments(mesh, f, o);
        vec.add(new Vector3(m[M_VEC], m[M_VEC + 1], m[M_VEC + 2]));
        q += m[M_Q];
        flux += computeFaceFlux(mesh, f, o);
    }
    return { vec, volume: q / 3, fluxVolume: flux / 3 };
};

describe('trimmed-patch moments close on the edges', () => {
    it('a rim off the bands by 1e-5 of R: Σ vector area is 0 and the volume is the same about any origin', () => {
        const mesh = cylinder(1e-5);
        expect([...mesh.faces.values()].filter((f) => f.surface.kind === 'trimmed-patch')).toHaveLength(2);
        // Without the strips: Σ ∬ dA⃗ = π((R(1 + ε))² − R²) ẑ ≈ 1.1e-4.
        const a = shellSums(mesh, new Vector3(0.1, -0.2, 0.3));
        const b = shellSums(mesh, new Vector3(-4, 7, -5));
        expect(a.vec.length()).toBeLessThan(1e-9);
        expect(Math.abs(a.volume - b.volume)).toBeLessThan(1e-9);
        expect(Math.abs(a.fluxVolume - b.fluxVolume)).toBeLessThan(1e-9);
        expect(Math.abs(a.volume - a.fluxVolume)).toBeLessThan(1e-9);
        // The bands and the flat strip out to the rim: the cylinder's πR²H.
        const v = Math.PI * R * R * H;
        expect(Math.abs(a.volume - v) / v).toBeLessThan(1e-9);
    });

    it('on the surface (ε = 0) the strips add nothing: the volume is πR²H', () => {
        const mesh = cylinder(0);
        const a = shellSums(mesh, new Vector3(0.1, -0.2, 0.3));
        expect(a.vec.length()).toBeLessThan(1e-10);
        expect(Math.abs(a.volume - Math.PI * R * R * H) / (Math.PI * R * R * H)).toBeLessThan(1e-9);
    });

    it('a flat patch trimmed to a circle of rational arcs is πr², its vector area πr² ẑ', () => {
        const r = 0.37;
        const controls: Vector3[] = [], weights: number[] = [];
        for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) { controls.push(new Vector3(-1 + (2 * i) / 3, -1 + (2 * j) / 3, 0)); weights.push(1); }
        const patch: NurbsSurfaceBicubic = { degreeU: 3, degreeV: 3, countU: 4, countV: 4, controls, weights, knotsU: [0, 0, 0, 0, 1, 1, 1, 1], knotsV: [0, 0, 0, 0, 1, 1, 1, 1] };
        const vertices = [0, 1, 2, 3].map((k) => new Vector3(r * Math.cos((k * Math.PI) / 2), r * Math.sin((k * Math.PI) / 2), 0));
        const edges = [0, 1, 2, 3].map((k) => ({ from: k, to: (k + 1) % 4, curve: arc((k * Math.PI) / 2, 0, r) }));
        const mesh = new HalfEdgeMesh();
        const built = buildBrepShell(mesh, {
            vertices, edges,
            faces: [{ surface: { kind: 'trimmed-patch', patch: { kind: 'nurbs-surface-bicubic', surface: patch }, reversed: false }, loops: [[0, 1, 2, 3].map((edge) => ({ edge, reversed: false }))] }],
        });
        if (isBrepShellRefusal(built)) throw new Error(built.detail);
        const face = [...mesh.faces.values()].find((f) => f.surface.kind === 'trimmed-patch')!;
        const exact = Math.PI * r * r;
        expect(Math.abs(computeFaceSurfaceArea(mesh, face) - exact) / exact).toBeLessThan(1e-8);
        const m = computeFaceMoments(mesh, face, new Vector3(0.3, 0.2, -0.4));
        expect(Math.abs(Math.abs(m[M_VEC + 2]) - exact) / exact).toBeLessThan(1e-8);
    });
});
