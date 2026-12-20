/**
 * ADR-106 Phase 3 — a Boolean between two curved walls keeps both of
 * them curved. The re-fit puts each cut vertex on the curve the two
 * surfaces share and turns each run of chords between the two re-fitted
 * faces into `surface-intersection` edges.
 *
 * Ground truth is the hosts' own implicit equations (`offWall`: distance
 * from the analytic cylinder), not the evaluator that placed the points.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { validateMesh, computeSignedVolume } from '../half-edge/MeshValidator';
import { tessellateHalfEdge } from '../half-edge/EdgeTessellation';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { meshDifference, meshIntersection, meshUnion, type BooleanResult } from './MeshBoolean';
import type { TrimmedRailRefitReport } from './TrimmedRailRefit';
import { emptyRefitReport } from './RefitReportStart';
import { localBox, monogonHost, type RefitHost } from './TrimmedRailRefit.testutil';
import { halfEdgeToMeshGL } from '../half-edge/MeshGLConverter';

beforeAll(async () => { await loadDevelopedArcEvaluator(); });

const T = 120_000;

interface Setup { name: string; big: () => RefitHost; small: () => RefitHost; scale: number }

/** A large cylinder and a smaller one through its wall, clear of both caps. */
function crossing(name: string, k: number, origin: Vector3, tilt: number): Setup {
    const spin = new Vector3(1, 2, 3).normalize();
    const D = (x: number, y: number, z: number) => new Vector3(x, y, z).applyAxisAngle(spin, tilt);
    const P = (x: number, y: number, z: number) => D(x, y, z).multiplyScalar(k).add(origin);
    return {
        name,
        scale: 16 * k + origin.length(),
        big: () => monogonHost('big', { radius: 5 * k, height: 8 * k, center: P(0, 0, 0), axis: D(0, 0, 1) }),
        small: () => monogonHost('small', { radius: 1.5 * k, height: 16 * k, center: P(-8, 0.4, 4.2), axis: D(1, 0, 0) }),
    };
}

const SETUPS: Setup[] = [
    crossing('axis-aligned', 1, new Vector3(), 0),
    crossing('rotated, off-origin', 1, new Vector3(40, -25, 12), 0.7),
    crossing('building scale, rotated, off-origin', 25, new Vector3(300, -200, 40), 1.9),
    // A 1 cm cylinder crossed by a 3 mm one: the BSP's band follows the
    // operands' size below one unit (`BooleanScale.ts`); an absolute
    // micron folded the Union's cut loop back on itself.
    crossing('centimeter scale', 0.002, new Vector3(), 0),
    crossing('centimeter scale, rotated, off-origin', 0.002, new Vector3(0.3, -0.2, 0.05), 1.1),
    // A 0.5 mm cylinder crossed by a 0.15 mm one. The zero-area floor
    // on a triangle (`booleanZeroCross`) scales with the operands as an
    // area: absolute, it dropped the rim slivers of the cut walls, and
    // cutting the Difference again came out open.
    crossing('sub-millimeter', 0.0001, new Vector3(), 0),
    crossing('sub-millimeter, rotated, off-origin', 0.0001, new Vector3(0.015, -0.01, 0.0025), 1.1),
];

function run(
    op: (a: HalfEdgeMesh, b: HalfEdgeMesh, o: object) => BooleanResult, a: RefitHost, b: RefitHost,
): { mesh: HalfEdgeMesh; report: TrimmedRailRefitReport } {
    const report = emptyRefitReport();
    const r = op(a.mesh, b.mesh, { refitCurvedFaces: true, refitReport: report });
    if (!r.ok) throw new Error(`Boolean failed: ${r.reason}`);
    return { mesh: r.mesh, report };
}

const kinds = (mesh: HalfEdgeMesh): Record<string, number> => {
    const out: Record<string, number> = {};
    for (const f of mesh.faces.values()) out[f.surface.kind] = (out[f.surface.kind] ?? 0) + 1;
    return out;
};
const curveEdges = (mesh: HalfEdgeMesh) =>
    [...mesh.halfEdges.values()].filter((h) => h.curve.type === 'surface-intersection');

/** Every point of every intersection edge is on both analytic cylinders. */
function expectOnBothWalls(mesh: HalfEdgeMesh, a: RefitHost, b: RefitHost, tol: number): void {
    const edges = curveEdges(mesh);
    expect(edges.length).toBeGreaterThan(0);
    for (const h of edges) {
        expect(h.twin!.curve).toBe(h.curve);
        expect(h.twin!.vertex).not.toBe(h.vertex);
        for (const p of tessellateHalfEdge(h, 1e-4 * a.scale, mesh)) {
            expect(Math.abs(a.offWall(p))).toBeLessThan(tol);
            expect(Math.abs(b.offWall(p))).toBeLessThan(tol);
        }
    }
}

