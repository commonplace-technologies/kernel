/**
 * ADR-106 Phase 2 — the `surface-intersection` edge kind: evaluation,
 * the three samplers, twins, save / load, transforms, reversal, the
 * validator's rule 37, and the operations that refuse it.
 *
 * The fixture (`SurfaceIntersectionEdge.testutil.ts`) is a two-face sheet
 * of two twisted quads sharing part of their intersection curve. A point
 * is "on" a quad when its closest-point projection onto that quad's rail
 * pair is at zero distance: an independent reading from the solver that
 * produced the point.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { Matrix4, Quaternion, Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import {
    sampleHalfEdgeAtParameters,
    sampleHalfEdgeUniform,
    tessellateHalfEdge,
} from './EdgeTessellation';
import { edgeCurveFromJSON, edgeCurveToJSON, type SurfaceIntersectionCurve } from './EdgeCurve';
import { reverseEdgeCurve } from './CuboidBuilder';
import { projectToRailPair, railPairScale, type RailPairValue } from '../math/RailPairSurface';
import { halfEdgeToMeshGL } from './MeshGLConverter';
import { bakeRigidTransform } from '../scene/bakeRigidTransform';
import { placeMeshForCompose } from '../scene/PlaceMesh';
import { forgetSurfaceIntersection, surfaceIntersectionNodePoints } from './SurfaceIntersectionCore';
import { IDENTITY_PLACE, intersectionSheet, tiltedPlace, type Place } from './SurfaceIntersectionEdge.testutil';
import { rewriteCurveRecord } from './EdgeCurveCopy.testutil';

/** A 5 mm chord: the bound this test was written against (the old absolute
 * render deviation); every curve here is drawn finer, at 1e-3 of its size. */
const CHORD_5MM = 5e-3;

beforeAll(async () => { await loadDevelopedArcEvaluator(); });

const PLACES: Array<{ name: string; place: Place }> = [
    { name: 'axis-aligned', place: IDENTITY_PLACE },
    { name: 'rotated, off-origin', place: tiltedPlace(1, 0.7, new Vector3(40, -25, 12)) },
    { name: 'building scale, rotated, off-origin', place: tiltedPlace(25, 1.9, new Vector3(300, -200, 40)) },
];

/** The largest distance of any point from a surface, by projection. */
const off = (rails: RailPairValue, pts: readonly Vector3[]): number =>
    Math.max(...pts.map((p) => projectToRailPair(rails, p).dist));

const findEdge = (mesh: HalfEdgeMesh) =>
    [...mesh.halfEdges.values()].find((h) => h.curve.type === 'surface-intersection' && h.face?.surface.kind === 'trimmed-rail'
        && mesh.getFaceVertices(h.face, 'outer').length === 4)!;

