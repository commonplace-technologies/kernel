/**
 * ADR-108 K7 — one general imprint: curves lying on faces become edges,
 * faces they cross become pieces, closed curves become islands, pierces
 * become vertices.
 *
 * Ground truth is the fixtures' own equations (planes, cylinders, the
 * bilinear patch), in the fixture's local frame; areas are closed forms or
 * an independent quadrature, never the production area. Every test runs in
 * three frames (axis-aligned; skew and off-origin; building scale, tilted
 * and off-origin) and checks the mesh with validator rules 20, 22 and 23 on.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge } from './HalfEdgeMesh';
import type { ArcCurve, BezierCurve, RationalBezierCubic } from './EdgeCurve';
import { pointOnArc } from '../math/ArcMath';
import { validateMesh } from './MeshValidator';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { sampleHalfEdgeUniform } from './EdgeTessellation';
import { TRIMMED_RAIL_IMPL } from './TrimmedRail';
import { halfEdgeToMeshGL } from './MeshGLConverter';
import { faceFillTriangles } from './FaceFillTriangles';
import { computeFaceSurfaceArea } from './FaceArea';
import { eulerCounts } from './ImprintMonogon.testutil';
import { buildMonogonSolid } from './DevelopedArcTrim.testutil';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { loadFaceIntersectionSolver } from '../math/FaceIntersection';
import { intersectCurveFace } from '../math/CurveSurfaceIntersection';
import { FRAMES, handFace, type Frame } from '../math/CurveSurfaceIntersection.testutil';
import {
    IntersectAndImprintRejection, imprint, imprintWirePierces, intersectAndImprint, type IntersectAndImprintResult,
} from './Imprint';
import { deviationOf } from './RenderDeviation';

/** A 5 mm chord: the bound this test was written against (the old absolute
 * render deviation); every curve here is drawn finer, at 1e-3 of its size. */
const CHORD_5MM = 5e-3;

beforeAll(async () => {
    await Promise.all([loadDevelopedArcEvaluator(), loadCurveIntersectionSolver(), loadFaceIntersectionSolver()]);
});

// ─── Helpers ─────────────────────────────────────────────────────────

const OPTS = { checkCoplanarFold: true, checkLoopMembership: true, checkFaceLiveness: true } as const;

/** Connected components, by union of each edge's two vertices. */
function components(mesh: HalfEdgeMesh): number {
    const parent = new Map<string, string>();
    const find = (x: string): string => {
        while (parent.get(x) !== x) x = parent.get(x)!;
        return x;
    };
    for (const v of mesh.vertices.keys()) parent.set(v, v);
    for (const h of mesh.halfEdges.values()) {
        if (!h.twin) continue;
        const a = find(h.vertex.id), b = find(h.twin.vertex.id);
        if (a !== b) parent.set(a, b);
    }
    return new Set([...parent.keys()].map(find)).size;
}

function topo(mesh: HalfEdgeMesh) {
    const { V, E, F, H } = eulerCounts(mesh);
    return { V, E, F, H, C: components(mesh) };
}

/** A point in frame `f`'s local coordinates. */
function toLocal(f: Frame, p: Vector3): Vector3 {
    const q = p.clone().sub(f.map(new Vector3()));
    return new Vector3(
        q.dot(f.dir(new Vector3(1, 0, 0))), q.dot(f.dir(new Vector3(0, 1, 0))), q.dot(f.dir(new Vector3(0, 0, 1))),
    ).divideScalar(f.k);
}

const v3 = (x: number, y: number, z: number) => new Vector3(x, y, z);

const planarFace = (mesh: HalfEdgeMesh, f: Frame, pts: Vector3[], holes: Vector3[][] = []): Face =>
    handFace(mesh, pts.map((p) => f.map(p)), () => ({ kind: 'planar' }), { holes: holes.map((h) => h.map((p) => f.map(p))) });

/** The bilinear patch over [-2, 2]² with corner heights 0, 0.9, -0.7, 0.5 (local): z(x, y). */
const SADDLE = [0, 0.9, -0.7, 0.5];
function saddleZ(x: number, y: number): number {
    const s = (x + 2) / 4, t = (y + 2) / 4;
    const [z00, z10, z11, z01] = SADDLE;
    return z00 * (1 - s) * (1 - t) + z10 * s * (1 - t) + z11 * s * t + z01 * (1 - s) * t;
}
function saddleGrad(x: number, y: number): [number, number] {
    const s = (x + 2) / 4, t = (y + 2) / 4;
    const [z00, z10, z11, z01] = SADDLE;
    const zs = -z00 * (1 - t) + z10 * (1 - t) + z11 * t - z01 * t;
    const zt = -z00 * (1 - s) - z10 * s + z11 * s + z01 * (1 - s);
    return [zs / 4, zt / 4];
}
/** The saddle as a ruled face (its two straight rails are opposite sides). */
function saddle(mesh: HalfEdgeMesh, f: Frame): Face {
    const P = (x: number, y: number) => f.map(v3(x, y, saddleZ(x, y)));
    return handFace(mesh, [P(-2, -2), P(2, -2), P(2, 2), P(-2, 2)], (ring) => ({ kind: 'ruled', railA: ring[0], railB: ring[2] }));
}
/** Surface area of the saddle over a region of (x, y), local units, by a midpoint quadrature. */
function saddleArea(inside: (x: number, y: number) => boolean, n = 800): number {
    let a = 0;
    const h = 4 / n;
    for (let i = 0; i < n; i++) {
        for (let j = 0; j < n; j++) {
            const x = -2 + (i + 0.5) * h, y = -2 + (j + 0.5) * h;
            if (!inside(x, y)) continue;
            const [zx, zy] = saddleGrad(x, y);
            a += Math.sqrt(1 + zx * zx + zy * zy) * h * h;
        }
    }
    return a;
}