describe.each(SETUPS)('two crossed cylinders keep both walls curved — $name', (setup) => {
    it('subtract: four faces, four intersection edges, nothing left faceted', () => {
        const big = setup.big(), small = setup.small();
        const { mesh, report } = run(meshDifference, big, small);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(report.bailed).toEqual([]);
        expect(report.stillFacetedCount).toBe(0);
        expect(report.curvedFacetCount).toBeGreaterThan(50);
        // Two caps, the wall with two holes in it, and the tunnel.
        expect(mesh.faces.size).toBe(4);
        // Both walls are `trimmed-rail`: a wall that meets another curved
        // wall is not handed back as a `ruled` grid face (see `describe`).
        expect(kinds(mesh)).toEqual({ planar: 2, 'trimmed-rail': 2 });
        const holes = [...mesh.faces.values()].map((f) => f.innerLoops.length).sort();
        expect(holes).toEqual([0, 0, 0, 2]);
        // Each of the two closed curves is two edges.
        expect(curveEdges(mesh)).toHaveLength(8);
        expectOnBothWalls(mesh, big, small, 1e-9 * setup.scale);
        // Every vertex of a curve is on both walls too.
        for (const h of curveEdges(mesh)) {
            expect(Math.abs(big.offWall(h.vertex.position))).toBeLessThan(1e-9 * setup.scale);
            expect(Math.abs(small.offWall(h.vertex.position))).toBeLessThan(1e-9 * setup.scale);
        }
    }, T);

    it('subtract: the same solid as the faceted Boolean, to within its facets', () => {
        const curved = run(meshDifference, setup.big(), setup.small()).mesh;
        const flat = meshDifference(setup.big().mesh, setup.small().mesh);
        if (!flat.ok) throw new Error('faceted Boolean failed');
        expect(flat.mesh.faces.size).toBeGreaterThan(50);
        // The corner-polygon volume of the curved result is meaningless
        // (its faces are not polygons), so compare what both are made of:
        // closed shells, one component, the same genus.
        const euler = (m: HalfEdgeMesh): number => {
            let loops = 0;
            for (const f of m.faces.values()) loops += f.innerLoops.length;
            return m.vertices.size - m.halfEdges.size / 2 + m.faces.size - loops;
        };
        expect(euler(curved)).toBe(euler(flat.mesh));
        expect(Math.sign(computeSignedVolume(flat.mesh))).toBe(1);
    }, T);

    it('union and intersect keep the curve too', () => {
        for (const op of [meshUnion, meshIntersection]) {
            const big = setup.big(), small = setup.small();
            const { mesh, report } = run(op, big, small);
            expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
            expect(report.stillFacetedCount).toBe(0);
            expect(curveEdges(mesh).length).toBeGreaterThanOrEqual(8);
            expect(Object.keys(kinds(mesh)).every((k) => ['planar', 'ruled', 'trimmed-rail'].includes(k))).toBe(true);
            expectOnBothWalls(mesh, big, small, 1e-9 * setup.scale);
        }
    }, T);

    it('the result renders watertight: the two walls share every sample along their curve', () => {
        const { mesh } = run(meshDifference, setup.big(), setup.small());
        const gl = halfEdgeToMeshGL(mesh, 0);
        expect(gl.triVerts.length / 3).toBeGreaterThan(100);
        const seen = new Set<string>();
        for (let k = 0; k < gl.triVerts.length; k += 3) {
            for (let e = 0; e < 3; e++) seen.add(`${gl.triVerts[k + e]}>${gl.triVerts[k + (e + 1) % 3]}`);
        }
        let open = 0;
        for (const key of seen) {
            const [a, b] = key.split('>');
            if (!seen.has(`${b}>${a}`)) open++;
        }
        expect(open).toBe(0);
    }, T);

    it('the result can be cut again, and keeps its curves', () => {
        const big = setup.big(), small = setup.small();
        const first = run(meshDifference, big, small).mesh;
        // A box through the wall, clear of the tunnel.
        const inv = big.frame.clone();
        const k = big.radius / 5;
        const box = localBox(big, new Vector3(-1 * k, -6 * k, 5.9 * k), new Vector3(1 * k, -3.5 * k, 7.5 * k));
        void inv;
        const report = emptyRefitReport();
        const r = meshDifference(first, box, { refitCurvedFaces: true, refitReport: report });
        if (!r.ok) throw new Error(`second Boolean failed: ${r.reason}`);
        expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(report.stillFacetedCount).toBe(0);
        expect(curveEdges(r.mesh)).toHaveLength(8);
        expectOnBothWalls(r.mesh, big, small, 1e-9 * setup.scale);
    }, T);

    it('the result saves and loads, and is still valid', () => {
        const { mesh } = run(meshDifference, setup.big(), setup.small());
        const copy = new HalfEdgeMesh();
        copy.fromJSON(JSON.parse(JSON.stringify(mesh.toJSON())));
        expect(validateMesh(copy, '+1', { expectClosed: true })).toEqual([]);
        expect(curveEdges(copy)).toHaveLength(8);
        expect(JSON.stringify(copy.toJSON())).toBe(JSON.stringify(mesh.toJSON()));
    }, T);
});

