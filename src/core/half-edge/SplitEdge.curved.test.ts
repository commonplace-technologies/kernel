/**
 * `splitEdge` on curved edges: the two halves are the original curve.
 *
 * Until 2026-10-03 a split kept an arc honest and nothing else: a Bézier
 * came back as two straight lines (and the halves of a twin pair could
 * disagree), a surface trim kept its whole curve on one half;
 * `CurvedEdgeGeometry.splitCurveAt` fixed it. These pin the exact split for
 * every Bézier kind and for `uv-line` / `uv-arc` trims, in both directions
 * and in a skew-rotated, off-origin frame, checked against the production
 * evaluators, plus the refusal (mesh untouched) for a curve that cannot be
 * split yet.
 */
import { beforeAll, describe, it, expect } from 'vitest';
import { Matrix4, Quaternion, Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge, type Vertex } from './HalfEdgeMesh';
import type { EdgeCurve, SurfaceTrim } from './EdgeCurve';
import { tessellateSurfaceTrim } from './EdgeTessellation';
import { hasRails, isRuledSurface } from './FaceSurface';
import { validateMesh } from './MeshValidator';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { pointOnBezier } from '../math/BezierMath';
import { pointOnRationalBezier } from '../math/RationalBezierMath';
import { pointOnBezierGeneral, pointOnRationalBezierGeneral } from '../math/BezierGeneralMath';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';

// The freeform split is lazy: it rides in the developed-arc chunk.
beforeAll(async () => {
    await loadDevelopedArcEvaluator();
});

/** A frame turned about a skew axis and set well off the origin. */
const FRAME = new Matrix4().compose(
    new Vector3(140, -75, 30),
    new Quaternion().setFromAxisAngle(new Vector3(1, 2, 3).normalize(), 0.7),
    new Vector3(1, 1, 1),
);
const at = (x: number, y: number, z: number) => new Vector3(x, y, z).applyMatrix4(FRAME);

type BezierKind = 'bezier-cubic' | 'rational-bezier-cubic' | 'bezier-general' | 'rational-bezier-general';

/** A curved Bézier from (0,0,0) to (6,0,0), bulging in y and z. */
function bezier(kind: BezierKind): EdgeCurve {
    const cubic = [at(0, 0, 0), at(1, 4, 1), at(5, 4, -1), at(6, 0, 0)];
    const quintic = [at(0, 0, 0), at(1, 3, 1), at(2, 5, -1), at(4, 5, 2), at(5, 2, -1), at(6, 0, 0)];
    switch (kind) {
        case 'bezier-cubic':
            return { type: 'bezier-cubic', controls: cubic as [Vector3, Vector3, Vector3, Vector3] };
        case 'rational-bezier-cubic':
            return { type: 'rational-bezier-cubic', controls: cubic as [Vector3, Vector3, Vector3, Vector3], weights: [1, 2.5, 0.6, 1] };
        case 'bezier-general':
            return { type: 'bezier-general', controls: quintic };
        case 'rational-bezier-general':
            return { type: 'rational-bezier-general', controls: quintic, weights: [1, 0.5, 3, 2, 0.7, 1.4] };
    }
}

/** A Bézier evaluated exactly, through the production evaluators. */
function exactPoint(curve: EdgeCurve, t: number): Vector3 {
    switch (curve.type) {
        case 'bezier-cubic': return pointOnBezier(curve, t);
        case 'rational-bezier-cubic': return pointOnRationalBezier(curve, t);
        case 'bezier-general': return pointOnBezierGeneral(curve as never, t);
        case 'rational-bezier-general': return pointOnRationalBezierGeneral(curve as never, t);
        default: throw new Error(`not a Bézier: ${curve.type}`);
    }
}

/** `n + 1` exact points of a Bézier, `t = 0 … 1`. */
function exactSamples(curve: EdgeCurve, n: number): Vector3[] {
    return Array.from({ length: n + 1 }, (_, i) => exactPoint(curve, i / n));
}

/** The furthest any of `points` lies from the polyline `curve`. */
function maxDistanceTo(points: readonly Vector3[], curve: readonly Vector3[]): number {
    let worst = 0;
    for (const p of points) {
        let best = Infinity;
        for (let i = 0; i + 1 < curve.length; i++) {
            const a = curve[i];
            const ab = new Vector3().subVectors(curve[i + 1], a);
            if (ab.lengthSq() === 0) {
                best = Math.min(best, a.distanceTo(p));
                continue;
            }
            const t = Math.max(0, Math.min(1, new Vector3().subVectors(p, a).dot(ab) / ab.lengthSq()));
            best = Math.min(best, a.clone().addScaledVector(ab, t).distanceTo(p));
        }
        worst = Math.max(worst, best);
    }
    return worst;
}