/** Shoelace area (local units) of a flat face with straight edges, on two local axes. */
function flatArea(mesh: HalfEdgeMesh, f: Frame, face: Face, axes: [0 | 1 | 2, 0 | 1 | 2]): number {
    const ring = (edges: HalfEdge[]): number => {
        const pts = edges.map((h) => toLocal(f, h.vertex.position).toArray());
        let a = 0;
        for (let i = 0; i < pts.length; i++) {
            const p = pts[i], q = pts[(i + 1) % pts.length];
            a += p[axes[0]] * q[axes[1]] - q[axes[0]] * p[axes[1]];
        }
        return a / 2;
    };
    let total = Math.abs(ring(mesh.getFaceHalfEdges(face)));
    for (let i = 0; i < face.innerLoops.length; i++) total -= Math.abs(ring(mesh.getFaceHalfEdges(face, i)));
    return total;
}

/** Newell area of a dense closed polyline. */
function polylineArea(pts: Vector3[]): number {
    const n = new Vector3();
    for (let i = 0; i < pts.length; i++) n.add(new Vector3().crossVectors(pts[i], pts[(i + 1) % pts.length]));
    return n.length() / 2;
}

const piecesOf = (r: IntersectAndImprintResult, face: Face): Face[] => r.cut.find((c) => c.faceId === face.id)?.pieces ?? [];
const cutEdgesOf = (r: IntersectAndImprintResult, face: Face): HalfEdge[] =>
    (r.cut.find((c) => c.faceId === face.id)?.edges ?? []).filter((h) => !wiresOf(r, face).includes(h));
const wiresOf = (r: IntersectAndImprintResult, face: Face): HalfEdge[] => r.cut.find((c) => c.faceId === face.id)?.wires ?? [];
const bytes = (m: HalfEdgeMesh): string => JSON.stringify(m.toJSON());

/**
 * The wall of a monogon cylinder (radius 1, height `H`, local units) is
 * now two closed bands divided at mean height `zCut`: each `ruled` between
 * two self-loop rails, a four-edge loop, the lateral area 2π·z and
 * 2π·(H − z) (a plane's tilt averages out round the axis).
 */
function expectTwoBands(mesh: HalfEdgeMesh, r: IntersectAndImprintResult, wall: Face, zCut: number, H: number, k: number): void {
    const bands = piecesOf(r, wall);
    expect(bands).toHaveLength(2);
    expect(bands).toContain(wall);
    for (const b of bands) {
        expect(b.surface.kind).toBe('ruled');
        if (b.surface.kind !== 'ruled') return;
        expect(mesh.getFaceHalfEdges(b)).toHaveLength(4);
        for (const rail of [b.surface.railA, b.surface.railB]) {
            expect(rail.twin!.vertex).toBe(rail.vertex);
            expect(mesh.getFaceHalfEdges(b)).toContain(rail);
        }
    }
    const areas = bands.map((b) => computeFaceSurfaceArea(mesh, b) / (k * k)).sort((x, y) => x - y);
    const lo = Math.min(zCut, H - zCut), hi = Math.max(zCut, H - zCut);
    expect(areas[0]).toBeCloseTo(2 * Math.PI * lo, 8);
    expect(areas[1]).toBeCloseTo(2 * Math.PI * hi, 8);
}

// ─── Intersect and imprint ───────────────────────────────────────────

