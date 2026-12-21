/**
 * Imprint Intersections (`imprintIntersections`, ADR-106 Phase 4's verb, run by
 * ADR-108 K7's `intersectAndImprint`) — cutting ruled faces along the
 * curve they share with another face of the mesh.
 *
 * "On a surface" is read by closest-point projection onto that surface's
 * rail pair, or by the fixture's own implicit equation: never by asking
 * the solver that placed the point.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge } from './HalfEdgeMesh';
import { closeBottomFromNullFaceLoop } from './CuboidBuilder';
import type { ArcCurve, BezierCurve } from './EdgeCurve';
import { validateMesh } from './MeshValidator';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { loadFaceIntersectionSolver } from '../math/FaceIntersection';
import { tessellateHalfEdge } from './EdgeTessellation';
import { halfEdgeToMeshGL } from './MeshGLConverter';
import { TRIMMED_RAIL_IMPL } from './TrimmedRail';
import { projectToRailPair, railPairPoint, railPairScale } from '../math/RailPairSurface';
import { computeFaceSurfaceArea } from './FaceArea';
import {
    SurfaceImprintRejection,
    imprintIntersections,
    railPairOfFace,
    type ImprintIntersectionsResult,
} from './SurfaceIntersectionImprint';
import { IDENTITY_PLACE, tiltedPlace, type Place } from './SurfaceIntersectionEdge.testutil';

beforeAll(async () => {
    await Promise.all([loadDevelopedArcEvaluator(), loadCurveIntersectionSolver(), loadFaceIntersectionSolver()]);
});

const PLACES: Array<{ name: string; P: Place; k: number }> = [
    { name: 'axis-aligned', P: IDENTITY_PLACE, k: 1 },
    { name: 'rotated, off-origin', P: tiltedPlace(1, 0.7, new Vector3(40, -25, 12)), k: 1 },
    { name: 'building scale, rotated, off-origin', P: tiltedPlace(25, 1.9, new Vector3(300, -200, 40)), k: 25 },
];

/** A four-sided sheet through four corners, drawn edge by edge. */
function quad(mesh: HalfEdgeMesh, pts: Vector3[]): Face {
    const vs = pts.map((p) => mesh.addVertex(p));
    for (let i = 0; i < 4; i++) mesh.makeFaceEdge(vs[i], vs[(i + 1) % 4]);
    return [...mesh.faces.values()].at(-1)!;
}
const bytes = (m: HalfEdgeMesh): string => JSON.stringify(m.toJSON());
const curveEdges = (m: HalfEdgeMesh): HalfEdge[] =>
    [...m.halfEdges.values()].filter((h) => h.curve.type === 'surface-intersection');
const areaOf = (m: HalfEdgeMesh, f: Face): number => TRIMMED_RAIL_IMPL.area(m, f)!;

/** The pieces `face` was cut into. */
function piecesOf(r: ImprintIntersectionsResult, face: Face): Face[] {
    const c = r.cut.find((x) => x.faceId === face.id);
    expect(c).toBeDefined();
    return c!.pieces;
}
function edgesOf(r: ImprintIntersectionsResult, face: Face): HalfEdge[] {
    return r.cut.find((x) => x.faceId === face.id)!.edges;
}

/** Two twisted sheets: B runs right across A; A ends inside B. */
function twoSheets(P: Place) {
    const mesh = new HalfEdgeMesh();
    const a = quad(mesh, [P(-2, -2, 0), P(2, -2, 1.2), P(2, 2, -0.6), P(-2, 2, 1)]);
    const b = quad(mesh, [P(-3, 0.3, -3), P(3, -0.4, -3), P(3, 1.0, 3), P(-3, -0.8, 3)]);
    return { mesh, a, b };
}

