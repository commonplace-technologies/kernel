/**
 * ADR-108 K1 — the cutter splits every curve kind at its TRUE crossings.
 *
 * The cutter once intersected a Bézier or a surface trim by its
 * straight chord; an earlier change made it skip them. It now asks `intersectCurves`,
 * so a line or arc drawn across a Bézier or a uv-line trim splits it at
 * the point that is on both, and each half is still exactly the original
 * curve. A stretch the cutter shares with an edge reuses that edge rather
 * than laying a second one along it.
 *
 * Truth is the curves' implicit definitions (a graph `y = f(x)`, a
 * cylinder, a circle), in three frames.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Matrix3, Matrix4, Quaternion, Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge, type Vertex } from './HalfEdgeMesh';
import type { ArcCurve, BezierCurve, SurfaceTrim } from './EdgeCurve';
import { tessellateSurfaceTrim } from './EdgeTessellation';
import { hasRails, isRuledSurface } from './FaceSurface';
import { validateMesh } from './MeshValidator';
import { pointOnBezier } from '../math/BezierMath';
import { pointOnArc } from '../math/ArcMath';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { kernelLine } from './KernelLine.testutil';

// The exact solver for Béziers and trims is kept off first paint; the
// first mesh made starts its load (see `CurveIntersection.ts`).
beforeAll(async () => {
    // The crossings (K1's solver) and the split (the freeform split,
    // in the developed-arc chunk) both load lazily.
    await Promise.all([loadCurveIntersectionSolver(), loadDevelopedArcEvaluator()]);
});

interface Frame {
    name: string;
    m: Matrix4;
    s: number;
}

const FRAMES: Frame[] = [
    { name: 'axis-aligned', m: new Matrix4(), s: 1 },
    {
        name: 'skew-rotated, off origin',
        m: new Matrix4().compose(
            new Vector3(140, -75, 30),
            new Quaternion().setFromAxisAngle(new Vector3(1, 2, 3).normalize(), 0.7),
            new Vector3(1, 1, 1),
        ),
        s: 1,
    },
    {
        name: 'building scale',
        m: new Matrix4().compose(
            new Vector3(-350, 420, 75),
            new Quaternion().setFromAxisAngle(new Vector3(-2, 1, 4).normalize(), 2.1),
            new Vector3(60, 60, 60),
        ),
        s: 60,
    },
];

const P = (f: Frame, x: number, y: number, z = 0) => new Vector3(x, y, z).applyMatrix4(f.m);
const dir = (f: Frame, x: number, y: number, z: number) =>
    new Vector3(x, y, z).applyMatrix3(new Matrix3().setFromMatrix4(f.m)).normalize();
const local = (f: Frame, p: Vector3) => p.clone().applyMatrix4(f.m.clone().invert());
const band = (f: Frame) => 1e-9 * 10 * f.s;

/** The hump `x = 6t`, `y = 9t(1 − t)` in the local z = 0 plane. */
const HUMP_Y = [0, 3, 3, 0];
const humpY = (x: number) => 9 * (x / 6) * (1 - x / 6);

function humpWire(f: Frame): { mesh: HalfEdgeMesh; he: HalfEdge; curve: BezierCurve } {
    const mesh = new HalfEdgeMesh();
    const curve: BezierCurve = {
        type: 'bezier-cubic',
        controls: [P(f, 0, HUMP_Y[0]), P(f, 2, HUMP_Y[1]), P(f, 4, HUMP_Y[2]), P(f, 6, HUMP_Y[3])],
    };
    const a = mesh.addVertex(curve.controls[0].clone());
    const b = mesh.addVertex(curve.controls[3].clone());
    const he = mesh.makeBezierEdge(a, b, curve);
    return { mesh, he, curve };
}

/** Every Bézier half-edge pair in the mesh (one half each). */
function bezierEdges(mesh: HalfEdgeMesh): HalfEdge[] {
    const seen = new Set<HalfEdge>();
    const out: HalfEdge[] = [];
    for (const h of mesh.halfEdges.values()) {
        if (h.curve.type !== 'bezier-cubic' || seen.has(h) || (h.twin && seen.has(h.twin))) continue;
        seen.add(h);
        out.push(h);
    }
    return out;
}

/** The Bézier pieces still trace the hump exactly, and together cover x ∈ [0, 6]. */
function expectPiecesAreTheHump(f: Frame, mesh: HalfEdgeMesh, pieces: number): void {
    const edges = bezierEdges(mesh);
    expect(edges).toHaveLength(pieces);
    let covered = 0;
    for (const e of edges) {
        const c = e.curve as BezierCurve;
        expect(e.twin!.curve).toBe(c);
        for (let i = 0; i <= 50; i++) {
            const q = local(f, pointOnBezier(c, i / 50));
            expect(Math.abs(q.z) * f.s).toBeLessThan(band(f));
            expect(Math.abs(q.y - humpY(q.x)) * f.s).toBeLessThan(band(f));
        }
        // The piece's ends are its edge's vertices.
        const ends = [pointOnBezier(c, 0), pointOnBezier(c, 1)];
        const verts = [e.twin!.vertex.position, e.vertex.position];
        const fit = Math.min(ends[0].distanceTo(verts[0]) + ends[1].distanceTo(verts[1]), ends[0].distanceTo(verts[1]) + ends[1].distanceTo(verts[0]));
        expect(fit).toBeLessThan(1e-7 * f.s);
        covered += Math.abs(local(f, ends[1]).x - local(f, ends[0]).x);
    }
    expect(covered).toBeCloseTo(6, 9);
}