describe.each(FRAMES)('imprint — $name', (f) => {
    const k = f.k;

    it('two flat strips crossing: each is cut in two along the line they share', () => {
        const mesh = new HalfEdgeMesh();
        const a = planarFace(mesh, f, [v3(-3, -1, 0), v3(3, -1, 0), v3(3, 1, 0), v3(-3, 1, 0)]);
        const b = planarFace(mesh, f, [v3(0.4, -1, -2), v3(0.4, 1, -2), v3(0.4, 1, 2), v3(0.4, -1, 2)]);
        expect(topo(mesh)).toEqual({ V: 8, E: 8, F: 2, H: 0, C: 2 });
        const r = intersectAndImprint(mesh, a, b);
        expect(r.notCut).toEqual([]);
        expect(topo(mesh)).toEqual({ V: 12, E: 14, F: 4, H: 0, C: 2 });
        for (const h of [...cutEdgesOf(r, a), ...cutEdgesOf(r, b)]) {
            expect(h.curve.type).toBe('line');
            for (const p of [h.vertex.position, h.twin!.vertex.position]) {
                const q = toLocal(f, p);
                expect(Math.abs(q.z)).toBeLessThan(1e-9);
                expect(Math.abs(q.x - 0.4)).toBeLessThan(1e-9);
            }
        }
        const areasA = piecesOf(r, a).map((x) => flatArea(mesh, f, x, [0, 1])).sort((x, y) => x - y);
        expect(areasA[0]).toBeCloseTo(5.2, 9);
        expect(areasA[1]).toBeCloseTo(6.8, 9);
        for (const x of piecesOf(r, b)) expect(flatArea(mesh, f, x, [1, 2])).toBeCloseTo(4, 9);
        expect(validateMesh(mesh, undefined, OPTS)).toEqual([]);
    });

    it('a holed plate: the piece that holds the hole keeps it', () => {
        const mesh = new HalfEdgeMesh();
        const plate = planarFace(mesh, f, [v3(-3, -3, 0), v3(3, -3, 0), v3(3, 3, 0), v3(-3, 3, 0)],
            [[v3(1.5, 1.5, 0), v3(2.5, 1.5, 0), v3(2.5, 2.5, 0), v3(1.5, 2.5, 0)]]);
        const wall = planarFace(mesh, f, [v3(0.4, -4, -1), v3(0.4, 4, -1), v3(0.4, 4, 1), v3(0.4, -4, 1)]);
        expect(topo(mesh)).toEqual({ V: 12, E: 12, F: 2, H: 1, C: 3 });
        const r = intersectAndImprint(mesh, plate, wall);
        expect(r.notCut).toEqual([]);
        // The plate is cut; on the wall the line stops inside, so it lies
        // there as a wire of its own (ADR-109: detached), its ends free.
        expect(topo(mesh)).toEqual({ V: 16, E: 16, F: 3, H: 1, C: 4 });
        const [wire] = wiresOf(r, wall);
        expect(wire.face).toBeNull();
        expect(wire.twin!.face).toBeNull();
        for (const p of [wire.vertex.position, wire.twin!.vertex.position]) {
            const q = toLocal(f, p);
            expect(Math.abs(q.x - 0.4)).toBeLessThan(1e-9);
            expect(Math.abs(q.z)).toBeLessThan(1e-9);
            expect(Math.abs(Math.abs(q.y) - 3)).toBeLessThan(1e-9);
        }
        expect(wall.innerLoops).toHaveLength(0);
        expect(mesh.getFaceHalfEdges(wall)).toHaveLength(4);
        const pieces = piecesOf(r, plate);
        expect(pieces).toHaveLength(2);
        const holed = pieces.find((x) => x.innerLoops.length === 1)!;
        const plain = pieces.find((x) => x.innerLoops.length === 0)!;
        expect(flatArea(mesh, f, holed, [0, 1])).toBeCloseTo(2.6 * 6 - 1, 9);
        expect(flatArea(mesh, f, plain, [0, 1])).toBeCloseTo(3.4 * 6, 9);
        expect(validateMesh(mesh, undefined, OPTS)).toEqual([]);
    });

    it('a flat plate through a cylinder: the plate gets the circle as an island, and the wall is two bands', () => {
        const { mesh, wall } = buildMonogonSolid({ center: f.map(new Vector3()), axis: f.dir(v3(0, 0, 1)), radius: k, height: 2 * k });
        const plate = planarFace(mesh, f, [v3(-3, -3, 0.7), v3(3, -3, 0.7), v3(3, 3, 0.7), v3(-3, 3, 0.7)]);
        const before = topo(mesh);
        const r = intersectAndImprint(mesh, plate, wall);
        expect(r.notCut).toEqual([]);
        // The island's ring is a new edge component (as every hole ring is);
        // the wall's seam is split where the circle crosses it, and the
        // circle is a self-loop there.
        expect(topo(mesh)).toEqual({ V: before.V + 2, E: before.E + 3, F: before.F + 2, H: before.H + 1, C: before.C + 1 });
        expectTwoBands(mesh, r, wall, 0.7, 2, k);
        const [rim] = cutEdgesOf(r, plate);
        expect(rim.curve.type).toBe('arc');
        if (rim.curve.type !== 'arc') return;
        // The circle of radius R: its disc is π R².
        expect(rim.curve.radius / k).toBeCloseTo(1, 12);
        for (const p of sampleHalfEdgeUniform(rim, 33, mesh)) {
            const q = toLocal(f, p);
            expect(Math.abs(Math.hypot(q.x, q.y) - 1)).toBeLessThan(1e-9);
            expect(Math.abs(q.z - 0.7)).toBeLessThan(1e-9);
        }
        expect(plate.innerLoops).toHaveLength(1);
        expect(validateMesh(mesh, undefined, OPTS)).toEqual([]);
    });

    it('a tilted plate through a cylinder: an elliptical island whose rim is exact on both surfaces', () => {
        const { mesh, wall } = buildMonogonSolid({ center: f.map(new Vector3()), axis: f.dir(v3(0, 0, 1)), radius: k, height: 2 * k });
        // z = 0.7 + 0.1 x.
        const plate = planarFace(mesh, f, [v3(-3, -3, 0.4), v3(3, -3, 1.0), v3(3, 3, 1.0), v3(-3, 3, 0.4)]);
        const before = topo(mesh);
        const r = intersectAndImprint(mesh, plate, wall);
        expect(r.notCut).toEqual([]);
        // The island is one whole ellipse on the plate, as a circle's is
        // (`imprintMonogon`) and a drawn ellipse's (`EllipseDraw`): one
        // vertex on the wall's seam, not two halves.
        expect(topo(mesh)).toEqual({ V: before.V + 2, E: before.E + 3, F: before.F + 2, H: before.H + 1, C: before.C + 1 });
        // ADR-106 Q4 (2026-10-05): a plane's elliptic cut is an ellipse edge.
        expect(cutEdgesOf(r, plate).map((h) => h.curve.type)).toEqual(['ellipse']);
        // The wall is two bands, divided along the ellipse: the lower one
        // is 2πR · 0.7 (the plane's height averages 0.7 round the axis).
        expectTwoBands(mesh, r, wall, 0.7, 2, k);
        expect(cutEdgesOf(r, wall).map((h) => h.curve.type)).toEqual(['ellipse']);
        const island = piecesOf(r, plate).find((x) => x !== plate)!;
        const dense: Vector3[] = [];
        expect(island.outerLoop!.next).toBe(island.outerLoop);
        for (const h of [island.outerLoop!]) {
            const pts = sampleHalfEdgeUniform(h, 401, mesh);
            for (const p of pts) {
                const q = toLocal(f, p);
                expect(Math.abs(Math.hypot(q.x, q.y) - 1)).toBeLessThan(1e-9);
                expect(Math.abs(q.z - 0.7 - 0.1 * q.x)).toBeLessThan(1e-9);
            }
            dense.push(...pts.slice(0, -1).map((p) => toLocal(f, p)));
        }
        // An ellipse with semi-axes R and R / cos θ: π R² √1.01.
        expect(polylineArea(dense) / (Math.PI * Math.sqrt(1.01))).toBeCloseTo(1, 4);
        expect(island.surface.kind).toBe('planar');
        // Drawn: the plate's triangles (holed plate plus island) cover the
        // whole plate, 36 √1.01, with nothing over the hole twice.
        const gl = halfEdgeToMeshGL(mesh, 0);
        const P = (i: number) => toLocal(f, new Vector3(
            gl.vertProperties[i * gl.numProp], gl.vertProperties[i * gl.numProp + 1], gl.vertProperties[i * gl.numProp + 2],
        ));
        let plateArea = 0;
        for (let t = 0; t < gl.triVerts.length; t += 3) {
            const [a, b, c] = [P(gl.triVerts[t]), P(gl.triVerts[t + 1]), P(gl.triVerts[t + 2])];
            if (![a, b, c].every((q) => Math.abs(q.z - 0.7 - 0.1 * q.x) < 1e-4)) continue;
            plateArea += new Vector3().crossVectors(b.clone().sub(a), c.clone().sub(a)).length() / 2;
        }
        expect(plateArea / (36 * Math.sqrt(1.01))).toBeCloseTo(1, 6);
        // And the viewport fill: the island and the plate around it.
        const fillArea = (face: Face): number => {
            const t = faceFillTriangles(mesh, face)!;
            let a = 0;
            for (let i = 0; i < t.length; i += 9) {
                const [p, q, r2] = [0, 3, 6].map((o) => toLocal(f, new Vector3(t[i + o], t[i + o + 1], t[i + o + 2])));
                a += new Vector3().crossVectors(q.clone().sub(p), r2.clone().sub(p)).length() / 2;
            }
            return a;
        };
        // Within the render chord budget: the rim is drawn as chords with a
        // sagitta of at most the rim's own deviation (an area deficit under
        // perimeter × deviation).
        const budget = 2 * Math.PI * 1.01 * deviationOf(island.outerLoop!) / k;
        expect(Math.abs(fillArea(island) - Math.PI * Math.sqrt(1.01))).toBeLessThan(budget);
        expect(Math.abs(fillArea(plate) - (36 - Math.PI) * Math.sqrt(1.01))).toBeLessThan(budget);
        expect(validateMesh(mesh, undefined, OPTS)).toEqual([]);
    });

    it('a flat plate across a twisted sheet: the sheet is cut along both branches of the hyperbola', () => {
        const mesh = new HalfEdgeMesh();
        const sheet = saddle(mesh, f);
        const plate = planarFace(mesh, f, [v3(-3, -3, 0.2), v3(3, -3, 0.2), v3(3, 3, 0.2), v3(-3, 3, 0.2)]);
        const r = intersectAndImprint(mesh, plate, sheet);
        expect(r.notCut).toEqual([]);
        // On the plate both branches stop inside: two wires lying in it.
        expect(topo(mesh)).toEqual({ V: 16, E: 16, F: 4, H: 0, C: 4 });
        expect(wiresOf(r, plate)).toHaveLength(2);
        for (const h of wiresOf(r, plate)) {
            expect(h.curve.type).toBe('surface-intersection');
            for (const p of sampleHalfEdgeUniform(h, 33, mesh)) {
                const q = toLocal(f, p);
                expect(Math.abs(q.z - 0.2)).toBeLessThan(1e-9);
                expect(Math.abs(q.z - saddleZ(q.x, q.y))).toBeLessThan(1e-9);
            }
        }
        for (const h of cutEdgesOf(r, sheet)) {
            expect(h.curve.type).toBe('surface-intersection');
            for (const p of sampleHalfEdgeUniform(h, 65, mesh)) {
                const q = toLocal(f, p);
                expect(Math.abs(q.z - 0.2)).toBeLessThan(1e-9);
                expect(Math.abs(q.z - saddleZ(q.x, q.y))).toBeLessThan(1e-9);
            }
        }
        const pieces = piecesOf(r, sheet);
        expect(pieces).toHaveLength(3);
        for (const x of pieces) expect(x.surface.kind).toBe('trimmed-rail');
        const area = (x: Face): number => TRIMMED_RAIL_IMPL.area(mesh, x)! / (k * k);
        const whole = saddleArea(() => true);
        expect(Math.abs(pieces.reduce((s, x) => s + area(x), 0) - whole) / whole).toBeLessThan(1e-4);
        // The saddle point (z ≈ 0.2143) is above the plate, so the part above
        // z = 0.2 is one piece holding both corners above it, (2, −2) and
        // (−2, 2); the part below is two.
        const holdsCornerAbove = (x: Face): boolean => mesh.getFaceHalfEdges(x).some((h) => {
            const q = toLocal(f, h.vertex.position);
            return Math.abs(Math.abs(q.x) - 2) < 1e-9 && Math.abs(q.x + q.y) < 1e-9;
        });
        const above = pieces.filter(holdsCornerAbove);
        expect(above).toHaveLength(1);
        const truthAbove = saddleArea((x, y) => saddleZ(x, y) > 0.2);
        expect(Math.abs(above.reduce((s, x) => s + area(x), 0) - truthAbove) / whole).toBeLessThan(2e-3);
        expect(validateMesh(mesh, undefined, OPTS)).toEqual([]);
    });

    it('a twisted sheet pierced by a pipe: the sheet gets the loop as an island, and the pipe\'s wall is two trimmed pieces along it', () => {
        const { mesh, wall } = buildMonogonSolid({
            center: f.map(v3(0.3, 0.2, -3)), axis: f.dir(v3(0, 0, 1)), radius: 0.6 * k, height: 6 * k,
        });
        const sheet = saddle(mesh, f);
        const before = topo(mesh);
        const r = intersectAndImprint(mesh, sheet, wall);
        // ADR-108 K7 (2026-10-15): the marched loop goes all the way round
        // the pipe once and divides its wall, where it was refused wraps-band.
        expect(r.notCut).toEqual([]);
        // The sheet: an island (two edges, a hole). The wall: its seam split,
        // the loop's half-way vertex, two edges, one more face.
        expect(topo(mesh)).toEqual({ V: before.V + 4, E: before.E + 5, F: before.F + 2, H: before.H + 1, C: before.C + 1 });
        const island = piecesOf(r, sheet).find((x) => x.innerLoops.length === 0)!;
        expect(island.surface.kind).toBe('trimmed-rail');
        expect(sheet.innerLoops).toHaveLength(1);
        for (const h of [island.outerLoop!, island.outerLoop!.next!]) {
            for (const p of sampleHalfEdgeUniform(h, 65, mesh)) {
                const q = toLocal(f, p);
                expect(Math.abs(Math.hypot(q.x - 0.3, q.y - 0.2) - 0.6)).toBeLessThan(1e-9);
                expect(Math.abs(q.z - saddleZ(q.x, q.y))).toBeLessThan(1e-9);
            }
        }
        const truth = saddleArea((x, y) => Math.hypot(x - 0.3, y - 0.2) < 0.6, 1600);
        expect(Math.abs(TRIMMED_RAIL_IMPL.area(mesh, island)! / (k * k) - truth) / truth).toBeLessThan(2e-3);
        // The wall: two trimmed-rail pieces on the pipe's rails, cut along
        // the same marched curve; the lower one is 0.6 ∫ (z_saddle + 3) dφ
        // round the pipe (a closed form in φ), the upper the rest.
        const bands = piecesOf(r, wall);
        expect(bands).toHaveLength(2);
        for (const b of bands) expect(b.surface.kind).toBe('trimmed-rail');
        const cut = cutEdgesOf(r, wall);
        expect(cut.map((h) => h.curve.type)).toEqual(['surface-intersection', 'surface-intersection']);
        for (const h of cut) {
            for (const p of sampleHalfEdgeUniform(h, 65, mesh)) {
                const q = toLocal(f, p);
                expect(Math.abs(Math.hypot(q.x - 0.3, q.y - 0.2) - 0.6)).toBeLessThan(1e-9);
                expect(Math.abs(q.z - saddleZ(q.x, q.y))).toBeLessThan(1e-9);
            }
        }
        const M = 20_000;
        let below = 0;
        for (let i = 0; i < M; i++) {
            const phi = (2 * Math.PI * (i + 0.5)) / M;
            below += 0.6 * (saddleZ(0.3 + 0.6 * Math.cos(phi), 0.2 + 0.6 * Math.sin(phi)) + 3) * (2 * Math.PI / M);
        }
        const whole = 2 * Math.PI * 0.6 * 6;
        const areas = bands.map((b) => TRIMMED_RAIL_IMPL.area(mesh, b)! / (k * k)).sort((x, y) => x - y);
        const want = [below, whole - below].sort((x, y) => x - y);
        // The fill's boundary is within the render deviation / 16 of the curves.
        for (let i = 0; i < 2; i++) expect(Math.abs(areas[i] - want[i])).toBeLessThan(16 * CHORD_5MM / 16 / k);
        expect(validateMesh(mesh, undefined, OPTS)).toEqual([]);
    });

    it('a second cut across the first splits the first cut\'s edge where they cross', () => {
        const mesh = new HalfEdgeMesh();
        const sheet = saddle(mesh, f);
        // x + 0.3 z = 0.2, and y − 0.4 z = −0.1.
        const w1 = planarFace(mesh, f, [v3(1.1, -3, -3), v3(1.1, 3, -3), v3(-0.7, 3, 3), v3(-0.7, -3, 3)]);
        const w2 = planarFace(mesh, f, [v3(-3, -1.3, -3), v3(3, -1.3, -3), v3(3, 1.1, 3), v3(-3, 1.1, 3)]);
        expect(topo(mesh)).toEqual({ V: 12, E: 12, F: 3, H: 0, C: 3 });
        const first = intersectAndImprint(mesh, sheet, w1);
        // The sheet is cut; on the wall the curve stops inside: a wire.
        expect(first.cut.map((c) => [c.faceId, c.wires.length])).toEqual([[sheet.id, 0], [w1.id, 1]]);
        expect(topo(mesh)).toEqual({ V: 16, E: 16, F: 4, H: 0, C: 4 });
        for (const piece of piecesOf(first, sheet)) {
            const done = intersectAndImprint(mesh, piece, w2);
            expect(done.cut.map((c) => c.faceId)).toEqual([piece.id, w2.id]);
        }
        // On w2 the two pieces' curves meet at the crossing: one run of two
        // wires through one vertex there.
        expect(topo(mesh)).toEqual({ V: 22, E: 23, F: 6, H: 0, C: 5 });
        // The crossing: one vertex of the sheet on both planes and on the
        // sheet, with four edges (and the wires' joint on w2 beside it).
        const sheetVerts = new Set([...mesh.faces.values()].filter((x) => x.surface.kind === 'trimmed-rail')
            .flatMap((x) => mesh.getFaceHalfEdges(x).map((h) => h.vertex)));
        const crossing = [...sheetVerts].filter((v) => {
            const q = toLocal(f, v.position);
            return Math.abs(q.x + 0.3 * q.z - 0.2) < 1e-9 && Math.abs(q.y - 0.4 * q.z + 0.1) < 1e-9;
        });
        expect(crossing).toHaveLength(1);
        const q = toLocal(f, crossing[0].position);
        expect(Math.abs(q.z - saddleZ(q.x, q.y))).toBeLessThan(1e-9);
        expect([...mesh.halfEdges.values()].filter((h) => h.vertex === crossing[0])).toHaveLength(4);
        const area = (x: Face): number => TRIMMED_RAIL_IMPL.area(mesh, x)! / (k * k);
        const sheetPieces = [...mesh.faces.values()].filter((x) => x.surface.kind === 'trimmed-rail');
        expect(sheetPieces).toHaveLength(4);
        const whole = saddleArea(() => true);
        expect(Math.abs(sheetPieces.reduce((s, x) => s + area(x), 0) - whole) / whole).toBeLessThan(1e-4);
        expect(validateMesh(mesh, undefined, OPTS)).toEqual([]);
    });

    it('a wire through a face is split where it pierces it (K2)', () => {
        const mesh = new HalfEdgeMesh();
        const plate = planarFace(mesh, f, [v3(-3, -3, 0), v3(3, -3, 0), v3(3, 3, 0), v3(-3, 3, 0)]);
        const a = mesh.addVertex(f.map(v3(0.3, 0.2, -1)));
        const b = mesh.addVertex(f.map(v3(0.9, -0.4, 1.5)));
        const wire = mesh.makeFaceEdge(a, b);
        const before = topo(mesh);
        const made = imprintWirePierces(mesh, wire, [plate]);
        expect(made).toHaveLength(1);
        expect(topo(mesh)).toEqual({ ...before, V: before.V + 1, E: before.E + 1 });
        // On the plate (z = 0) and on the line: 0.4 of the way from a to b.
        const q = toLocal(f, made[0].position);
        expect(Math.abs(q.z)).toBeLessThan(1e-9);
        expect(q.x).toBeCloseTo(0.3 + 0.6 * 0.4, 9);
        expect(q.y).toBeCloseTo(0.2 - 0.6 * 0.4, 9);
        expect(validateMesh(mesh, undefined, OPTS)).toEqual([]);
        // A wire that misses the trimmed face is left alone.
        const c = mesh.addVertex(f.map(v3(5, 5, -1)));
        const d = mesh.addVertex(f.map(v3(5, 5, 1)));
        expect(imprintWirePierces(mesh, mesh.makeFaceEdge(c, d), [plate])).toEqual([]);
        // K2 reports the same point.
        const k2 = intersectCurveFace({ type: 'line', start: a.position, end: b.position }, plate);
        expect(k2.kind).toBe('intersection');
        if (k2.kind === 'intersection') expect(k2.points[0].point.distanceTo(made[0].position)).toBeLessThan(1e-9 * k);
    });

    it('a curve off the face is reported per face and changes nothing; far faces do not cross', () => {
        const mesh = new HalfEdgeMesh();
        const plate = planarFace(mesh, f, [v3(-3, -3, 0), v3(3, -3, 0), v3(3, 3, 0), v3(-3, 3, 0)]);
        const before = bytes(mesh);
        const off = imprint(mesh, [{ curve: { type: 'line' }, start: f.map(v3(-4, 0, 1)), end: f.map(v3(4, 0, 1)) }], [plate]);
        expect(off.faces[0].skipped.map((s) => s.reason)).toEqual(['off-face']);
        expect(bytes(mesh)).toBe(before);
        const far = planarFace(mesh, f, [v3(10, 10, 1), v3(11, 10, 1), v3(11, 11, 1), v3(10, 11, 1)]);
        const before2 = bytes(mesh);
        let reason = '';
        try { intersectAndImprint(mesh, plate, far); } catch (e) {
            if (e instanceof IntersectAndImprintRejection) reason = e.reason;
        }
        expect(reason).toBe('no-intersection');
        expect(bytes(mesh)).toBe(before2);
    });
});