/** Open edges of the render soup whose two ends are both on one of `curves`. */
function cracksAlong(mesh: HalfEdgeMesh, curves: HalfEdge[], tol: number): number {
    const gl = halfEdgeToMeshGL(mesh, 0);
    const P = (i: number) => new Vector3(
        gl.vertProperties[i * gl.numProp], gl.vertProperties[i * gl.numProp + 1], gl.vertProperties[i * gl.numProp + 2],
    );
    const seen = new Set<string>();
    for (let k = 0; k < gl.triVerts.length; k += 3) {
        for (let e = 0; e < 3; e++) seen.add(`${gl.triVerts[k + e]}>${gl.triVerts[k + (e + 1) % 3]}`);
    }
    const dense = curves.flatMap((h) => tessellateHalfEdge(h, tol / 8, mesh));
    const on = (p: Vector3): boolean => dense.some((q) => q.distanceTo(p) < tol);
    let cracks = 0;
    for (const key of seen) {
        const [i, j] = key.split('>').map(Number);
        if (seen.has(`${j}>${i}`)) continue;
        const p = P(i), q = P(j);
        if (on(p) && on(q) && on(p.clone().lerp(q, 0.5)) && !onOutline(mesh, p, q, tol * 1e-3)) cracks++;
    }
    return cracks;
}

/**
 * Does the segment `p–q` lie on the sheet's own outline (a straight edge
 * with a face on one side only)? Such an edge is open in the soup by
 * construction; near an end of the curve it is within `cracksAlong`'s
 * tolerance of the curve, and a twisted face cut into rows puts a point
 * on it there.
 */
function onOutline(mesh: HalfEdgeMesh, p: Vector3, q: Vector3, tol: number): boolean {
    for (const he of mesh.halfEdges.values()) {
        if (!he.face || he.twin?.face || he.curve.type !== 'line' || !he.twin) continue;
        const a = he.twin.vertex.position, b = he.vertex.position;
        const ab = b.clone().sub(a);
        const off = (x: Vector3) => {
            const t = Math.min(1, Math.max(0, x.clone().sub(a).dot(ab) / ab.lengthSq()));
            return a.clone().addScaledVector(ab, t).distanceTo(x);
        };
        if (off(p) < tol && off(q) < tol) return true;
    }
    return false;
}

