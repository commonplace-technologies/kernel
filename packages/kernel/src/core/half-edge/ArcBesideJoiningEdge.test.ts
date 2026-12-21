/**
 * An arc between two vertices that an edge of another shape already joins
 * (`HalfEdgeMesh.arcBesideJoiningEdge`). Before, `makeArcEdge` returned the
 * edge already there as if it were the arc, so a half-circle struck between
 * two points of a face's edge (an arch on a wall's edge) was not drawn.
 *
 * The kernel calls (`makeArcEdgeWithCrossings`, `makeArcEdge` with an
 * elliptic arc) and the commit imprint's join (a wire brought onto a
 * face's edge) are checked here; the drawing tools and Make Geometry, with
 * the W13 gate armed, in a host test.
 *
 * Ground truth: closed-form areas of circular segments and half-ellipses,
 * the area under the Bézier fixture's own polynomial, and the plane of the
 * face. Three frames (axis-aligned; skew and off-origin; building scale,
 * tilted and off-origin). Validator rules 20, 22, 23 and 31.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge, type Vertex } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { computeFaceSurfaceArea } from './FaceArea';
import { densifyLoop, newellNormal } from './ShortCurvedLoop';
import { addCuboidShell } from './CuboidBuilder';
import type { BezierCurve, EllipseCurve } from './EdgeCurve';
import { arcFromThreePoints } from '../math/ArcMath';
import { FRAMES, handFace, type Frame } from '../math/CurveSurfaceIntersection.testutil';
import { loadCommitImprint, type CommitImprintImpl } from './CommitImprintCore';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';

const T = 60_000;
let impl: CommitImprintImpl;
beforeAll(async () => { impl = (await loadCommitImprint()).COMMIT_IMPRINT_IMPL; }, T);

const OPTS = { checkCoplanarFold: true, checkLoopMembership: true, checkFaceLiveness: true } as const;
const v3 = (x: number, y: number, z = 0) => new Vector3(x, y, z);
const counts = (m: HalfEdgeMesh) => ({ V: m.vertices.size, E: m.halfEdges.size / 2, F: m.faces.size });

/** Area of a circular segment of radius `r` and sagitta `s` (0 < s < 2r). */
const segment = (r: number, s: number): number => r * r * Math.acos((r - s) / r) - (r - s) * Math.sqrt(2 * r * s - s * s);
/** The radius of the circle through a chord of length `c` with sagitta `s`. */
const radiusOf = (c: number, s: number): number => (c * c / 4 + s * s) / (2 * s);

const areas = (mesh: HalfEdgeMesh, f: Frame): number[] =>
    [...mesh.faces.values()].map((x) => computeFaceSurfaceArea(mesh, x) / (f.k * f.k)).sort((a, b) => a - b);

const normalOf = (mesh: HalfEdgeMesh, face: Face): Vector3 =>
    newellNormal(densifyLoop(mesh.getFaceHalfEdges(face))).normalize();

/** The 4 × 3 rectangle, drawn edge by edge, with the bottom edge split at (3, 0) and (1, 0). */
function rectangle(f: Frame): { mesh: HalfEdgeMesh; a: Vertex; b: Vertex } {
    const mesh = new HalfEdgeMesh();
    const vs = [v3(0, 0), v3(4, 0), v3(4, 3), v3(0, 3)].map((p) => mesh.addVertex(f.map(p)));
    for (let i = 0; i < 4; i++) sketchDrawSegment(mesh, vs[i], vs[(i + 1) % 4]);
    const split = (x: number) => mesh.splitEdge(mesh.findEdgeAtPoint(f.map(v3(x, 0)), 1e-6 * f.k)!, f.map(v3(x, 0)));
    return { mesh, a: split(3), b: split(1) };
}

/** The arc from (3, 0) to (1, 0) through `(2, y, z)` (local), drawn with `makeArcEdgeWithCrossings`. */
function arch(mesh: HalfEdgeMesh, f: Frame, a: Vertex, b: Vertex, y: number, z = 0): HalfEdge[] {
    const arc = arcFromThreePoints(f.map(v3(3, 0)), f.map(v3(2, y, z)), f.map(v3(1, 0)));
    return mesh.makeArcEdgeWithCrossings(a, b, arc, true);
}