// ─── makeBezierEdge across a face (ADR-009 F2 lifted) ────────────────

/** Green's ½∫(x dy − y dx) along a cubic Bézier (local x, y), 3-point Gauss–Legendre: exact for this degree-5 integrand. */
function greenBezier(c: Vector3[]): number {
    const at = (t: number): [Vector3, Vector3] => {
        const u = 1 - t;
        const p = c[0].clone().multiplyScalar(u * u * u).addScaledVector(c[1], 3 * u * u * t)
            .addScaledVector(c[2], 3 * u * t * t).addScaledVector(c[3], t * t * t);
        const d = c[1].clone().sub(c[0]).multiplyScalar(3 * u * u).addScaledVector(c[2].clone().sub(c[1]), 6 * u * t)
            .addScaledVector(c[3].clone().sub(c[2]), 3 * t * t);
        return [p, d];
    };
    const nodes = [-Math.sqrt(3 / 5), 0, Math.sqrt(3 / 5)], w = [5 / 9, 8 / 9, 5 / 9];
    let s = 0;
    for (let i = 0; i < 3; i++) {
        const [p, d] = at(0.5 * (nodes[i] + 1));
        s += 0.5 * w[i] * (p.x * d.y - p.y * d.x);
    }
    return 0.5 * s;
}