describe.each(PLACES)('surface-intersection edge — $name', ({ place }) => {
    it('the fixture is a valid mesh under every rule, 21 and 24 included', () => {
        const { mesh } = intersectionSheet(place);
        expect(validateMesh(mesh)).toEqual([]);
        expect(mesh.faces.size).toBe(2);
    });

    it('tessellates onto both surfaces, within the deviation asked for, and the twin is its reverse', () => {
        const { s1, s2, edge } = intersectionSheet(place);
        const scale = Math.max(railPairScale(s1), railPairScale(s2));
        const fine = sampleHalfEdgeUniform(edge, 2001);
        for (const deviation of [CHORD_5MM * scale, 1e-5 * scale]) {
            const pts = tessellateHalfEdge(edge, deviation);
            expect(pts.length).toBeGreaterThan(2);
            expect(off(s1, pts)).toBeLessThan(1e-10 * scale);
            expect(off(s2, pts)).toBeLessThan(1e-10 * scale);
            expect(pts[0].distanceTo(edge.twin!.vertex.position)).toBe(0);
            expect(pts[pts.length - 1].distanceTo(edge.vertex.position)).toBe(0);
            // Every point of the true curve is within the deviation of the polyline.
            let sag = 0;
            for (const p of fine) {
                let d = Infinity;
                for (let k = 0; k + 1 < pts.length; k++) {
                    const ab = pts[k + 1].clone().sub(pts[k]);
                    const t = Math.min(1, Math.max(0, p.clone().sub(pts[k]).dot(ab) / ab.lengthSq()));
                    d = Math.min(d, p.distanceTo(ab.multiplyScalar(t).add(pts[k])));
                }
                sag = Math.max(sag, d);
            }
            expect(sag).toBeLessThanOrEqual(deviation * 1.01);
            const back = tessellateHalfEdge(edge.twin!, deviation);
            expect(back.length).toBe(pts.length);
            back.reverse().forEach((p, k) => expect(p.distanceTo(pts[k])).toBe(0));
        }
        // A tighter deviation takes more points.
        expect(tessellateHalfEdge(edge, 1e-6 * scale).length)
            .toBeGreaterThan(tessellateHalfEdge(edge, CHORD_5MM * scale).length);
    });

    it('the samplers land on both surfaces, pin the ends to the vertices, and read the twin backwards', () => {
        const { s1, s2, edge } = intersectionSheet(place);
        const scale = Math.max(railPairScale(s1), railPairScale(s2));
        const uniform = sampleHalfEdgeUniform(edge, 17);
        expect(uniform).toHaveLength(17);
        expect(uniform[0].distanceTo(edge.twin!.vertex.position)).toBe(0);
        expect(uniform[16].distanceTo(edge.vertex.position)).toBe(0);
        expect(off(s1, uniform)).toBeLessThan(1e-10 * scale);
        expect(off(s2, uniform)).toBeLessThan(1e-10 * scale);

        const params = [0, 0.2, 0.55, 0.9, 1];
        const there = sampleHalfEdgeAtParameters(edge, params);
        const back = sampleHalfEdgeAtParameters(edge.twin!, params.map((u) => 1 - u));
        there.forEach((p, k) => expect(p.distanceTo(back[k])).toBeLessThan(1e-12 * scale));
        expect(there[0].distanceTo(edge.twin!.vertex.position)).toBe(0);
        expect(there[4].distanceTo(edge.vertex.position)).toBe(0);
        // The interior points are distinct points of the curve, in order.
        expect(there[1].distanceTo(there[2])).toBeGreaterThan(1e-3 * scale);
        expect(off(s2, there)).toBeLessThan(1e-10 * scale);
    });

    it('survives save and load: same points, one object for both half-edges, still valid', () => {
        const { mesh, edge } = intersectionSheet(place);
        const before = tessellateHalfEdge(edge, 1e-4);
        const copy = new HalfEdgeMesh();
        copy.fromJSON(JSON.parse(JSON.stringify(mesh.toJSON())));
        expect(validateMesh(copy)).toEqual([]);
        const e2 = copy.halfEdges.get(edge.id)!;
        expect(e2.curve.type).toBe('surface-intersection');
        expect(e2.twin!.curve).toBe(e2.curve);
        expect(e2.curve).not.toBe(edge.curve);
        const after = tessellateHalfEdge(e2, 1e-4);
        expect(after.length).toBe(before.length);
        after.forEach((p, k) => expect(p.equals(before[k])).toBe(true));
        // And the JSON is stable through a second round trip.
        const again = new HalfEdgeMesh();
        again.fromJSON(copy.toJSON());
        expect(JSON.stringify(again.toJSON())).toBe(JSON.stringify(copy.toJSON()));
    });

    it('a rigid transform baked into the mesh carries the edge with it', () => {
        const { mesh, edge } = intersectionSheet(place);
        const before = sampleHalfEdgeUniform(edge, 33);
        const m = new Matrix4().compose(
            new Vector3(7, -3, 11), new Quaternion().setFromAxisAngle(new Vector3(2, -1, 0.5).normalize(), 1.1), new Vector3(1, 1, 1),
        );
        bakeRigidTransform(mesh, m);
        expect(validateMesh(mesh)).toEqual([]);
        const moved = sampleHalfEdgeUniform(mesh.halfEdges.get(edge.id)!, 33);
        const size = before[0].length() + 20;
        moved.forEach((p, k) => expect(p.distanceTo(before[k].clone().applyMatrix4(m))).toBeLessThan(1e-11 * size));
    });

    it('a placement with uniform scale (the compositor\'s) carries the edge with it', () => {
        const { mesh, edge } = intersectionSheet(place);
        const before = sampleHalfEdgeUniform(edge, 33);
        const m = new Matrix4().compose(
            new Vector3(-4, 9, 2), new Quaternion().setFromAxisAngle(new Vector3(0.3, 1, -0.2).normalize(), 0.6), new Vector3(2.5, 2.5, 2.5),
        );
        const placed = placeMeshForCompose(mesh, m);
        expect(placed).not.toBe(mesh);
        expect(validateMesh(placed)).toEqual([]);
        const moved = sampleHalfEdgeUniform(placed.halfEdges.get(edge.id)!, 33);
        const size = 2.5 * before[0].length() + 20;
        moved.forEach((p, k) => expect(p.distanceTo(before[k].clone().applyMatrix4(m))).toBeLessThan(1e-11 * size));
        // The source mesh is untouched.
        sampleHalfEdgeUniform(edge, 33).forEach((p, k) => expect(p.equals(before[k])).toBe(true));
    });

    it('renders watertight across the edge: both faces read one set of rim samples (ADR-106 D4)', () => {
        const { mesh, s1, s2, edge } = intersectionSheet(place);
        const scale = Math.max(railPairScale(s1), railPairScale(s2));
        const gl = halfEdgeToMeshGL(mesh, 0);
        const P = (i: number): Vector3 => new Vector3(
            gl.vertProperties[i * gl.numProp], gl.vertProperties[i * gl.numProp + 1], gl.vertProperties[i * gl.numProp + 2],
        );
        expect(gl.triVerts.length / 3).toBeGreaterThan(4);
        // Directed edges with no opposite: the soup's boundary.
        const seen = new Set<string>();
        for (let k = 0; k < gl.triVerts.length; k += 3) {
            for (let e = 0; e < 3; e++) seen.add(`${gl.triVerts[k + e]}>${gl.triVerts[k + (e + 1) % 3]}`);
        }
        const open: Array<[number, number]> = [];
        for (const key of seen) {
            const [a, b] = key.split('>').map(Number);
            if (!seen.has(`${b}>${a}`)) open.push([a, b]);
        }
        // The sheet has an outer boundary, so some edges are open. None of
        // them may run along the shared curve: a crack there would show
        // as open edges whose two ends are both on it.
        const curvePts = sampleHalfEdgeUniform(edge, 801);
        const onCurve = (p: Vector3): boolean => curvePts.some((q) => q.distanceTo(p) < 2 * CHORD_5MM);
        const ends = [edge.vertex.position, edge.twin!.vertex.position];
        const isEnd = (p: Vector3): boolean => ends.some((q) => q.distanceTo(p) < 1e-9 * scale);
        expect(open.length).toBeGreaterThan(0);
        // An open edge on the sheet's own straight outline is the sheet's
        // boundary, wherever it is (a face cut into rows puts a point on
        // its outline within the tolerance above of the curve's end).
        const outline = [...mesh.halfEdges.values()]
            .filter((he) => he.face && he.twin && !he.twin.face && he.curve.type === 'line')
            .map((he) => [he.twin!.vertex.position, he.vertex.position] as const);
        const onOutline = (p: Vector3): boolean => outline.some(([a, b]) => {
            const ab = b.clone().sub(a);
            const t = Math.min(1, Math.max(0, p.clone().sub(a).dot(ab) / ab.lengthSq()));
            return a.clone().addScaledVector(ab, t).distanceTo(p) < 1e-6 * scale;
        });
        for (const [a, b] of open) {
            const pa = P(a), pb = P(b);
            const alongCurve = onCurve(pa) && onCurve(pb) && !(isEnd(pa) && isEnd(pb))
                && onCurve(pa.clone().lerp(pb, 0.5)) && !(onOutline(pa) && onOutline(pb));
            expect(alongCurve).toBe(false);
        }
        // Every vertex the two faces share along the rim is within the
        // render deviation of BOTH surfaces.
        const used = new Set<number>(gl.triVerts);
        let rim = 0;
        for (const i of used) {
            const p = P(i);
            if (!onCurve(p)) continue;
            rim++;
            expect(projectToRailPair(s1, p).dist).toBeLessThan(2 * CHORD_5MM);
            expect(projectToRailPair(s2, p).dist).toBeLessThan(2 * CHORD_5MM);
        }
        expect(rim).toBeGreaterThan(2);
    });

    it('reverses as the same curve read from its other end', () => {
        const { curve } = intersectionSheet(place);
        const reversed = edgeCurveFromJSON(reverseEdgeCurve(edgeCurveToJSON(curve))) as SurfaceIntersectionCurve;
        expect(reversed.type).toBe('surface-intersection');
        const a = surfaceIntersectionNodePoints(curve);
        const b = surfaceIntersectionNodePoints(reversed).reverse();
        expect(b.length).toBe(a.length);
        b.forEach((p, k) => expect(p.distanceTo(a[k])).toBe(0));
        expect(reversed.hold).toEqual(curve.hold.slice().reverse());
        // The fixture's spans all hold the same parameter; a chart with
        // mixed spans must come back with them in reverse order too.
        const mixed: SurfaceIntersectionCurve = {
            ...curve,
            nodes: curve.nodes.slice(0, 4).map((n) => [n[0], n[1], n[2], n[3]]),
            hold: ['u', 's', 'seam'],
        };
        const back = edgeCurveFromJSON(reverseEdgeCurve(edgeCurveToJSON(mixed))) as SurfaceIntersectionCurve;
        expect(back.hold).toEqual(['seam', 's', 'u']);
        expect(back.nodes).toEqual(mixed.nodes.slice().reverse());
    });
});

