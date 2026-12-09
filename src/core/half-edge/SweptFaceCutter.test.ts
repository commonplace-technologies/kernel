import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { addCurvedPolygonPrismShell } from './CuboidBuilder';
import { LINE_CURVE, edgeCurveToJSON } from './EdgeCurve';
import { arcFromThreePoints } from '../math/ArcMath';
import { computeSignedVolume, validateMesh } from './MeshValidator';
import { loadKernel } from '../kernelLoad';
import { planOffset } from './OffsetPlan';
import { applyFaceOffset, type OffsetNotice } from '../scene/OffsetCore';
import { foldsAlong, sweepDirection, sweptFaceCutter } from './SweptFaceCutter';
import { halfEdgeToMeshGL } from './MeshGLConverter';
import { flatFaceNormal } from './FaceRegion';
import { loadRailSweep } from '../scene/railSweepLoader';

beforeAll(async () => { await Promise.all([loadKernel(), loadRailSweep()]); }, 60000);

/**
 * A lens-like slab `s` across, on the ground and `s/2` thick, its four
 * sides arcs bulging out (as DeepCAD 0000-00005545's is): the left one
 * from (−s, s) through (−1.6 s, 0) to (−s, −s). Its walls are ruled
 * faces, each between two curved ones, so a push of one does not move it
 * in place.
 */
function lensSlab(s: number): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    const P = (x: number, y: number) => new Vector3(x * s, y * s, 0);
    const arc = (a: Vector3, mid: Vector3, b: Vector3) => edgeCurveToJSON(arcFromThreePoints(a, mid, b));
    const [a, b, c, d] = [P(1, -1), P(1, 1), P(-1, 1), P(-1, -1)];
    addCurvedPolygonPrismShell(m, [a, b, c, d], [
        arc(a, P(1.6, 0), b), arc(b, P(0, 1.2), c), arc(c, P(-1.6, 0), d), arc(d, P(0, -1.2), a),
    ], s / 2);
    return m;
}

/** How many faces `m` has, and how many of them are curved: a carve that facets the part loses the one, multiplies the other. */
const facesAndCurved = (m: HalfEdgeMesh) => ({ faces: m.faces.size, curved: [...m.faces.values()].filter((f) => !flatFaceNormal(m, f)).length });

describe('an inward push of a curved wall carves the wall swept, at any scale (DeepCAD 0000-00005545)', () => {
    // The cutter was a prism on the wall's outline, its caps filled as if
    // flat: seen along the push the outline is a line, so the fill was any
    // fan across the strip. Too much or too little came out, by how the
    // scale rounded, and at some scales a sliver along a rim pinched a face.
    for (const s of [0.002, 0.01, 0.02, 0.07, 1, 5.25]) {
        it(`at size ${s}: valid, and exactly the wall's sweep comes out`, () => {
            const m = lensSlab(s);
            const wall = [...m.faces.values()].find((f) => f.surface.kind !== 'planar'
                && m.getFaceVertices(f).every((v) => v.position.x < -0.9 * s))!;
            expect(wall).toBeDefined();
            const d = 0.25 * s;
            expect(planOffset(m, wall, -d).kind).toBe('composer-carve');
            const before = computeSignedVolume(m);
            const shape = facesAndCurved(m);
            const notices: OffsetNotice[] = [];
            const r = applyFaceOffset(m, { faceId: wall.id, distance: -d, shear: new Vector3(), startState: m.toJSON(), operandSign: () => '+1' }, {
                notify: (n) => notices.push(n), formatDistance: String,
            });
            expect(notices).toEqual([]);
            expect(r.applied).toBe(true);
            expect(validateMesh(m, '+1', { expectClosed: true })).toEqual([]);
            // A curve swept by a translation sweeps its width across the
            // push: the chord (2 s) by d, through the slab's thickness (the
            // fanned cap was off by a third), measured on the curved faces'
            // tessellation. R1: carved exactly, nothing
            // became a facet (the composer returned every curved face as
            // triangles).
            const removed = before - computeSignedVolume(m);
            expect(Math.abs(removed - 2 * s * d * (s / 2)) / removed).toBeLessThan(1e-6);
            expect(facesAndCurved(m).curved).toBe(shape.curved);
            expect(facesAndCurved(m).faces).toBeLessThanOrEqual(shape.faces + 2); // the steps beside the wall
        });
    }
});