/** The two edges after a split, each read from its own origin. */
function halvesAt(mesh: HalfEdgeMesh, M: Vertex): HalfEdge[] {
    return [...mesh.halfEdges.values()].filter((h) => h.twin?.vertex === M);
}

/** A free Bézier wire A→B; `reversed` stores the curve running B→A. */
function bezierWire(kind: BezierKind, reversed: boolean): { mesh: HalfEdgeMesh; he: HalfEdge; curve: EdgeCurve } {
    const mesh = new HalfEdgeMesh();
    const curve = bezier(kind);
    const ends = [at(0, 0, 0), at(6, 0, 0)];
    const [p, q] = reversed ? [ends[1], ends[0]] : ends;
    const a = mesh.addVertex(p);
    const b = mesh.addVertex(q);
    // `makeBezierEdge` takes a cubic; any kind is set on the pair after.
    const he = mesh.makeBezierEdge(a, b, { type: 'bezier-cubic', controls: [p.clone(), p.clone(), q.clone(), q.clone()] });
    he.curve = curve;
    he.twin!.curve = curve;
    return { mesh, he, curve };
}

describe('splitEdge on a Bézier edge: the two halves are the original curve', () => {
    for (const kind of ['bezier-cubic', 'rational-bezier-cubic', 'bezier-general', 'rational-bezier-general'] as const) {
        for (const reversed of [false, true]) {
            it(`${kind}${reversed ? ', stored running the other way' : ''}`, () => {
                const { mesh, he, curve } = bezierWire(kind, reversed);
                // The original, exactly, densely enough that a point on it
                // is within ~1e-8 of this polyline.
                const original = exactSamples(curve, 20000);
                // A point ON the curve, part way along.
                const target = exactPoint(curve, 0.3);
                const M = mesh.splitEdge(he, target);

                expect(M.position.distanceTo(target)).toBeLessThan(1e-7);
                const halves = halvesAt(mesh, M);
                expect(halves).toHaveLength(2);
                for (const h of halves) {
                    // Same kind, shared by both halves of the pair.
                    expect(h.curve.type).toBe(curve.type);
                    expect(h.twin!.curve).toBe(h.curve);
                }
                // Every point of each half lies on the original curve, and
                // the halves cover it: nothing went straight.
                const after = halves.flatMap((h) => exactSamples(h.curve, 400));
                expect(maxDistanceTo(after, original)).toBeLessThan(1e-6);
                expect(maxDistanceTo(exactSamples(curve, 400), after)).toBeLessThan(1e-3);
                const lengths = halves.map((h) => exactSamples(h.curve, 2000).reduce((sum, p, i, arr) => i ? sum + p.distanceTo(arr[i - 1]) : 0, 0));
                const whole = original.reduce((sum, p, i, arr) => i ? sum + p.distanceTo(arr[i - 1]) : 0, 0);
                expect(lengths[0] + lengths[1]).toBeCloseTo(whole, 5);
                // Each half runs from its own origin.
                for (const h of halves) {
                    const ends = [exactPoint(h.curve, 0), exactPoint(h.curve, 1)];
                    const want = [h.twin!.vertex.position, h.vertex.position];
                    const fwd = ends[0].distanceTo(want[0]) + ends[1].distanceTo(want[1]);
                    const rev = ends[0].distanceTo(want[1]) + ends[1].distanceTo(want[0]);
                    expect(Math.min(fwd, rev)).toBeLessThan(1e-7);
                }
                expect(validateMesh(mesh)).toEqual([]);
            });
        }
    }
});

/** `makeCircleEdge` + `extrudeFace`: one ruled side face (a closed band). */
function cylinder(R = 3, H = 4): { mesh: HalfEdgeMesh; wall: Face } {
    const mesh = new HalfEdgeMesh();
    const { face } = mesh.makeCircleEdge(new Vector3(0, 0, 0), R, new Vector3(0, 0, 1));
    mesh.extrudeFace(face, H);
    const wall = [...mesh.faces.values()].find(
        (f) => isRuledSurface(f.surface) && hasRails(f.surface) && f.surface.railA.curve.type === 'arc',
    );
    if (!wall) throw new Error('test setup: no cylinder wall');
    return { mesh, wall };
}

/** A free wire between two points on the wall, carrying `trim`. */
function trimWire(mesh: HalfEdgeMesh, p: Vector3, q: Vector3, trim: SurfaceTrim): HalfEdge {
    const a = mesh.addVertex(p);
    const b = mesh.addVertex(q);
    const he = mesh.makeBezierEdge(a, b, { type: 'bezier-cubic', controls: [p.clone(), p.clone(), q.clone(), q.clone()] });
    he.curve = trim;
    he.twin!.curve = trim;
    return he;
}