describe('surface-intersection edge — validator rule 37', () => {
    const errorsOf = (mutate: (s: ReturnType<typeof intersectionSheet>) => void): string[] => {
        const s = intersectionSheet(PLACES[1].place);
        // A record is never written in place (`EdgeCurveCopy.ts`): bend a copy.
        rewriteCurveRecord(s.mesh, s.curve, (c) => mutate({ ...s, curve: c }));
        forgetSurfaceIntersection(s.curve);
        return validateMesh(s.mesh).filter((e) => e.includes('surface-intersection'));
    };

    it('(a) a malformed chart', () => {
        expect(errorsOf((s) => { s.curve.hold.pop(); })[0]).toMatch(/chart is malformed/);
        expect(errorsOf((s) => { s.curve.nodes[3][1] = 1.4; })[0]).toMatch(/parameter outside \[0, 1\]/);
        expect(errorsOf((s) => { s.curve.nodes[3][0] = NaN; })[0]).toMatch(/parameter outside \[0, 1\]/);
    });

    it('(c) nodes that are not on both surfaces', () => {
        // The second surface moved out from under the chart.
        const errors = errorsOf((s) => {
            const seg = s.curve.surfaces[1].railA as { a: Vector3; b: Vector3 };
            s.curve.surfaces[1] = { railA: { type: 'segment', a: seg.a.clone().add(new Vector3(0.3, 0, 0)), b: seg.b }, railB: s.curve.surfaces[1].railB };
        });
        expect(errors[0]).toMatch(/nodes are not on both surfaces/);
        // A node's own parameters nudged.
        expect(errorsOf((s) => { s.curve.nodes[5][3] = Math.min(1, s.curve.nodes[5][3] + 0.01); })[0])
            .toMatch(/nodes are not on both surfaces/);
    });

    it('(d) a vertex moved off the end of the curve', () => {
        expect(errorsOf((s) => { s.edge.vertex.position.add(new Vector3(0.05, 0, 0)); })
            .some((e) => /does not start and end at the edge's vertices/.test(e))).toBe(true);
    });

    it('(f) a face beside it whose surface is not one of the edge\'s', () => {
        const errors = errorsOf((s) => {
            if (s.faceB.surface.kind !== 'trimmed-rail') throw new Error('fixture');
            const r = s.faceB.surface.rails;
            const shift = (c: typeof r.railA) => {
                const g = c as { a: Vector3; b: Vector3 };
                return { type: 'segment' as const, a: g.a.clone().add(new Vector3(0, 0.4, 0)), b: g.b.clone().add(new Vector3(0, 0.4, 0)) };
            };
            s.faceB.surface = { kind: 'trimmed-rail', sourceKind: 'ruled', rails: { railA: shift(r.railA), railB: shift(r.railB) } };
        });
        expect(errors.some((e) => new RegExp("does not lie on face .*'s surface").test(e))).toBe(true);
    });

    it('a twin that does not share the curve object', () => {
        const s = intersectionSheet(PLACES[1].place);
        s.edge.twin!.curve = { ...s.curve };
        expect(validateMesh(s.mesh).some((e) => /is not shared with its twin/.test(e))).toBe(true);
    });

    it('the untouched fixture reports nothing (control)', () => {
        expect(errorsOf(() => undefined)).toEqual([]);
    });
});

describe('surface-intersection edge — operations that do not take it', () => {
    it('findEdge sanity: the fixture exposes exactly one such edge pair', () => {
        const { mesh } = intersectionSheet();
        const all = [...mesh.halfEdges.values()].filter((h) => h.curve.type === 'surface-intersection');
        expect(all).toHaveLength(2);
        expect(all[0].curve).toBe(all[1].curve);
        expect(findEdge(mesh)).toBeDefined();
    });
});