describe.each(FRAMES)('makeBezierEdge across a face — $name', (f) => {
    function square(mesh: HalfEdgeMesh) {
        const vs = [v3(0, 0, 0), v3(4, 0, 0), v3(4, 4, 0), v3(0, 4, 0)].map((p) => mesh.addVertex(f.map(p)));
        for (let i = 0; i < 4; i++) mesh.makeFaceEdge(vs[i], vs[(i + 1) % 4]);
        return vs;
    }
    const local = [v3(0, 0, 0), v3(3, 0.5, 0), v3(1, 3.5, 0), v3(4, 4, 0)];
    const loopArea = (mesh: HalfEdgeMesh, face: Face): number => {
        let a = 0;
        for (const h of mesh.getFaceHalfEdges(face)) {
            const p = toLocal(f, h.twin!.vertex.position), q = toLocal(f, h.vertex.position);
            if (h.curve.type === 'line') { a += 0.5 * (p.x * q.y - q.x * p.y); continue; }
            const c = (h.curve as BezierCurve).controls.map((x) => toLocal(f, x));
            a += c[0].distanceTo(p) < c[3].distanceTo(p) ? greenBezier(c) : -greenBezier(c);
        }
        return Math.abs(a);
    };

    it('a cubic lying in the face splits it; the pieces are the closed-form areas', () => {
        const mesh = new HalfEdgeMesh();
        const vs = square(mesh);
        const curve: BezierCurve = { type: 'bezier-cubic', controls: local.map((p) => f.map(p)) as BezierCurve['controls'] };
        const he = mesh.makeBezierEdge(vs[0], vs[2], curve);
        expect(topo(mesh)).toEqual({ V: 4, E: 5, F: 2, H: 0, C: 1 });
        expect(he.face).not.toBeNull();
        expect(he.twin!.face).not.toBeNull();
        expect(he.face).not.toBe(he.twin!.face);
        // Below the curve: ½∮ over (0,0)→(4,0)→(4,4) is 8, and the curve back is −G.
        const G = greenBezier(local);
        const truth = [8 - G, 8 + G].sort((x, y) => x - y);
        const areas = [he.face!, he.twin!.face!].map((x) => loopArea(mesh, x)).sort((x, y) => x - y);
        expect(areas[0]).toBeCloseTo(truth[0], 9);
        expect(areas[1]).toBeCloseTo(truth[1], 9);
        for (const face of [he.face!, he.twin!.face!]) expect(face.surface.kind).toBe('planar');
        expect(validateMesh(mesh, undefined, OPTS)).toEqual([]);
    });

    it('a rational cubic lying in the face splits it too', () => {
        const mesh = new HalfEdgeMesh();
        const vs = square(mesh);
        const curve: RationalBezierCubic = {
            type: 'rational-bezier-cubic', controls: local.map((p) => f.map(p)) as unknown as RationalBezierCubic['controls'],
            weights: [1, 2, 0.5, 1],
        };
        mesh.makeRationalBezierEdge(vs[0], vs[2], curve);
        expect(topo(mesh)).toEqual({ V: 4, E: 5, F: 2, H: 0, C: 1 });
        expect(validateMesh(mesh, undefined, OPTS)).toEqual([]);
    });

    it('still refused by the single maker, with nothing changed: a curve in the plane across the face\'s edge (BezierCrossings.test.ts draws it with its crossings; a curve out of the plane is a wire there)', () => {
        const mesh = new HalfEdgeMesh();
        const vs = square(mesh);
        const before = bytes(mesh);
        const across: BezierCurve = {
            type: 'bezier-cubic',
            controls: [v3(0, 0, 0), v3(2, -3, 0), v3(2, 7, 0), v3(4, 4, 0)].map((p) => f.map(p)) as BezierCurve['controls'],
        };
        expect(() => mesh.makeBezierEdge(vs[0], vs[2], across)).toThrow(/crosses the edge/);
        expect(bytes(mesh)).toBe(before);
    });
});