describe('an inward push of a curved wall that is not an extrusion is carved under its shift, not faceted (R1)', () => {
    // NIST FTC 10 AP242-e2: a ruled wall pushed in was carved by the
    // composer, which rebuilt the whole part from triangles (264 faces to
    // 140,890 flat ones) and was counted a success. A wall whose rails are
    // not one curve moved by one vector is carved by the solid its shift
    // sweeps (FreeformShift, as a freeform face's is).
    it('a lens wall whose top rail bulges further than its bottom one: carved exactly, its curved faces kept', () => {
        const m = lensSlab(1);
        const wall = [...m.faces.values()].find((f) => f.surface.kind !== 'planar'
            && m.getFaceVertices(f).every((v) => v.position.x < -0.9))!;
        const top = m.getFaceEdges(wall, 'outer').find((h) => h.curve.type !== 'line'
            && h.vertex.position.z > 0.25 && h.twin!.vertex.position.z > 0.25)!;
        const bulged = arcFromThreePoints(top.twin!.vertex.position, new Vector3(-1.8, 0, 0.5), top.vertex.position);
        top.curve = bulged;
        top.twin!.curve = bulged;
        expect(planOffset(m, wall, -0.25).kind).toBe('composer-carve');
        const before = computeSignedVolume(m);
        const shape = facesAndCurved(m);
        const notices: OffsetNotice[] = [];
        const r = applyFaceOffset(m, { faceId: wall.id, distance: -0.25, shear: new Vector3(), startState: m.toJSON(), operandSign: () => '+1' }, {
            notify: (n) => notices.push(n), formatDistance: String,
        });
        expect(notices).toEqual([]);
        expect(r.applied).toBe(true);
        expect(validateMesh(m, '+1', { expectClosed: true })).toEqual([]);
        // The wall's chord is 2 across and the slab 0.5 thick: about 2 × 0.25 × 0.5 comes out.
        const removed = before - computeSignedVolume(m);
        expect(removed).toBeGreaterThan(0.2);
        expect(removed).toBeLessThan(0.3);
        // No facets: the pocket's floor is the wall shifted, its sides the
        // rails swept (ruled, or cut into the curved walls beside it).
        expect(facesAndCurved(m).curved).toBeLessThanOrEqual(shape.curved + 2);
        expect(facesAndCurved(m).faces).toBeLessThanOrEqual(shape.faces + 4);
    });
});

describe('sweepDirection', () => {
    it('a cylinder strip seen square on has no axial component, not a rounding one', () => {
        // An arc out along the top rim and back along the bottom one, as a
        // densified wall outline is: its axial Newell sum is pure rounding.
        const rim: Vector3[] = [];
        for (let i = 0; i <= 30; i++) {
            const t = -1.2 + (2.4 * i) / 30;
            rim.push(new Vector3(-0.0595 - 0.0357114 * Math.cos(t), 0.0357114 * Math.sin(t), 0));
        }
        const outline = [...rim.map((p) => p.clone().setZ(0.003)), ...rim.reverse()];
        const n = sweepDirection(outline);
        expect(n.z).toBe(0);
        expect(n.x).toBeCloseTo(-1, 12);
    });

    it('keeps a real tilt', () => {
        const n = sweepDirection([new Vector3(0, 0, 0), new Vector3(1, 0, 1e-9), new Vector3(1, 1, 1e-9), new Vector3(0, 1, 0)]);
        expect(n.x).toBeCloseTo(-1e-9, 20);
        expect(n.x).not.toBe(0);
    });
});

/**
 * A block with a half-round notch in its top (`y = 0`) whose rim runs
 * into the block's side (`x = x0`) tangent to it, as DeepCAD
 * 0060-00605266's does: radius `r`, the side `2 r` deep below the rim
 * line, `t` thick along `z`.
 */
const LINE = edgeCurveToJSON(LINE_CURVE);

function notchedBlock(s: number): { m: HalfEdgeMesh; r: number; t: number } {
    const r = 0.035 * s;
    const t = 0.04 * s;
    const x0 = -0.04936 * s;
    const m = new HalfEdgeMesh();
    const P = (x: number, y: number) => new Vector3(x, y, -0.01082 * s);
    const [a, b, c, d, e] = [P(x0, 0), P(x0 + 2 * r, 0), P(x0 + 2 * r + 0.02 * s, 0), P(x0 + 2 * r + 0.02 * s, -0.06 * s), P(x0, -0.06 * s)];
    addCurvedPolygonPrismShell(m, [a, b, c, d, e], [
        edgeCurveToJSON(arcFromThreePoints(a, P(x0 + r, -r), b)), LINE, LINE, LINE, LINE,
    ], t);
    if (computeSignedVolume(m) < 0) throw new Error('fixture wound inside out');
    return { m, r, t };
}