/** The wall point `S(u, v)`, read through the trim evaluator itself. */
function wallPoint(mesh: HalfEdgeMesh, wall: Face, u: number, v: number): Vector3 {
    const trim: SurfaceTrim = { type: 'surface-trim', hostFaceId: wall.id, uvCurve: { type: 'uv-line', start: [u, v], end: [u, v] } };
    return tessellateSurfaceTrim(trim, wall, mesh)![0];
}

/** The two halves are `start → mid` and `mid → end` of one uv-line. */
function expectUvLineHalves(halves: HalfEdge[], start: [number, number], mid: [number, number], end: [number, number]): void {
    const lines = halves.map((h) => (h.curve as SurfaceTrim).uvCurve)
        .map((c) => { if (c.type !== 'uv-line') throw new Error(c.type); return c; });
    const first = lines.find((c) => Math.abs(c.start[0] - start[0]) < 1e-12 && Math.abs(c.start[1] - start[1]) < 1e-12)!;
    const second = lines.find((c) => c !== first)!;
    expect(first).toBeDefined();
    for (const k of [0, 1]) {
        expect(first.end[k]).toBeCloseTo(mid[k], 9);
        expect(second.start[k]).toBeCloseTo(mid[k], 9);
        expect(second.end[k]).toBeCloseTo(end[k], 12);
    }
}

/** Each half's drawn curve starts at its own origin and ends at its own destination. */
function expectHalvesRunFromTheirOrigins(mesh: HalfEdgeMesh, wall: Face, halves: HalfEdge[]): void {
    for (const h of halves) {
        const raw = tessellateSurfaceTrim(h.curve as SurfaceTrim, wall, mesh)!;
        const o = h.twin!.vertex.position;
        const d = h.vertex.position;
        const fwd = raw[0].distanceTo(o) + raw[raw.length - 1].distanceTo(d);
        const rev = raw[0].distanceTo(d) + raw[raw.length - 1].distanceTo(o);
        expect(Math.min(fwd, rev)).toBeLessThan(1e-7);
    }
}

describe('splitEdge on a surface trim: split in (u, v), on the wall', () => {
    for (const reversed of [false, true]) {
        it(`uv-line across a cylinder wall${reversed ? ', walked from its end' : ''}`, () => {
            const { mesh, wall } = cylinder();
            const trim: SurfaceTrim = { type: 'surface-trim', hostFaceId: wall.id, uvCurve: { type: 'uv-line', start: [0.1, 0.2], end: [0.4, 0.8] } };
            const P = wallPoint(mesh, wall, 0.1, 0.2);
            const Q = wallPoint(mesh, wall, 0.4, 0.8);
            const he = trimWire(mesh, reversed ? Q : P, reversed ? P : Q, trim);
            const target = wallPoint(mesh, wall, 0.25, 0.5);
            const M = mesh.splitEdge(he, target);

            expect(M.position.distanceTo(target)).toBeLessThan(1e-7);
            expect(Math.hypot(M.position.x, M.position.y)).toBeCloseTo(3, 9);
            const halves = halvesAt(mesh, M);
            for (const h of halves) {
                expect(h.curve.type).toBe('surface-trim');
                expect(h.twin!.curve).toBe(h.curve);
            }
            // The halves are the original segment in (u, v), cut at (0.25, 0.5).
            expectUvLineHalves(halves, [0.1, 0.2], [0.25, 0.5], [0.4, 0.8]);
            expectHalvesRunFromTheirOrigins(mesh, wall, halves);
        });
    }

    it('uv-arc on a cylinder wall', () => {
        const { mesh, wall } = cylinder();
        const trim: SurfaceTrim = {
            type: 'surface-trim', hostFaceId: wall.id,
            uvCurve: { type: 'uv-arc', center: [0.3, 0.5], radius: 0.15, startAngle: 0.2, sweepAngle: 2.4 },
        };
        const end = (angle: number) => wallPoint(mesh, wall, 0.3 + 0.15 * Math.cos(angle), 0.5 + 0.15 * Math.sin(angle));
        const he = trimWire(mesh, end(0.2), end(2.6), trim);
        const target = end(1.1);
        const M = mesh.splitEdge(he, target);
        expect(M.position.distanceTo(target)).toBeLessThan(1e-7);
        const arcs = halvesAt(mesh, M)
            .map((h) => (h.curve as SurfaceTrim).uvCurve)
            .map((c) => { if (c.type !== 'uv-arc') throw new Error(c.type); return c; })
            .sort((p, q) => p.startAngle - q.startAngle);
        for (const c of arcs) {
            expect(c.center).toEqual([0.3, 0.5]);
            expect(c.radius).toBe(0.15);
        }
        expect(arcs[0].startAngle).toBeCloseTo(0.2, 12);
        expect(arcs[0].sweepAngle).toBeCloseTo(0.9, 9);
        expect(arcs[1].startAngle).toBeCloseTo(1.1, 9);
        expect(arcs[1].sweepAngle).toBeCloseTo(1.5, 9);
        expectHalvesRunFromTheirOrigins(mesh, wall, halvesAt(mesh, M));
    });

    it('a uv-line that crosses a closed band\'s seam (continuous u) splits on the right side of it', () => {
        const { mesh, wall } = cylinder();
        const trim: SurfaceTrim = { type: 'surface-trim', hostFaceId: wall.id, uvCurve: { type: 'uv-line', start: [0.9, 0.3], end: [1.1, 0.7] } };
        const he = trimWire(mesh, wallPoint(mesh, wall, 0.9, 0.3), wallPoint(mesh, wall, 0.1, 0.7), trim);
        const target = wallPoint(mesh, wall, 0.05, 0.6); // u = 1.05 on the trim
        const M = mesh.splitEdge(he, target);
        expect(M.position.distanceTo(target)).toBeLessThan(1e-7);
        // Cut at u = 1.05 (continuous across the seam), not at u = 0.05.
        expectUvLineHalves(halvesAt(mesh, M), [0.9, 0.3], [1.05, 0.6], [1.1, 0.7]);
        expectHalvesRunFromTheirOrigins(mesh, wall, halvesAt(mesh, M));
    });
});