// ─── The chart a curve gets (cost by evaluation counts) ──────────────

describe.each(FRAMES)('surfaceIntersectionAlong — $name', (f) => {
    it('an ellipse on a cylinder and a plane: on both by their equations, in a bounded number of evaluations', async () => {
        const { surfaceIntersectionAlong } = await import('./Imprint');
        const { pointsAt } = (await import('./SurfaceIntersectionEdge')).SURFACE_INTERSECTION_IMPL;
        const k = f.k;
        const ring = (z: number) => ({
            type: 'arc' as const, center: f.map(v3(0, 0, z)), radius: k,
            normal: f.dir(v3(0, 0, 1)), refAxis: f.dir(v3(1, 0, 0)), startAngle: 0, sweepAngle: 2 * Math.PI,
        });
        const cyl = { railA: ring(0), railB: ring(2) };
        const flat = {
            railA: { type: 'segment' as const, a: f.map(v3(-2, -2, 0.5)), b: f.map(v3(2, -2, 0.9)) },
            railB: { type: 'segment' as const, a: f.map(v3(-2, 2, 0.5)), b: f.map(v3(2, 2, 0.9)) },
        };
        let calls = 0;
        const point = (s: number): Vector3 => {
            calls++;
            const t = 2 * Math.PI * (s + 0.13);
            return f.map(v3(Math.cos(t), Math.sin(t), 0.7 + 0.1 * Math.cos(t)));
        };
        const curve = surfaceIntersectionAlong(point, cyl, flat);
        expect(curve).not.toBeNull();
        // One evaluation budget per curve, whatever the frame.
        expect(calls).toBeLessThan(20000);
        expect(curve!.nodes.length).toBeLessThan(80);
        for (const p of pointsAt(curve!, Array.from({ length: 101 }, (_, i) => i / 100))) {
            const q = toLocal(f, p);
            expect(Math.abs(Math.hypot(q.x, q.y) - 1)).toBeLessThan(1e-9);
            expect(Math.abs(q.z - 0.7 - 0.1 * q.x)).toBeLessThan(1e-9);
        }
    });
});