describe('an inward push of a notch wall whose rim runs into the side of the block (DeepCAD 0060-00605266)', () => {
    // With the outline prism for a cutter this came out with the side
    // face's inner loops wound as its outer one, an inner vertex outside
    // it and two of its edges crossing: the push was refused as an
    // invalid result. The wall swept is the notch made deeper.
    for (const s of [1, 0.1, 25]) {
        it(`at size ${s}: valid, and the notch deepens by exactly the push`, () => {
            const { m, r, t } = notchedBlock(s);
            const wall = [...m.faces.values()].find((f) => !flatFaceNormal(m, f))!;
            expect(wall).toBeDefined();
            const d = 0.0191 * s;
            expect(planOffset(m, wall, -d).kind).toBe('composer-carve');
            const before = computeSignedVolume(m);
            const shape = facesAndCurved(m);
            const notices: OffsetNotice[] = [];
            const res = applyFaceOffset(m, { faceId: wall.id, distance: -d, shear: new Vector3(), startState: m.toJSON(), operandSign: () => '+1' }, {
                notify: (n) => notices.push(n), formatDistance: String,
            });
            expect(notices).toEqual([]);
            expect(res.applied).toBe(true);
            expect(validateMesh(m, '+1', { expectClosed: true })).toEqual([]);
            const removed = before - computeSignedVolume(m);
            expect(Math.abs(removed - 2 * r * d * t) / removed).toBeLessThan(1e-6);
            expect(facesAndCurved(m).curved).toBe(shape.curved);
            expect(facesAndCurved(m).faces).toBeLessThanOrEqual(shape.faces + 2); // the steps beside the wall
        });
    }
});

/**
 * A slab `s/2` thick, round (radius `s`) but for one square corner: its
 * curved wall runs three quarters of the way round, as DeepCAD
 * 0095-00959441's rounds do.
 */
function threeQuarterRound(s: number): { m: HalfEdgeMesh; wall: Face } {
    const m = new HalfEdgeMesh();
    const P = (x: number, y: number) => new Vector3(x * s, y * s, 0);
    const [a, b, c] = [P(1, 0), P(0, -1), P(1, -1)];
    addCurvedPolygonPrismShell(m, [a, b, c], [
        edgeCurveToJSON(arcFromThreePoints(a, P(-Math.SQRT1_2, Math.SQRT1_2), b)), LINE, LINE,
    ], s / 2);
    if (computeSignedVolume(m) < 0) throw new Error('fixture wound inside out');
    const wall = [...m.faces.values()].find((f) => !flatFaceNormal(m, f))!;
    return { m, wall };
}

describe('an inward push of a wall that runs past a half turn (DeepCAD 0095-00959441)', () => {
    // Swept along one direction the wall faces both ways along it, so near
    // cap, far cap and rim walls cross themselves. Carved with that, the
    // result had a face whose hole wound like its outline and the push was
    // undone as an invalid result.
    it('is not swept as its own surface', () => {
        const { m, wall } = threeQuarterRound(1);
        const corners = m.getFaceVertices(wall).map((v) => v.position);
        const dir = sweepDirection(corners);
        expect(dir.lengthSq()).toBeGreaterThan(0);
        const soup = halfEdgeToMeshGL(m, 1, new Set([wall.id]));
        expect(foldsAlong(soup.vertProperties, soup.triVerts, dir)).toBe(true);
        expect(() => sweptFaceCutter(m, wall, dir, -0.1, 0, new Vector3())).toThrow(/folds over/);
    });

    for (const s of [1, 0.01, 40]) {
        it(`at size ${s}: the push is carved by the wall's offset, not by the outline prism`, () => {
            const { m, wall } = threeQuarterRound(s);
            const d = 0.1 * s;
            expect(planOffset(m, wall, -d).kind).toBe('composer-carve');
            const volume = computeSignedVolume(m);
            const notices: OffsetNotice[] = [];
            const res = applyFaceOffset(m, { faceId: wall.id, distance: -d, shear: new Vector3(), startState: m.toJSON(), operandSign: () => '+1' }, {
                notify: (n) => notices.push(n), formatDistance: String,
            });
            // The swept region folds over itself, so the wall's shift has no
            // cutter (R1); the composer's outline prism is not this face. Its
            // offset is exact: the ring between the circle and the one `d`
            // inside it, 270° round, as tall as the wall (`concentricWallPrism`).
            expect(notices.map((n) => n.code)).toEqual([]);
            expect(res.applied).toBe(true);
            expect(validateMesh(m, '+1', { expectClosed: true })).toEqual([]);
            expect([...m.faces.values()].some((f) => !flatFaceNormal(m, f))).toBe(true);
            const ring = 0.75 * Math.PI * (s * s - (s - d) * (s - d)) * (s / 2);
            expect(Math.abs(computeSignedVolume(m) / (volume - ring) - 1)).toBeLessThan(1e-6);
        });
    }

    it('a wall that faces one way along the push still sweeps as itself', () => {
        const m = lensSlab(1);
        const wall = [...m.faces.values()].find((f) => f.surface.kind !== 'planar'
            && m.getFaceVertices(f).every((v) => v.position.x < -0.9))!;
        const dir = sweepDirection(m.getFaceVertices(wall).map((v) => v.position));
        const soup = halfEdgeToMeshGL(m, 1, new Set([wall.id]));
        expect(foldsAlong(soup.vertProperties, soup.triVerts, dir)).toBe(false);
        expect(sweptFaceCutter(m, wall, dir, -0.25, 0, new Vector3())).not.toBeNull();
    });
});