const clean = (mesh: HalfEdgeMesh): void => {
    expect(validateMesh(mesh, undefined, OPTS)).toEqual([]);
    const copy = new HalfEdgeMesh();
    copy.fromJSON(JSON.parse(JSON.stringify(mesh.toJSON())));
    expect(validateMesh(copy, undefined, OPTS)).toEqual([]);
};

describe.each(FRAMES)('an arc beside the edge that joins its ends — $name', (f: Frame) => {
    it('a half-circle bulging into the face cuts a half-disc off it', () => {
        const { mesh, a, b } = rectangle(f);
        const out = arch(mesh, f, a, b, 1);
        expect(out.map((h) => h.curve.type)).toEqual(['arc']);
        expect(out[0].twin!.vertex).toBe(a);
        expect(out[0].vertex).toBe(b);
        expect(counts(mesh)).toEqual({ V: 6, E: 7, F: 2 });
        const got = areas(mesh, f);
        expect(got[0]).toBeCloseTo(Math.PI / 2, 6);
        expect(got[1]).toBeCloseTo(12 - Math.PI / 2, 6);
        expect(!!out[0].face && !!out[0].twin!.face).toBe(true);
        clean(mesh);
    });

    it('a shallow arc cuts the circular segment off the face', () => {
        const { mesh, a, b } = rectangle(f);
        const out = arch(mesh, f, a, b, 0.5);
        expect(out.map((h) => h.curve.type)).toEqual(['arc']);
        expect(counts(mesh)).toEqual({ V: 6, E: 7, F: 2 });
        const seg = segment(radiusOf(2, 0.5), 0.5);
        const got = areas(mesh, f);
        expect(got[0]).toBeCloseTo(seg, 6);
        expect(got[1]).toBeCloseTo(12 - seg, 6);
        clean(mesh);
    });

    it('bulging out of an open sheet: the half-disc is a new face, wound like the sheet', () => {
        const { mesh, a, b } = rectangle(f);
        const [sheet] = mesh.faces.values();
        const n = normalOf(mesh, sheet);
        const out = arch(mesh, f, a, b, -1);
        expect(out.map((h) => h.curve.type)).toEqual(['arc']);
        expect(counts(mesh)).toEqual({ V: 6, E: 7, F: 2 });
        const got = areas(mesh, f);
        expect(got[0]).toBeCloseTo(Math.PI / 2, 6);
        expect(got[1]).toBeCloseTo(12, 6);
        const disc = [...mesh.faces.values()].find((x) => x !== sheet)!;
        expect(normalOf(mesh, disc).dot(n)).toBeGreaterThan(1 - 1e-9);
        // The arc is on the rim: one side is the half-disc, the other open.
        expect([!!out[0].face, !!out[0].twin!.face].sort()).toEqual([false, true]);
        clean(mesh);
    });

    it('standing out of the face\'s plane (an arch on the edge): a wire beside the edge', () => {
        const { mesh, a, b } = rectangle(f);
        const out = arch(mesh, f, a, b, 0, 1);
        expect(out.map((h) => h.curve.type)).toEqual(['arc']);
        expect(counts(mesh)).toEqual({ V: 6, E: 7, F: 1 });
        expect(out[0].face).toBeNull();
        expect(out[0].twin!.face).toBeNull();
        expect(areas(mesh, f)[0]).toBeCloseTo(12, 6);
        clean(mesh);
    });

    it('the same arc drawn twice is the one edge', () => {
        const { mesh, a, b } = rectangle(f);
        const first = arch(mesh, f, a, b, 1);
        const before = counts(mesh);
        const second = arch(mesh, f, a, b, 1);
        expect(counts(mesh)).toEqual(before);
        expect(second[0] === first[0] || second[0] === first[0].twin).toBe(true);
        clean(mesh);
    });

    it('beside an arc of another radius: a shallower arc inside the half-disc divides it', () => {
        const { mesh, a, b } = rectangle(f);
        arch(mesh, f, a, b, 1);
        const out = arch(mesh, f, a, b, 0.5);
        expect(out.map((h) => h.curve.type)).toEqual(['arc']);
        expect(counts(mesh)).toEqual({ V: 6, E: 8, F: 3 });
        const seg = segment(radiusOf(2, 0.5), 0.5);
        const got = areas(mesh, f);
        expect(got[0]).toBeCloseTo(seg, 6);
        expect(got[1]).toBeCloseTo(Math.PI / 2 - seg, 6);
        expect(got[2]).toBeCloseTo(12 - Math.PI / 2, 6);
        clean(mesh);
    });

    it('beside an arc of another radius: a deeper arc outside the half-disc divides the rest', () => {
        const { mesh, a, b } = rectangle(f);
        arch(mesh, f, a, b, 1);
        const out = arch(mesh, f, a, b, 1.5);
        expect(out.map((h) => h.curve.type)).toEqual(['arc']);
        expect(counts(mesh)).toEqual({ V: 6, E: 8, F: 3 });
        const big = segment(radiusOf(2, 1.5), 1.5);
        const got = areas(mesh, f);
        expect(got[0]).toBeCloseTo(big - Math.PI / 2, 6);
        expect(got[1]).toBeCloseTo(Math.PI / 2, 6);
        expect(got[2]).toBeCloseTo(12 - big, 6);
        clean(mesh);
    });

    it('beside a Bézier edge of the face: the arc cuts the lens between them off', () => {
        const mesh = new HalfEdgeMesh();
        // The bottom edge from (1, 0) to (3, 0) is a cubic dipping 3/8 below
        // the chord: y(t) = −1.5 t(1 − t), x(t) = 1 + 2t, area under it 1/2.
        const bez: BezierCurve = {
            type: 'bezier-cubic',
            controls: [v3(1, 0), v3(5 / 3, -0.5), v3(7 / 3, -0.5), v3(3, 0)].map((p) => f.map(p)) as BezierCurve['controls'],
        };
        const line = { type: 'line' } as const;
        handFace(mesh, [v3(0, 0), v3(1, 0), v3(3, 0), v3(4, 0), v3(4, 3), v3(0, 3)].map((p) => f.map(p)),
            () => ({ kind: 'planar' }), { curves: [line, bez, line, line, line, line] });
        mesh.fromJSON(mesh.toJSON());
        const at = (x: number) => [...mesh.vertices.values()].find((v) => v.position.distanceTo(f.map(v3(x, 0))) < 1e-9 * f.k)!;
        expect(areas(mesh, f)[0]).toBeCloseTo(12.5, 6);
        const out = arch(mesh, f, at(3), at(1), 1);
        expect(out.map((h) => h.curve.type)).toEqual(['arc']);
        expect(counts(mesh)).toEqual({ V: 6, E: 7, F: 2 });
        const got = areas(mesh, f);
        expect(got[0]).toBeCloseTo(Math.PI / 2 + 0.5, 6);
        expect(got[1]).toBeCloseTo(12 - Math.PI / 2, 6);
        clean(mesh);
    });

    it('an elliptic arc (makeArcEdge): the half-ellipse is cut off the face', () => {
        const { mesh, a, b } = rectangle(f);
        // Center (2, 0), semi-axes 1 along the edge and 0.5 into the face; from θ = 0 to π.
        const ellipse: EllipseCurve = {
            type: 'ellipse', center: f.map(v3(2, 0)), axisU: f.dir(v3(1, 0)).multiplyScalar(f.k),
            axisV: f.dir(v3(0, 0.5)).multiplyScalar(f.k), startAngle: 0, sweepAngle: Math.PI,
        };
        const he = mesh.makeArcEdge(a, b, ellipse, false, true);
        expect(he.curve.type).toBe('ellipse');
        expect(counts(mesh)).toEqual({ V: 6, E: 7, F: 2 });
        const got = areas(mesh, f);
        expect(got[0]).toBeCloseTo(Math.PI / 4, 6);
        expect(got[1]).toBeCloseTo(12 - Math.PI / 4, 6);
        clean(mesh);
    });

    it('a closed box: in the top\'s plane the arc divides the top, in a side\'s the side, out of both a wire', () => {
        for (const [y, z, top, side] of [[1, 0, true, false], [0, -1, false, true], [-1, 1, false, false], [-1, 0, false, false]] as const) {
            const mesh = new HalfEdgeMesh();
            // The box [0, 4] × [0, 3] × [−3, 0]: its top is the rectangle's plane.
            addCuboidShell(mesh, { min: v3(0, 0, -3), max: v3(4, 3, 0) });
            for (const v of mesh.vertices.values()) v.position.copy(f.map(v.position));
            mesh.fromJSON(mesh.toJSON());
            const split = (x: number) => mesh.splitEdge(mesh.findEdgeAtPoint(f.map(v3(x, 0)), 1e-6 * f.k)!, f.map(v3(x, 0)));
            const a = split(3), b = split(1);
            const out = arch(mesh, f, a, b, y, z);
            expect(out.map((h) => h.curve.type)).toEqual(['arc']);
            const lens = top || side;
            expect(counts(mesh)).toEqual({ V: 10, E: 15, F: lens ? 7 : 6 });
            const got = areas(mesh, f);
            if (lens) expect(got[0]).toBeCloseTo(Math.PI / 2, 6);
            expect(validateMesh(mesh, lens ? '+1' : undefined, { ...OPTS, expectClosed: lens })).toEqual([]);
            if (!lens) {
                expect(out[0].face === null && out[0].twin!.face === null).toBe(true);
                // A second arc between the same two points, into the top:
                // beside the edge and the wire, it divides the top.
                const again = arch(mesh, f, a, b, 1);
                expect(again.map((h) => h.curve.type)).toEqual(['arc']);
                expect(counts(mesh)).toEqual({ V: 10, E: 16, F: 7 });
                expect(areas(mesh, f)[0]).toBeCloseTo(Math.PI / 2, 6);
                expect(validateMesh(mesh, undefined, OPTS)).toEqual([]);
            }
        }
    });

    // Tool fuzzer pin `circle-wider-than-box-face`: a circle on a box top
    // wider than the top. Its arc out past the edge, in the top's plane,
    // between two points an arc into the top has already joined, is a wire;
    // it was threaded into a sector at each end before it was detached, and
    // joined the loops of the side and of both pieces of the top.
    it('a closed box, the top divided by an arch: an arc out past the edge in the top\'s plane is a wire', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: v3(0, 0, -3), max: v3(4, 3, 0) });
        for (const v of mesh.vertices.values()) v.position.copy(f.map(v.position));
        mesh.fromJSON(mesh.toJSON());
        const split = (x: number) => mesh.splitEdge(mesh.findEdgeAtPoint(f.map(v3(x, 0)), 1e-6 * f.k)!, f.map(v3(x, 0)));
        const a = split(3), b = split(1);
        arch(mesh, f, a, b, 1);
        expect(counts(mesh)).toEqual({ V: 10, E: 15, F: 7 });
        const out = arch(mesh, f, a, b, -1);
        expect(out.map((h) => h.curve.type)).toEqual(['arc']);
        expect(out[0].face === null && out[0].twin!.face === null).toBe(true);
        expect(counts(mesh)).toEqual({ V: 10, E: 16, F: 7 });
        expect(areas(mesh, f)[0]).toBeCloseTo(Math.PI / 2, 6);
        expect(validateMesh(mesh, undefined, OPTS)).toEqual([]);
    });

    it('the commit imprint: an arc wire brought onto the face\'s edge is joined there, in and out', () => {
        for (const y of [1, -1]) {
            const mesh = new HalfEdgeMesh();
            handFace(mesh, [v3(0, 0), v3(4, 0), v3(4, 3), v3(0, 3)].map((p) => f.map(p)), () => ({ kind: 'planar' }));
            const p = mesh.addVertex(f.map(v3(3, 0)));
            const q = mesh.addVertex(f.map(v3(1, 0)));
            const arc = arcFromThreePoints(f.map(v3(3, 0)), f.map(v3(2, y)), f.map(v3(1, 0)));
            const he = mesh.makeArcEdge(p, q, arc, true);
            mesh.fromJSON(mesh.toJSON());
            impl.imprintCommitted(mesh, { halfEdgeIds: [he.id], vertexIds: [p.id, q.id] });
            expect(counts(mesh)).toEqual({ V: 6, E: 7, F: 2 });
            const got = areas(mesh, f);
            expect(got[0]).toBeCloseTo(Math.PI / 2, 6);
            expect(got[1]).toBeCloseTo(y > 0 ? 12 - Math.PI / 2 : 12, 6);
            clean(mesh);
        }
    }, T);
});