describe('an imprinted arc through a corner of the face ends at the corner (found by the tool fuzzer)', () => {
    // A circle of radius 9 round (6, -4.5) passes exactly through the
    // corner (-3, -4.5) of a 1.5 × 10 plate and crosses its far side. The
    // stretch's ends come from the crossing solver, whose angle at the
    // corner was 1.5e-8 rad off the corner's own: the arc missed the
    // corner by 1.35e-7 (rule 31, tol 6.2e-8).
    it('the stretch across the plate validates', () => {
        const mesh = new HalfEdgeMesh();
        // The coordinates the tools left, to the last bit: the solver's
        // error depends on them.
        const corners = [
            v3(-3, -4.500000000000002, 1.7763568394002505e-15), v3(-1.4999999999999987, -4.500000000000002, 1.7763568394002505e-15),
            v3(-1.4999999999999987, 5.500000000000002, 0), v3(-3, 5.500000000000002, 0),
        ].map((p) => mesh.addVertex(p));
        for (let i = 0; i < 4; i++) mesh.makeFaceEdge(corners[i], corners[(i + 1) % 4]);
        const plate = [...mesh.faces.values()][0];
        expect(plate).toBeDefined();
        const arc: ArcCurve = {
            type: 'arc', center: v3(6.000000000000001, -4.500000000000001, 0), normal: v3(0, 0, 1), radius: 9,
            refAxis: v3(1, 0, 0), startAngle: 0, sweepAngle: 2 * Math.PI,
        };
        const start = pointOnArc(arc, 0);
        imprint(mesh, [{ curve: arc, start, end: start.clone() }], [plate]);
        expect(validateMesh(mesh, undefined, OPTS)).toEqual([]);
        expect([...mesh.halfEdges.values()].some((h) => h.curve.type === 'arc' && (h.vertex === corners[0] || h.twin?.vertex === corners[0]))).toBe(true);
    });
});