describe('a curve that cannot be split yet is refused before anything changes', () => {
    // (ADR-026 4c-X splits a developed arc ON its wall as a sweep span; one
    // lifted off it — an Offset bump's rim — is still refused.)
    it('a developed-arc lifted off its wall (an Offset bump\'s rim)', () => {
        const { mesh, wall } = cylinder();
        const trim: SurfaceTrim = {
            type: 'surface-trim', hostFaceId: wall.id, offset: 0.3,
            uvCurve: { type: 'developed-arc', center: [1, 2], radius: 0.5, startAngle: 0, sweepAngle: 1.5 },
        };
        const he = trimWire(mesh, new Vector3(3, 0, 1), new Vector3(0, 3, 1), trim);
        const snapshot = JSON.stringify(mesh.toJSON());
        expect(() => mesh.splitEdge(he, new Vector3(2, 2, 1))).toThrow();
        expect(JSON.stringify(mesh.toJSON())).toBe(snapshot);
    });
});

describe('the cutter leaves Bézier edges alone until it can intersect them exactly', () => {
    it('a line drawn across a Bézier wire does not split it at the chord', () => {
        const { mesh, he, curve } = bezierWire('bezier-cubic', false);
        // A line crossing the CHORD (0,0,0)→(6,0,0) at x = 3, far from the curve.
        const a = mesh.addVertex(at(3, -2, 0));
        const b = mesh.addVertex(at(3, 2, 0));
        sketchDrawSegment(mesh, a, b);
        expect(he.curve).toBe(curve);
        expect(mesh.halfEdges.has(he.id)).toBe(true);
        const bezierPairs = [...mesh.halfEdges.values()].filter((h) => h.curve.type === 'bezier-cubic');
        expect(bezierPairs).toHaveLength(2);
    });
});

describe('an arc split at a point beside it', () => {
    // Fuzz hunt bucket 1f6a46c440: the new vertex stayed at the requested
    // point while the arc was cut at that point's angle, so both pieces
    // ended away from it (validator rule 31).
    it('puts the new vertex on the arc, where both pieces end', () => {
        const mesh = new HalfEdgeMesh();
        const a = mesh.addVertex(at(1, 0, 0));
        const b = mesh.addVertex(at(0, 1, 0));
        const center = at(0, 0, 0);
        const normal = new Vector3(0, 0, 1).transformDirection(FRAME);
        const refAxis = new Vector3().subVectors(a.position, center).normalize();
        const he = mesh.makeArcEdge(a, b, { type: 'arc', center, normal, radius: 1, startAngle: 0, sweepAngle: Math.PI / 2, refAxis }, true);
        const m = mesh.splitEdge(he, at(2, 2, 0.5));
        expect(m.position.distanceTo(at(Math.SQRT1_2, Math.SQRT1_2, 0))).toBeLessThan(1e-12);
        expect(validateMesh(mesh)).toEqual([]);
    });
});