for (const f of FRAMES) {
    describe(`the cutter splits a Bézier at its true crossings — ${f.name}`, () => {
        it('a line drawn across the hump splits it twice, on the curve', () => {
            const { mesh } = humpWire(f);
            const a = mesh.addVertex(P(f, -1, 1));
            const b = mesh.addVertex(P(f, 7, 1));
            const segments = kernelLine(mesh, a, b);
            expect(segments).toHaveLength(3);
            // The two new vertices are where y = 1 meets y = 9t(1 − t).
            const xs = [3 - Math.sqrt(5), 3 + Math.sqrt(5)]; // 6t for t = (9 ∓ √45)/18
            const crossings = segments.slice(0, 2).map((s) => s.vertex);
            crossings.forEach((v, i) => {
                const q = local(f, v.position);
                expect(Math.abs(q.y - 1) * f.s).toBeLessThan(band(f));
                expect(Math.abs(q.x - xs[i]) * f.s).toBeLessThan(1e-7 * f.s);
                expect(Math.abs(q.y - humpY(q.x)) * f.s).toBeLessThan(band(f));
            });
            expectPiecesAreTheHump(f, mesh, 3);
            expect(validateMesh(mesh)).toEqual([]);
        });

        it('an arc drawn across the hump splits it where the circle meets it', () => {
            const { mesh } = humpWire(f);
            // The circle |p − (3, 0)| = 2.4, upper half, drawn left to right.
            // It starts and ends under the hump and rises above its top
            // (2.4 > 2.25), so it crosses it twice.
            const arc: ArcCurve = {
                type: 'arc', center: P(f, 3, 0), normal: dir(f, 0, 0, -1), radius: 2.4 * f.s,
                startAngle: Math.PI, sweepAngle: Math.PI, refAxis: dir(f, 1, 0, 0),
            };
            // With the normal along −z the binormal is −y: the start (angle π)
            // is (0.6, 0), the end (2π) is (5.4, 0), and the middle (3, 2.4) is up.
            expect(local(f, pointOnArc(arc, 0)).distanceTo(new Vector3(0.6, 0, 0)) + local(f, pointOnArc(arc, 1)).distanceTo(new Vector3(5.4, 0, 0)))
                .toBeLessThan(1e-9);
            expect(local(f, pointOnArc(arc, 0.5)).distanceTo(new Vector3(3, 2.4, 0))).toBeLessThan(1e-9);
            const v1 = mesh.addVertex(pointOnArc(arc, 0));
            const v2 = mesh.addVertex(pointOnArc(arc, 1));
            const segments = mesh.makeArcEdgeWithCrossings(v1, v2, arc);
            expect(segments).toHaveLength(3);
            for (const s of segments.slice(0, 2)) {
                const q = local(f, s.vertex.position);
                expect(Math.abs(Math.hypot(q.x - 3, q.y) - 2.4) * f.s).toBeLessThan(band(f));
                expect(Math.abs(q.y - humpY(q.x)) * f.s).toBeLessThan(band(f));
            }
            expectPiecesAreTheHump(f, mesh, 3);
            expect(validateMesh(mesh)).toEqual([]);
        });

        it('a line that passes the hump does not split it (and a line crossing only its chord does not either)', () => {
            const { mesh } = humpWire(f);
            kernelLine(mesh, mesh.addVertex(P(f, -1, 2.5)), mesh.addVertex(P(f, 7, 2.5)));
            kernelLine(mesh, mesh.addVertex(P(f, 3, -1)), mesh.addVertex(P(f, 3, 0.5, 0)));
            expect(bezierEdges(mesh)).toHaveLength(1);
        });
    });

    describe(`the cutter splits a uv-line trim at its true crossing — ${f.name}`, () => {
        /** A monogon cylinder (R = 3, H = 4 local) in frame `f`. */
        function cylinder(): { mesh: HalfEdgeMesh; wall: Face; axis: Vector3; base: Vector3; R: number } {
            const mesh = new HalfEdgeMesh();
            const base = P(f, 0, 0, 0);
            const axis = dir(f, 0, 0, 1);
            const { face } = mesh.makeCircleEdge(base, 3 * f.s, axis);
            mesh.extrudeFace(face, 4 * f.s);
            const wall = [...mesh.faces.values()].find(
                (w) => isRuledSurface(w.surface) && hasRails(w.surface) && w.surface.railA.curve.type === 'arc',
            );
            if (!wall) throw new Error('no wall');
            return { mesh, wall, axis, base, R: 3 * f.s };
        }

        it('a ruling drawn across a level uv-line splits it at S(u, v); the halves are the original in (u, v)', () => {
            const { mesh, wall, axis, base, R } = cylinder();
            const S = (u: number, v: number) => tessellateSurfaceTrim(
                { type: 'surface-trim', hostFaceId: wall.id, uvCurve: { type: 'uv-line', start: [u, v], end: [u, v] } }, wall, mesh,
            )![0];
            const trim: SurfaceTrim = { type: 'surface-trim', hostFaceId: wall.id, uvCurve: { type: 'uv-line', start: [0.1, 0.5], end: [0.4, 0.5] } };
            const p = mesh.addVertex(S(0.1, 0.5));
            const q = mesh.addVertex(S(0.4, 0.5));
            // A wire, then its curve: `makeBezierEdge` is the wire maker that takes a curve.
            const he = mesh.makeBezierEdge(p, q, { type: 'bezier-cubic', controls: [p.position.clone(), p.position.clone(), q.position.clone(), q.position.clone()] });
            he.curve = trim;
            he.twin!.curve = trim;

            const a = mesh.addVertex(S(0.25, 0.1));
            const b = mesh.addVertex(S(0.25, 0.9));
            const segments = kernelLine(mesh, a, b);
            expect(segments).toHaveLength(2);
            const M: Vertex = segments[0].vertex;
            expect(M.position.distanceTo(S(0.25, 0.5))).toBeLessThan(band(f));
            const w = M.position.clone().sub(base);
            expect(Math.abs(w.addScaledVector(axis, -w.dot(axis)).length() - R)).toBeLessThan(band(f));

            const halves = [...mesh.halfEdges.values()].filter((h) => h.twin?.vertex === M && h.curve.type === 'surface-trim');
            expect(halves).toHaveLength(2);
            const uvs = halves.map((h) => (h.curve as SurfaceTrim).uvCurve).map((c) => {
                if (c.type !== 'uv-line') throw new Error(c.type);
                return [c.start, c.end];
            });
            const flat = uvs.flat().map(([u, v]) => [Number(u.toFixed(9)), Number(v.toFixed(9))]);
            expect(flat).toEqual(expect.arrayContaining([[0.1, 0.5], [0.25, 0.5], [0.4, 0.5]]));
            for (const h of halves) expect(h.twin!.curve).toBe(h.curve);
            expect(validateMesh(mesh)).toEqual([]);
        });
    });

    describe(`a stretch the cutter shares with an edge reuses it — ${f.name}`, () => {
        it('a line drawn along an edge and past its end: the shared stretch is the existing edge', () => {
            const mesh = new HalfEdgeMesh();
            const A = mesh.addVertex(P(f, 0, 0));
            const W = mesh.addVertex(P(f, 6, 0));
            const e = mesh.makeFaceEdge(A, W);
            // The tool first puts the start on the edge (splitting it there).
            const V = mesh.splitEdge(e, P(f, 3, 0));
            const end = mesh.addVertex(P(f, 9, 0));
            const before = mesh.halfEdges.size;
            const segments = kernelLine(mesh, V, end);
            // V → W is the existing edge; only W → end is new.
            expect(segments).toHaveLength(2);
            expect(segments[0].vertex).toBe(W);
            expect(mesh.halfEdges.size).toBe(before + 2);
            expect(mesh.findHalfEdge(V, end)).toBeNull();
            const vw = [...mesh.halfEdges.values()].filter((h) => h.twin?.vertex === V && h.vertex === W);
            expect(vw).toHaveLength(1);
            expect(validateMesh(mesh)).toEqual([]);
        });

        it('an arc drawn along an arc of its own circle and past its end: no second arc over the shared stretch', () => {
            const mesh = new HalfEdgeMesh();
            const arcOf = (start: number, sweep: number): ArcCurve => ({
                type: 'arc', center: P(f, 0, 0), normal: dir(f, 0, 0, 1), radius: 3 * f.s,
                startAngle: start, sweepAngle: sweep, refAxis: dir(f, 1, 0, 0),
            });
            const existing = arcOf(0, Math.PI / 2);
            const A = mesh.addVertex(pointOnArc(existing, 0));
            const W = mesh.addVertex(pointOnArc(existing, 1));
            const e = mesh.makeArcEdge(A, W, existing);
            const V = mesh.splitEdge(e, pointOnArc(existing, 0.5)); // at 45°
            const drawn = arcOf(Math.PI / 4, Math.PI / 2); // 45° → 135°
            const end = mesh.addVertex(pointOnArc(drawn, 1));
            const before = mesh.halfEdges.size;
            const segments = mesh.makeArcEdgeWithCrossings(V, end, drawn, true);
            expect(segments).toHaveLength(2);
            expect(segments[0].vertex).toBe(W);
            expect(mesh.halfEdges.size).toBe(before + 2);
            const vw = [...mesh.halfEdges.values()].filter((h) => h.twin?.vertex === V && h.vertex === W);
            expect(vw).toHaveLength(1);
            expect(validateMesh(mesh)).toEqual([]);
        });
    });
}