describe('two overlapping faces: an arc of one outline walked against its curve is imprinted between the right ends (tool fuzzer)', () => {
    // A square and a D (a chord and a half-circle) overlap in one plane;
    // the D's arc runs out of the square. An edge's curve is shared by its
    // two halves, so the D's loop may walk the arc from its `t = 1` end.
    // Its outline was read as curves from the loop's ends while the
    // stretch inside the square was sliced by the curve's parameter: the
    // stretch from the D's corner to the crossing was laid on the arc's
    // other end, 1.44 off its vertex in the fuzzer's sequence (rule 31).
    const build = (reversed: boolean) => {
        const mesh = new HalfEdgeMesh();
        const square = handFace(mesh, [v3(-3, -3, 0), v3(3, -3, 0), v3(3, 3, 0), v3(-3, 3, 0)], () => ({ kind: 'planar' }));
        // Q → P down the chord, then P → Q round (4, 0): counter-clockwise.
        const arc: ArcCurve = reversed
            ? { type: 'arc', center: v3(2, 0, 0), normal: v3(0, 0, 1), radius: 2, refAxis: v3(1, 0, 0), startAngle: Math.PI / 2, sweepAngle: -Math.PI }
            : { type: 'arc', center: v3(2, 0, 0), normal: v3(0, 0, 1), radius: 2, refAxis: v3(1, 0, 0), startAngle: -Math.PI / 2, sweepAngle: Math.PI };
        const d = handFace(mesh, [v3(2, 2, 0), v3(2, -2, 0)], () => ({ kind: 'planar' }), { curves: [{ type: 'line' }, arc] });
        expect(validateMesh(mesh, undefined, OPTS)).toEqual([]);
        return { mesh, square, d };
    };
    it.each([false, true])('arc stored reversed: %s', (reversed) => {
        const { mesh, square, d } = build(reversed);
        const r = intersectAndImprint(mesh, square, d);
        expect(r.cut.length).toBeGreaterThan(0);
        expect(validateMesh(mesh, undefined, OPTS)).toEqual([]);
        // Every arc of the square's pieces lies on the D's circle and ends at its vertices.
        for (const h of mesh.halfEdges.values()) {
            if (h.curve.type !== 'arc' || !h.twin) continue;
            const ends = [pointOnArc(h.curve, 0), pointOnArc(h.curve, 1)];
            const verts = [h.twin.vertex.position, h.vertex.position];
            const gap = Math.min(
                ends[0].distanceTo(verts[0]) + ends[1].distanceTo(verts[1]),
                ends[0].distanceTo(verts[1]) + ends[1].distanceTo(verts[0]),
            );
            expect(gap).toBeLessThan(1e-9);
        }
    });
});