describe.each(PLACES)('cutting a sheet along the curve it shares with another — $name', ({ P, k }) => {
    it('a twisted sheet crossed by another is split in two along their curve', () => {
        const { mesh, a, b } = twoSheets(P);
        const railsA = railPairOfFace(a)!.rails, railsB = railPairOfFace(b)!.rails;
        const scale = Math.max(railPairScale(railsA), railPairScale(railsB));
        const whole = (() => {
            // The face's area before it is cut, by quadrature over its own rails.
            let sum = 0;
            const n = 200;
            for (let i = 0; i < n; i++) {
                for (let j = 0; j < n; j++) {
                    const p = (u: number, v: number) => railsA.railA.type === 'segment' && railsA.railB.type === 'segment'
                        ? railsA.railA.a.clone().lerp(railsA.railA.b, u).lerp(railsA.railB.a.clone().lerp(railsA.railB.b, u), v)
                        : new Vector3();
                    const p00 = p(i / n, j / n), p10 = p((i + 1) / n, j / n), p01 = p(i / n, (j + 1) / n), p11 = p((i + 1) / n, (j + 1) / n);
                    sum += 0.5 * (p10.clone().sub(p00).cross(p01.clone().sub(p00)).length()
                        + p10.clone().sub(p11).cross(p01.clone().sub(p11)).length());
                }
            }
            return sum;
        })();

        const done = imprintIntersections(mesh, a, b);
        expect(validateMesh(mesh)).toEqual([]);
        const pieces = piecesOf(done, a);
        expect(pieces).toHaveLength(2);
        expect(pieces).toContain(a);
        expect(edgesOf(done, a)).toHaveLength(1);
        expect(pieces.every((f) => f.surface.kind === 'trimmed-rail')).toBe(true);
        // On the other sheet the curve stops inside: it lies there as a wire,
        // and that sheet's outline is as it was.
        expect(piecesOf(done, b)).toEqual([b]);
        expect(mesh.getFaceHalfEdges(b, 'outer')).toHaveLength(4);

        // The cut is on both surfaces, end to end.
        const [cut] = edgesOf(done, a);
        expect(cut.curve.type).toBe('surface-intersection');
        for (const p of tessellateHalfEdge(cut, 1e-4 * scale, mesh)) {
            expect(projectToRailPair(railsA, p).dist).toBeLessThan(1e-10 * scale);
            expect(projectToRailPair(railsB, p).dist).toBeLessThan(1e-10 * scale);
        }
        // The two pieces are the face: their areas add up to its area.
        const parts = pieces.map((f) => areaOf(mesh, f));
        expect(Math.min(...parts)).toBeGreaterThan(0.05 * whole);
        expect(Math.abs(parts[0] + parts[1] - whole)).toBeLessThan(2e-3 * whole);
        // And they share every sample along the cut when drawn.
        expect(cracksAlong(mesh, edgesOf(done, a), 2e-3 * scale)).toBe(0);
    }, 30_000);

    it('both faces at once: the one that is crossed is cut; on the other the curve lies as a line', () => {
        const { mesh, a, b } = twoSheets(P);
        const r = imprintIntersections(mesh, a, b);
        // ADR-108 K7: where the curve stops inside a face it is a wire lying
        // in it (ADR-109), not a refusal.
        expect(r.cut.map((c) => [c.faceId, c.pieces.length, c.wires.length])).toEqual([[a.id, 2, 0], [b.id, 1, 1]]);
        expect(r.notCut).toEqual([]);
        expect(validateMesh(mesh)).toEqual([]);
        // The same in the other order.
        const again = twoSheets(P);
        const r2 = imprintIntersections(again.mesh, again.b, again.a);
        expect(r2.cut.map((c) => [c.faceId, c.pieces.length])).toEqual([[again.b.id, 1], [again.a.id, 2]]);
        expect(validateMesh(again.mesh)).toEqual([]);
    });

    it('the piece that is not wanted can be erased, and the rest is still a valid sheet', () => {
        const { mesh, a, b } = twoSheets(P);
        const pieces = piecesOf(imprintIntersections(mesh, a, b), a);
        const [keep, drop] = areaOf(mesh, pieces[0]) >= areaOf(mesh, pieces[1]) ? pieces : [pieces[1], pieces[0]];
        mesh.deleteEntities(new Set([drop.id]));
        expect(mesh.faces.has(drop.id)).toBe(false);
        expect(mesh.faces.has(keep.id)).toBe(true);
        expect(validateMesh(mesh)).toEqual([]);
        // The cut is now an open edge of the sheet, still the true curve.
        expect(curveEdges(mesh).length).toBeGreaterThan(0);
        // Through save and load.
        const copy = new HalfEdgeMesh();
        copy.fromJSON(JSON.parse(bytes(mesh)));
        expect(validateMesh(copy)).toEqual([]);
    });

    it('a second cut across the first divides both pieces', () => {
        const { mesh, a, b } = twoSheets(P);
        const first = piecesOf(imprintIntersections(mesh, a, b), a);
        // A third sheet running the other way, across the first cut.
        const whole = first.reduce((sum, f) => sum + areaOf(mesh, f), 0);
        const across = quad(mesh, [P(-1.2, -3, -3), P(-1.5, 3, -3), P(-1.6, 3, 3), P(-0.9, -3, 3)]);
        const quarters = first.flatMap((piece) => {
            const pieces = piecesOf(imprintIntersections(mesh, piece, across), piece);
            expect(pieces).toHaveLength(2);
            return pieces;
        });
        expect(validateMesh(mesh)).toEqual([]);
        // The first sheet is four pieces, and its area is unchanged.
        expect(new Set(quarters).size).toBe(4);
        const sum = quarters.reduce((acc, f) => acc + areaOf(mesh, f), 0);
        expect(Math.abs(sum - whole)).toBeLessThan(1e-3 * whole);
    }, 60_000);

    it('a cylinder patch cut from one arc to the other: the arcs are split where the curve meets them', () => {
        const mesh = new HalfEdgeMesh();
        const R = 3, H = 4;
        const arc = (z: number, start: number, sweep: number): ArcCurve => ({
            type: 'arc', center: P(0, 0, z), radius: R * k,
            normal: P(0, 0, 1).sub(P(0, 0, 0)).normalize(), refAxis: P(1, 0, 0).sub(P(0, 0, 0)).normalize(),
            startAngle: start, sweepAngle: sweep,
        });
        const a0 = mesh.addVertex(P(R, 0, 0)), a1 = mesh.addVertex(P(0, R, 0));
        const b1 = mesh.addVertex(P(0, R, H)), b0 = mesh.addVertex(P(R, 0, H));
        mesh.makeArcEdge(a0, a1, arc(0, 0, Math.PI / 2));
        mesh.makeFaceEdge(a1, b1);
        mesh.makeArcEdge(b1, b0, arc(H, Math.PI / 2, -Math.PI / 2));
        mesh.makeFaceEdge(b0, a0);
        const patch = [...mesh.faces.values()].at(-1)!;
        expect(patch.surface.kind).toBe('ruled');
        expect(validateMesh(mesh)).toEqual([]);

        // A flat sheet slanting up across the patch, bottom arc to top arc.
        const s = Math.SQRT1_2;
        const c = new Vector3(R * s, R * s, H / 2);
        const d1 = new Vector3(s, s, 0).multiplyScalar(2);
        const d2 = new Vector3(-s * 0.6, s * 0.6, 1).normalize().multiplyScalar(3);
        const at = (i: number, j: number) => {
            const q = c.clone().addScaledVector(d1, i).addScaledVector(d2, j);
            return P(q.x, q.y, q.z);
        };
        const sheet = quad(mesh, [at(-1, -1), at(1, -1), at(1, 1), at(-1, 1)]);

        const done = imprintIntersections(mesh, patch, sheet);
        expect(validateMesh(mesh)).toEqual([]);
        expect(piecesOf(done, patch)).toHaveLength(2);
        // Both ends of the cut are on the cylinder's rim circles, and the
        // four arc pieces are still arcs of those circles.
        const arcs = [...mesh.halfEdges.values()].filter((h) => h.curve.type === 'arc');
        expect(arcs).toHaveLength(8);
        const axis = P(0, 0, 1).sub(P(0, 0, 0)).normalize();
        const o = P(0, 0, 0);
        for (const h of edgesOf(done, patch)) {
            for (const p of tessellateHalfEdge(h, 1e-4 * k, mesh)) {
                const w = p.clone().sub(o);
                const radial = w.addScaledVector(axis, -w.dot(axis)).length();
                expect(Math.abs(radial - R * k)).toBeLessThan(1e-9 * (R * k + o.length()));
            }
        }
        expect(cracksAlong(mesh, edgesOf(done, patch), 2e-3 * R * k)).toBe(0);
    });

    it('a curved face next door keeps its surface when the edge between them is split', () => {
        // Two quarter-cylinder patches sharing the ruling at 90°. The cut
        // on the first runs from its bottom arc to that shared ruling.
        const mesh = new HalfEdgeMesh();
        const R = 3, H = 4;
        const arc = (z: number, start: number, sweep: number): ArcCurve => ({
            type: 'arc', center: P(0, 0, z), radius: R * k,
            normal: P(0, 0, 1).sub(P(0, 0, 0)).normalize(), refAxis: P(1, 0, 0).sub(P(0, 0, 0)).normalize(),
            startAngle: start, sweepAngle: sweep,
        });
        const a0 = mesh.addVertex(P(R, 0, 0)), a1 = mesh.addVertex(P(0, R, 0)), a2 = mesh.addVertex(P(-R, 0, 0));
        const b0 = mesh.addVertex(P(R, 0, H)), b1 = mesh.addVertex(P(0, R, H)), b2 = mesh.addVertex(P(-R, 0, H));
        mesh.makeArcEdge(a0, a1, arc(0, 0, Math.PI / 2));
        mesh.makeFaceEdge(a1, b1);
        mesh.makeArcEdge(b1, b0, arc(H, Math.PI / 2, -Math.PI / 2));
        mesh.makeFaceEdge(b0, a0);
        mesh.makeArcEdge(a1, a2, arc(0, Math.PI / 2, Math.PI / 2));
        mesh.makeFaceEdge(a2, b2);
        mesh.makeArcEdge(b2, b1, arc(H, Math.PI, -Math.PI / 2));
        expect(mesh.faces.size).toBe(2);
        expect(validateMesh(mesh)).toEqual([]);
        const first = [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f, 'outer').includes(a0))!;
        const next = [...mesh.faces.values()].find((f) => f !== first)!;
        expect(next.surface.kind).toBe('ruled');

        // A flat sheet rising through the first patch toward the shared ruling.
        const q = (x: number, y: number, z: number) => P(x, y, z);
        const sheet = quad(mesh, [q(4, 1.2, -1.5), q(-1, 5, 1.5), q(-1, 2.2, 2.2), q(1.2, 0.2, -0.3)]);
        const done = imprintIntersections(mesh, first, sheet);
        expect(validateMesh(mesh)).toEqual([]);
        expect(piecesOf(done, first)).toHaveLength(2);
        // The neighbor's ruling was split, and its surface is still the cylinder.
        expect(mesh.getFaceHalfEdges(next, 'outer')).toHaveLength(5);
        const rails = railPairOfFace(next)!.rails;
        const axis = P(0, 0, 1).sub(P(0, 0, 0)).normalize();
        const o = P(0, 0, 0);
        for (const [u, v] of [[0.2, 0.3], [0.5, 0.5], [0.8, 0.9]]) {
            const p = railPairPoint(rails, u, v).sub(o);
            expect(Math.abs(p.addScaledVector(axis, -p.dot(axis)).length() - R * k)).toBeLessThan(1e-9 * (R * k + o.length()));
        }
    });

    it('a Bézier-railed sheet cut from one rail to the other: the rails are split into true sub-curves', () => {
        const mesh = new HalfEdgeMesh();
        const bz = (z: number, flip: boolean): BezierCurve => {
            const c = [P(-4, 1.2, z), P(-1, -3, z), P(1, 3, z), P(4, -0.8, z)];
            return { type: 'bezier-cubic', controls: (flip ? c.reverse() : c) as [Vector3, Vector3, Vector3, Vector3] };
        };
        const a0 = mesh.addVertex(P(-4, 1.2, -2)), a1 = mesh.addVertex(P(4, -0.8, -2));
        const b1 = mesh.addVertex(P(4, -0.8, 2)), b0 = mesh.addVertex(P(-4, 1.2, 2));
        mesh.makeBezierEdge(a0, a1, bz(-2, false));
        mesh.makeFaceEdge(a1, b1);
        mesh.makeBezierEdge(b1, b0, bz(2, true));
        mesh.makeFaceEdge(b0, a0);
        const wall = [...mesh.faces.values()].at(-1)!;
        expect(['ruled', 'developable-bezier']).toContain(wall.surface.kind);
        expect(validateMesh(mesh)).toEqual([]);

        // A slanted flat sheet across the wall, bottom rail to top rail.
        const sheet = quad(mesh, [P(0.4, -4, -3), P(0.9, 4, -3), P(-0.1, 4, 3), P(-0.6, -4, 3)]);
        const done = imprintIntersections(mesh, wall, sheet);
        expect(validateMesh(mesh)).toEqual([]);
        expect(piecesOf(done, wall)).toHaveLength(2);
        // Four Bézier edge pairs now, each ending exactly at its vertices.
        const beziers = [...mesh.halfEdges.values()].filter((h) => h.curve.type === 'bezier-cubic');
        expect(beziers).toHaveLength(8);
        for (const h of beziers) {
            const pts = tessellateHalfEdge(h, 1e-4 * k, mesh);
            const c = h.curve as BezierCurve;
            const ends = [c.controls[0], c.controls[3]];
            for (const v of [h.vertex.position, h.twin!.vertex.position]) {
                expect(Math.min(...ends.map((e) => e.distanceTo(v)))).toBeLessThan(1e-9 * (4 * k + v.length()));
            }
            expect(pts.length).toBeGreaterThan(2);
        }
    });

    it('a closed wall through a sheet: the sheet gets an island of the wall\'s section, the wall is divided into two bands', () => {
        // A monogon cylinder (one wall, two caps) and a flat sheet through it.
        const mesh = new HalfEdgeMesh();
        const up = P(0, 0, 1).sub(P(0, 0, 0)).normalize();
        const { face: disk } = mesh.makeCircleEdge(P(0.3, 0.2, -2), 1 * k, up);
        const baseOuterTwin = disk.outerLoop!.twin!;
        mesh.extrudeFace(disk, 4 * k);
        closeBottomFromNullFaceLoop(mesh, baseOuterTwin);
        const wall = [...mesh.faces.values()].find((f) => f.surface.kind === 'ruled' && railPairOfFace(f))!;
        expect(wall).toBeDefined();
        const floor = quad(mesh, [P(-5, -5, 0), P(5, -5, 0), P(5, 5, 0), P(-5, 5, 0)]);
        expect(validateMesh(mesh)).toEqual([]);

        const r = imprintIntersections(mesh, floor, wall);
        expect(r.cut.map((c) => [c.faceId, c.pieces.length])).toEqual([[floor.id, 2], [wall.id, 2]]);
        expect(r.notCut).toEqual([]);
        expect(floor.innerLoops).toHaveLength(1);
        for (const band of r.cut[1].pieces) expect(band.surface.kind).toBe('ruled');
        expect(validateMesh(mesh)).toEqual([]);
        // The island is the disc the wall cuts out of the floor: π r², bounded
        // by the circle.
        const island = piecesOf(r, floor).find((f) => f !== floor)!;
        expect(computeFaceSurfaceArea(mesh, island) / (k * k)).toBeCloseTo(Math.PI, 2);
        const center = P(0.3, 0.2, 0);
        for (const h of edgesOf(r, floor)) {
            for (const p of tessellateHalfEdge(h, 1e-4 * k, mesh)) {
                expect(Math.abs(p.distanceTo(center) - k)).toBeLessThan(1e-9 * (k + center.length()));
            }
        }
    });

    it('refusals change nothing', () => {
        const { mesh, a } = twoSheets(P);
        const reasonOf = (run: () => unknown): string => {
            try { run(); } catch (err) {
                if (err instanceof SurfaceImprintRejection) return err.reason;
                throw err;
            }
            return 'no refusal';
        };
        // The two faces do not meet.
        const far = quad(mesh, [P(20, 0, 0), P(24, 0, 1), P(24, 4, 0), P(20, 4, 1)]);
        const before = bytes(mesh);
        expect(reasonOf(() => imprintIntersections(mesh, a, far))).toBe('no-intersection');
        // A face against itself.
        expect(reasonOf(() => imprintIntersections(mesh, a, a))).toBe('no-intersection');
        expect(bytes(mesh)).toBe(before);
    });
});