describe('two curved walls — the awkward placements', () => {
    it('a bore straight through the axis: both holes are intersection curves, none is mistaken for a circle', () => {
        // On the axis the two kept vertices of each loop sit at one
        // position along the bore. A run already restored from the other
        // face must not be re-read as a circular section of the bore.
        const drum = monogonHost('drum', { radius: 2, height: 4 });
        const bore = monogonHost('bore', { radius: 0.6, height: 6, center: new Vector3(-3, 0, 2), axis: new Vector3(1, 0, 0) });
        const { mesh, report } = run(meshDifference, drum, bore);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(report.bailed).toEqual([]);
        expect(mesh.faces.size).toBe(4);
        expect(curveEdges(mesh)).toHaveLength(8);
        // The only arcs are the two cap rims.
        const arcs = [...mesh.halfEdges.values()].filter((h) => h.curve.type === 'arc');
        expect(arcs).toHaveLength(4);
        expectOnBothWalls(mesh, drum, bore, 1e-9 * drum.scale);
    }, T);

    it('a symmetric union, where the Boolean leaves slivers lying on both walls', () => {
        const a = monogonHost('upright', { radius: 5, height: 8 });
        const b = monogonHost('crossing', { radius: 3, height: 16, center: new Vector3(0, -8, 4), axis: new Vector3(0, 1, 0) });
        const { mesh, report } = run(meshUnion, a, b);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(report.bailed).toEqual([]);
        expect(report.stillFacetedCount).toBe(0);
        expect(mesh.faces.size).toBe(7);
        expect(curveEdges(mesh)).toHaveLength(8);
        expectOnBothWalls(mesh, a, b, 1e-9 * a.scale);
    }, T);

    it('a bore through the rim: the curve ends where the two walls and the cap meet', () => {
        const big = monogonHost('big', { radius: 5, height: 8 });
        const bore = monogonHost('bore', { radius: 1.5, height: 16, center: new Vector3(-8, 0.4, 7.4), axis: new Vector3(1, 0, 0) });
        const { mesh, report } = run(meshDifference, big, bore);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(report.bailed).toEqual([]);
        expect(report.stillFacetedCount).toBe(0);
        expect(mesh.faces.size).toBeLessThanOrEqual(6);
        const edges = curveEdges(mesh);
        expect(edges.length).toBeGreaterThanOrEqual(4);
        expectOnBothWalls(mesh, big, bore, 1e-9 * big.scale);
        // Each curve runs from the rim to the rim: its ends are on the top
        // cap's plane (z = 8), on the wall and on the bore, all at once.
        const ends = new Set<string>();
        for (const h of edges) {
            const p = h.vertex.position;
            if (Math.abs(p.z - 8) < 1e-9 * big.scale) {
                ends.add(h.vertex.id);
                expect(Math.abs(big.offWall(p))).toBeLessThan(1e-9 * big.scale);
                expect(Math.abs(bore.offWall(p))).toBeLessThan(1e-9 * big.scale);
            }
        }
        expect(ends.size).toBe(4);
    }, T);
});

describe('two curved walls — where their curve crosses itself (ADR-106 D6)', () => {
    it('equal cylinders on crossing axes: the corners go where the walls touch, and every face stays curved', () => {
        // The curve the walls share is two ellipses crossing where the
        // walls are tangent. The corner there goes to the crossing
        // (`SharedCurveCrossing.ts`); each run either side is the shared
        // curve or one ellipse (`SectionEllipseRun.ts`). These used to stay
        // faceted.
        const a = monogonHost('a', { radius: 5, height: 16, center: new Vector3(0, 0, -8) });
        const b = monogonHost('b', { radius: 5, height: 16, center: new Vector3(-8, 0, 0), axis: new Vector3(1, 0, 0) });
        const { mesh, report } = run(meshUnion, a, b);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(report.bailed).toEqual([]);
        expect(report.stillFacetedCount).toBe(0);
        expect(curveEdges(mesh).length).toBeGreaterThan(0);
        const volume = 2 * Math.PI * 25 * 16 - (16 / 3) * 125;
        expect(Math.abs(computeSignedVolume(mesh) - volume) / volume).toBeLessThan(1e-3);
    }, T);

    // Two walls extruded the same way (parallel rulings) used to stay
    // faceted here (`curved-neighbor-with-parallel-rulings`); ADR-108 K4
    // keeps them curved: `TrimmedRailRefit.k4.test.ts`.
});
