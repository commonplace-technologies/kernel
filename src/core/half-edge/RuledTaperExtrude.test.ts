/**
 * ADR-002 Level 2 — Tapered extrusion (converging rulings).
 *
 * Covers the scale parameter of `extrudeFace`:
 * - scale === 1 reproduces Level 1 parallel behavior exactly.
 * - scale !== 1 produces a frustum whose top cross-section is a
 *   uniform scale of the base around the base vertex centroid.
 * - Arc base edges propagate to top arcs whose center and radius are
 *   both scaled; the arc's plane normal is preserved because the
 *   scale pivot lies in the arc's plane.
 * - Side faces with arc base edges are tagged as ruled surfaces.
 *   Straight-edge side faces stay planar.
 * - The ruled tessellator produces a valid strip for a converging
 *   half-cone-frustum whose corner positions match the expected
 *   scaled top vertices.
 * - Negative / zero scale is rejected.
 * - Uniform scale of a plain unit quad produces a rectangular frustum
 *   with no ruled faces (the sides are planar trapezoids).
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import type { ArcCurve } from './EdgeCurve';
import { isRuledSurface } from './FaceSurface';
import { tessellateRuledFace } from './RuledSurface';
import { validateMesh } from './MeshValidator';
import { hasRails } from './FaceSurface';
import { developSurfaceTrimHost } from './DevelopedArcTrim';
import { loopAreaCentroid, sharedArcCenter } from './TaperPivot';
import { perpendicular } from './DevelopedArcTrim.testutil';
import type { BezierCurve } from './EdgeCurve';

/**
 * Half-disk digon in the XY plane: chord (-1,0,0)→(1,0,0) + upper
 * semicircular arc of radius 1 centered at origin.
 */
function makeHalfDiskDigon() {
    const mesh = new HalfEdgeMesh();
    const v1 = mesh.addVertex(new Vector3(-1, 0, 0));
    const v2 = mesh.addVertex(new Vector3(1, 0, 0));
    mesh.makeFaceEdge(v1, v2);
    const arc: ArcCurve = {
        type: 'arc',
        center: new Vector3(0, 0, 0),
        normal: new Vector3(0, 0, 1),
        radius: 1,
        startAngle: Math.PI,
        sweepAngle: -Math.PI,
        refAxis: new Vector3(1, 0, 0),
    };
    mesh.makeArcEdge(v1, v2, arc, false, true);
    let digonFace: Face | null = null;
    for (const f of mesh.faces.values()) {
        if (mesh.getFaceHalfEdges(f).length === 2) {
            digonFace = f;
            break;
        }
    }
    if (!digonFace) throw new Error('test setup: digon face not formed');
    return { mesh, face: digonFace };
}

/** Axis-aligned unit quad in XY — regression oracle for the planar path. */
function makeUnitQuad() {
    const mesh = new HalfEdgeMesh();
    const v1 = mesh.addVertex(new Vector3(0, 0, 0));
    const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(1, 0, 0));
    const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(1, 1, 0));
    const { vertex: v4 } = mesh.makeEdgeVertex(v3, new Vector3(0, 1, 0));
    mesh.makeFaceEdge(v4, v1);
    const face = [...mesh.faces.values()][0];
    return { mesh, face };
}

describe('extrudeFace — Level 2 tapered extrusion (ADR-002)', () => {
    it('scale === 1 produces exactly Level 1 parallel behavior', () => {
        const { mesh: m1, face: f1 } = makeHalfDiskDigon();
        const out1: { topFace?: Face; topArcCurves?: ArcCurve[] } = {};
        m1.extrudeFace(f1, 2.0, out1, 1);

        // Parallel: top arc radius unchanged, center translated +Z by 2.
        expect(out1.topArcCurves?.length).toBe(1);
        const topArc1 = out1.topArcCurves![0];
        expect(topArc1.radius).toBeCloseTo(1, 10);
        expect(topArc1.center.z).toBeCloseTo(2, 10);
        expect(topArc1.center.x).toBeCloseTo(0, 10);
        expect(topArc1.center.y).toBeCloseTo(0, 10);

        // Side face must still be ruled.
        const ruled1 = [...m1.faces.values()].find(f => isRuledSurface(f.surface));
        expect(ruled1).toBeTruthy();
    });

    it('scale < 1 tapers a half-disk to a smaller top half-disk at full distance', () => {
        const { mesh, face } = makeHalfDiskDigon();
        const out: { topFace?: Face; topArcCurves?: ArcCurve[] } = {};
        mesh.extrudeFace(face, 2.0, out, 0.5);

        expect(validateMesh(mesh)).toEqual([]);

        // Base centroid is (0,0,0). Scaled top vertices from (-1,0,0)
        // and (1,0,0) around (0,0,0) by 0.5 are (-0.5,0,0)+offset and
        // (0.5,0,0)+offset. Offset is normal*distance = (0,0,1)*2 = (0,0,2).
        const topFace = out.topFace!;
        const topVerts = mesh.getFaceVertices(topFace);
        expect(topVerts).toHaveLength(2);
        // Order-independent check of the two expected positions.
        const expected = [new Vector3(-0.5, 0, 2), new Vector3(0.5, 0, 2)];
        for (const exp of expected) {
            const found = topVerts.some(v => v.position.distanceTo(exp) < 1e-9);
            expect(found).toBe(true);
        }

        // Top arc is a scaled-and-translated copy of the base arc.
        expect(out.topArcCurves?.length).toBe(1);
        const topArc = out.topArcCurves![0];
        expect(topArc.radius).toBeCloseTo(0.5, 10);
        expect(topArc.center.x).toBeCloseTo(0, 10);
        expect(topArc.center.y).toBeCloseTo(0, 10);
        expect(topArc.center.z).toBeCloseTo(2, 10);
        // Normal and refAxis should be unchanged — scale pivot lies in
        // the arc's plane so the plane orientation is preserved.
        expect(topArc.normal.z).toBeCloseTo(1, 10);
        expect(topArc.refAxis.x).toBeCloseTo(1, 10);
    });

    it('tapered half-disk side faces are tagged as ruled surfaces', () => {
        const { mesh, face } = makeHalfDiskDigon();
        mesh.extrudeFace(face, 2.0, undefined, 0.25);

        let ruledCount = 0;
        for (const f of mesh.faces.values()) {
            if (!isRuledSurface(f.surface)) continue;
            ruledCount++;
        }
        expect(ruledCount).toBe(2);
    });

    it('scale > 1 produces an outward-flaring frustum with larger top arc', () => {
        const { mesh, face } = makeHalfDiskDigon();
        const out: { topFace?: Face; topArcCurves?: ArcCurve[] } = {};
        mesh.extrudeFace(face, 1.0, out, 2.0);

        expect(validateMesh(mesh)).toEqual([]);
        const topArc = out.topArcCurves![0];
        expect(topArc.radius).toBeCloseTo(2, 10);
        expect(topArc.center.z).toBeCloseTo(1, 10);

        // Side face should still be ruled.
        const ruled = [...mesh.faces.values()].find(f => isRuledSurface(f.surface))!;
        expect(ruled).toBeTruthy();
        expect(isRuledSurface(ruled.surface)).toBe(true);
    });

    it('tessellateRuledFace produces a valid strip for a converging frustum', () => {
        const { mesh, face } = makeHalfDiskDigon();
        mesh.extrudeFace(face, 2.0, undefined, 0.5);

        const ruledFace = [...mesh.faces.values()].find(f => isRuledSurface(f.surface))!;
        const strip = tessellateRuledFace(ruledFace, 0.01);
        expect(strip).not.toBeNull();
        if (!strip) return;

        expect(strip.positions.length % 18).toBe(0);
        expect(strip.normals.length).toBe(strip.positions.length);
        const quadCount = strip.positions.length / 18;
        expect(quadCount).toBeGreaterThan(4);

        // Corner sanity: the strip should touch the four corner
        // positions of the frustum (base arc endpoints + scaled top
        // arc endpoints).
        const corners = [
            new Vector3(-1, 0, 0),    // base rail endpoint 1
            new Vector3(1, 0, 0),     // base rail endpoint 2
            new Vector3(-0.5, 0, 2),  // scaled top endpoint 1
            new Vector3(0.5, 0, 2),   // scaled top endpoint 2
        ];
        for (const corner of corners) {
            let found = false;
            for (let k = 0; k < strip.positions.length; k += 3) {
                const p = new Vector3(
                    strip.positions[k],
                    strip.positions[k + 1],
                    strip.positions[k + 2],
                );
                if (p.distanceTo(corner) < 1e-6) {
                    found = true;
                    break;
                }
            }
            expect(found).toBe(true);
        }

        // Lockstep sampling invariant: at any u, rail A and rail B
        // produce a paired quad. For a half-disk extruded with scale
        // 0.5, adaptive tessellation of rail A at 0.01 deviation gives
        // samples at uniform t values — including t=0.5. That sample
        // on rail A is (0, 1, 0) (the arc midpoint), and the matching
        // sample on rail B is (0, 0.5, 2) (the scaled top arc midpoint).
        // Both must appear in the strip positions verbatim.
        const railMidpoints = [
            new Vector3(0, 1, 0),   // base arc midpoint
            new Vector3(0, 0.5, 2), // top arc midpoint (scaled)
        ];
        for (const pt of railMidpoints) {
            let found = false;
            for (let k = 0; k < strip.positions.length; k += 3) {
                const p = new Vector3(
                    strip.positions[k],
                    strip.positions[k + 1],
                    strip.positions[k + 2],
                );
                if (p.distanceTo(pt) < 1e-6) {
                    found = true;
                    break;
                }
            }
            expect(found).toBe(true);
        }
    });

    it('tapered unit quad side + top faces are ruled (ADR-003)', () => {
        const { mesh, face } = makeUnitQuad();
        mesh.extrudeFace(face, 1.0, undefined, 0.5);

        expect(validateMesh(mesh)).toEqual([]);

        // ADR-003 — every quad face is ruled. Tapered extrude of a
        // unit quad yields 4 side quads + 1 top-cap quad = 5.
        let ruledCount = 0;
        for (const f of mesh.faces.values()) {
            if (isRuledSurface(f.surface)) ruledCount++;
        }
        expect(ruledCount).toBe(5);
    });

    it('tapered unit quad top face is a scaled square around the base centroid', () => {
        const { mesh, face } = makeUnitQuad();
        const out: { topFace?: Face } = {};
        mesh.extrudeFace(face, 1.0, out, 0.5);

        const topFace = out.topFace!;
        const verts = mesh.getFaceVertices(topFace);
        expect(verts).toHaveLength(4);

        // Base centroid of unit quad is (0.5, 0.5, 0). Scale 0.5 puts
        // top corners at (0.25, 0.25, 1), (0.75, 0.25, 1),
        // (0.75, 0.75, 1), (0.25, 0.75, 1).
        const expected = [
            new Vector3(0.25, 0.25, 1),
            new Vector3(0.75, 0.25, 1),
            new Vector3(0.75, 0.75, 1),
            new Vector3(0.25, 0.75, 1),
        ];
        for (const exp of expected) {
            const found = verts.some(v => v.position.distanceTo(exp) < 1e-9);
            expect(found).toBe(true);
        }
    });

    it('tapered extrude JSON round-trip preserves ruled surface descriptors', () => {
        const { mesh, face } = makeHalfDiskDigon();
        mesh.extrudeFace(face, 2.0, undefined, 0.5);

        const snapshot = mesh.toJSON();
        const restored = new HalfEdgeMesh();
        restored.fromJSON(snapshot);
        expect(validateMesh(restored)).toEqual([]);

        let ruledCount = 0;
        for (const f of restored.faces.values()) {
            if (!isRuledSurface(f.surface)) continue;
            ruledCount++;
        }
        expect(ruledCount).toBe(2);
    });

    it('scale === 0 produces a pyramid / apex-collapse (ADR-002 Level 2b)', () => {
        // Digon apex collapse is an edge case of its own — the base only
        // has 2 vertices so "side faces" would be digons. We exercise the
        // n>=3 path in the new dedicated suite below; here we just
        // confirm the scale=0 check no longer throws on the non-digon path.
        const { mesh, face } = makeUnitQuad();
        expect(() => mesh.extrudeFace(face, 2.0, undefined, 0)).not.toThrow();
    });

    it('scale < 0 is still rejected (only scale === 0 is newly allowed)', () => {
        const { mesh, face } = makeHalfDiskDigon();
        expect(() => mesh.extrudeFace(face, 2.0, undefined, -1)).toThrow();
        // The previous "scale must be > 0" wording misled
        // readers about scale=0 (which IS supported via apex
        // collapse). The new wording reads "scale must be >= 0".
        expect(() => mesh.extrudeFace(face, 2.0, undefined, -0.5)).toThrow(/scale must be >= 0/);
    });
});

// =====================================================================
// The taper pivot (ADR-026 Phase 4c errata).
//
// A taper places every top point at `pivot + offset + s·(p − pivot)`, so
// every ruling runs through one apex on the line through the pivot along
// the extrude normal. A circular wall is a RIGHT cone only when that line
// is the circle's axis. The pivot used to be the vertex average, which is
// the rim point for a monogon disc (an oblique cone, classified torsal)
// and off-center for a circle split into unequal arcs. It is now
// `taperPivot`: the arcs' shared center, else the loop's area centroid.
//
// Every fixture below is built in a TILTED, OFF-ORIGIN frame as well as
// Z-up at the origin: an axis-aligned frame hides sign and projection
// slips (the axis-aligned fixture blind spot).
// =====================================================================

interface Frame { C: Vector3; n: Vector3; e1: Vector3; e2: Vector3 }

const FRAMES: { name: string; frame: Frame }[] = [
    { name: 'Z-up at the origin', frame: makeFrame(new Vector3(), new Vector3(0, 0, 1)) },
    { name: 'tilted axis (1, 2, 3), off-origin', frame: makeFrame(new Vector3(3, -2, 7), new Vector3(1, 2, 3)) },
    { name: 'near-horizontal axis, far off-origin', frame: makeFrame(new Vector3(-40, 25, 12), new Vector3(-0.9, 0.05, 0.2)) },
];

function makeFrame(C: Vector3, axis: Vector3): Frame {
    const n = axis.clone().normalize();
    const e1 = perpendicular(n);
    const e2 = new Vector3().crossVectors(n, e1).normalize();
    return { C, n, e1, e2 };
}

function at(fr: Frame, x: number, y: number): Vector3 {
    return fr.C.clone().addScaledVector(fr.e1, x).addScaledVector(fr.e2, y);
}

function arcIn(fr: Frame, center: Vector3, r: number, from: number, sweep: number): ArcCurve {
    return { type: 'arc', center: center.clone(), normal: fr.n.clone(), radius: r, startAngle: from, sweepAngle: sweep, refAxis: fr.e1.clone() };
}

/** A full circle of radius `r` about `fr.C`, split into arcs at `angles` (radians, increasing). */
function makeArcCircle(fr: Frame, r: number, angles: number[]): { mesh: HalfEdgeMesh; face: Face } {
    const mesh = new HalfEdgeMesh();
    const verts = angles.map((a) => mesh.addVertex(at(fr, r * Math.cos(a), r * Math.sin(a))));
    for (let i = 0; i < angles.length; i++) {
        const j = (i + 1) % angles.length;
        const sweep = (j === 0 ? angles[0] + 2 * Math.PI : angles[j]) - angles[i];
        mesh.makeArcEdge(verts[i], verts[j], arcIn(fr, fr.C, r, angles[i], sweep), false, angles.length === 2);
    }
    const face = [...mesh.faces.values()].find((f) => mesh.getFaceHalfEdges(f).length === angles.length);
    if (!face) throw new Error('test setup: arc circle face not formed');
    return { mesh, face };
}

/** The in-plane pivot a taper used, read back from one base/top vertex pair. */
function inferredPivot(fr: Frame, base: Vector3, top: Vector3, scale: number): Vector3 {
    const topInPlane = top.clone().sub(fr.n.clone().multiplyScalar(top.clone().sub(base).dot(fr.n)));
    return topInPlane.addScaledVector(base, -scale).divideScalar(1 - scale);
}

/** Distance from `p` to the line through `fr.C` along `fr.n`. */
function offAxis(fr: Frame, p: Vector3): number {
    const d = p.clone().sub(fr.C);
    return d.sub(fr.n.clone().multiplyScalar(d.dot(fr.n))).length();
}

/** Independent reference: shoelace over a dense in-plane polyline. */
function shoelaceCentroid(fr: Frame, pts: Vector3[]): Vector3 {
    let A = 0; let cx = 0; let cy = 0;
    const xy = pts.map((p) => { const d = p.clone().sub(fr.C); return [d.dot(fr.e1), d.dot(fr.e2)]; });
    for (let i = 0; i < xy.length; i++) {
        const [x0, y0] = xy[i];
        const [x1, y1] = xy[(i + 1) % xy.length];
        const c = x0 * y1 - x1 * y0;
        A += c; cx += (x0 + x1) * c; cy += (y0 + y1) * c;
    }
    return at(fr, cx / (3 * A), cy / (3 * A));
}

describe.each(FRAMES)('taper pivot — $name', ({ frame: fr }) => {
    it('a tapered MONOGON disc is a right frustum: top circle on the axis, wall classifies conical', () => {
        const mesh = new HalfEdgeMesh();
        const { face: disk } = mesh.makeCircleEdge(fr.C, 5, fr.n);
        const out: { topArcCurves?: ArcCurve[] } = {};
        const [topV] = mesh.extrudeFace(disk, 8, out, 0.6);
        expect(validateMesh(mesh)).toEqual([]);

        const top = out.topArcCurves![0];
        expect(offAxis(fr, top.center)).toBeLessThan(1e-9);
        expect(top.center.distanceTo(fr.C)).toBeCloseTo(8, 9);
        expect(top.radius).toBeCloseTo(3, 12);
        // The top vertex sits on the top circle (it used to be the pivot's
        // image — the rim point pinned in place).
        expect(topV.position.distanceTo(top.center)).toBeCloseTo(3, 9);

        const wall = [...mesh.faces.values()].find((f) => hasRails(f.surface))!;
        const dev = developSurfaceTrimHost(wall);
        expect(dev.ok).toBe(true);
        if (!dev.ok) return;
        expect(dev.development.class).toBe('conical');
    });

    it('a tapered circle DIGON: both half-band walls are right-cone halves (conical)', () => {
        const { mesh, face } = makeArcCircle(fr, 4, [0.3, 0.3 + Math.PI]);
        const out: { topArcCurves?: ArcCurve[] } = {};
        mesh.extrudeFace(face, 6, out, 0.5);
        expect(validateMesh(mesh)).toEqual([]);
        expect(out.topArcCurves).toHaveLength(2);
        for (const a of out.topArcCurves!) {
            expect(offAxis(fr, a.center)).toBeLessThan(1e-9);
            expect(a.radius).toBeCloseTo(2, 12);
        }
        const walls = [...mesh.faces.values()].filter((f) => hasRails(f.surface) && f.surface.railA.curve.type === 'arc');
        expect(walls).toHaveLength(2);
        for (const w of walls) {
            const dev = developSurfaceTrimHost(w);
            expect(dev.ok && dev.development.class).toBe('conical');
        }
    });

    it('a circle of UNEQUAL arcs tapers about the center, not the corner average', () => {
        // Corners at 0°, 40°, 150°: their average sits 1.9 off-center.
        const angles = [0, 40, 150].map((d) => (d * Math.PI) / 180);
        const { mesh, face } = makeArcCircle(fr, 5, angles);
        const corners = mesh.getFaceVertices(face, 'outer').map((v) => v.position.clone());
        const avg = corners.reduce((acc, p) => acc.add(p), new Vector3()).divideScalar(corners.length);
        expect(offAxis(fr, avg)).toBeGreaterThan(1);

        const out: { topArcCurves?: ArcCurve[] } = {};
        mesh.extrudeFace(face, 7, out, 0.4);
        expect(validateMesh(mesh)).toEqual([]);
        for (const a of out.topArcCurves!) {
            expect(offAxis(fr, a.center)).toBeLessThan(1e-9);
            expect(a.radius).toBeCloseTo(2, 12);
        }
        const walls = [...mesh.faces.values()].filter((f) => hasRails(f.surface) && f.surface.railA.curve.type === 'arc');
        expect(walls).toHaveLength(3);
        for (const w of walls) {
            const dev = developSurfaceTrimHost(w);
            expect(dev.ok && dev.development.class).toBe('conical');
        }
    });

    it('APEX collapse (scale 0) of an unequal-arc circle puts the apex on the axis', () => {
        const angles = [0, 40, 150].map((d) => (d * Math.PI) / 180);
        const { mesh, face } = makeArcCircle(fr, 5, angles);
        const [apex] = mesh.extrudeFace(face, 9, undefined, 0);
        expect(offAxis(fr, apex.position)).toBeLessThan(1e-9);
        expect(apex.position.distanceTo(fr.C)).toBeCloseTo(9, 9);
    });

    it('apex collapse of a monogon / digon is a right cone, its apex on the axis (ApexCollapseCircle.test.ts)', () => {
        const mesh = new HalfEdgeMesh();
        const { face: disk } = mesh.makeCircleEdge(fr.C, 5, fr.n);
        const [apex] = mesh.extrudeFace(disk, 8, undefined, 0);
        expect(validateMesh(mesh)).toEqual([]);
        expect(offAxis(fr, apex.position)).toBeLessThan(1e-9);
        const d = makeArcCircle(fr, 4, [0.3, 0.3 + Math.PI]);
        const [apex2] = d.mesh.extrudeFace(d.face, 8, undefined, 0);
        expect(validateMesh(d.mesh)).toEqual([]);
        expect(offAxis(fr, apex2.position)).toBeLessThan(1e-9);
    });

    it('a HALF-DISK keeps its arc center (a right half-cone), not its area centroid', () => {
        // Chord (−2, 0)→(2, 0) plus the upper semicircle about the origin.
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(at(fr, -2, 0));
        const v2 = mesh.addVertex(at(fr, 2, 0));
        mesh.makeFaceEdge(v1, v2);
        mesh.makeArcEdge(v1, v2, arcIn(fr, fr.C, 2, Math.PI, -Math.PI), false, true);
        const face = [...mesh.faces.values()].find((f) => mesh.getFaceHalfEdges(f).length === 2)!;
        const edges = mesh.getFaceEdges(face, 'outer');
        // The area centroid is 4r/3π off the chord; the pivot is the center.
        expect(loopAreaCentroid(edges, fr.n)!.distanceTo(at(fr, 0, 8 / (3 * Math.PI)))).toBeLessThan(1e-12);
        expect(sharedArcCenter(edges, fr.n)!.distanceTo(fr.C)).toBeLessThan(1e-12);

        const out: { topArcCurves?: ArcCurve[] } = {};
        mesh.extrudeFace(face, 3, out, 0.5);
        expect(validateMesh(mesh)).toEqual([]);
        expect(offAxis(fr, out.topArcCurves![0].center)).toBeLessThan(1e-9);
    });

    it('arcs with DIFFERENT centers (a stadium) fall back to the area centroid', () => {
        // A "key": a radius-1 semicircular cap about x = 0 and a radius-2
        // cap about x = 3, joined by two lines. No single pivot makes
        // both caps right cones, so the region's own center is used.
        const mesh = new HalfEdgeMesh();
        const a = mesh.addVertex(at(fr, 0, -1));
        const b = mesh.addVertex(at(fr, 3, -2));
        const c = mesh.addVertex(at(fr, 3, 2));
        const d = mesh.addVertex(at(fr, 0, 1));
        mesh.makeFaceEdge(a, b);
        mesh.makeArcEdge(b, c, arcIn(fr, at(fr, 3, 0), 2, -Math.PI / 2, Math.PI), false);
        mesh.makeFaceEdge(c, d);
        mesh.makeArcEdge(d, a, arcIn(fr, fr.C, 1, Math.PI / 2, Math.PI), false);
        const face = [...mesh.faces.values()].find((f) => mesh.getFaceHalfEdges(f).length === 4)!;
        expect(face).toBeTruthy();
        const edges = mesh.getFaceEdges(face, 'outer');
        expect(sharedArcCenter(edges, fr.n)).toBeNull();

        // Independent reference: a dense polyline of the same boundary.
        const dense: Vector3[] = [];
        const N = 4000;
        for (let i = 0; i < N; i++) dense.push(at(fr, 3 * i / N, -1 - i / N));
        for (let i = 0; i < N; i++) { const t = -Math.PI / 2 + Math.PI * i / N; dense.push(at(fr, 3 + 2 * Math.cos(t), 2 * Math.sin(t))); }
        for (let i = 0; i < N; i++) dense.push(at(fr, 3 - 3 * i / N, 2 - i / N));
        for (let i = 0; i < N; i++) { const t = Math.PI / 2 + Math.PI * i / N; dense.push(at(fr, Math.cos(t), Math.sin(t))); }
        const ref = shoelaceCentroid(fr, dense);
        const exact = loopAreaCentroid(edges, fr.n)!;
        expect(exact.distanceTo(ref)).toBeLessThan(1e-5);

        const verts = mesh.getFaceVertices(face, 'outer').map((v) => v.position.clone());
        const tops = mesh.extrudeFace(face, 2, undefined, 0.5);
        expect(validateMesh(mesh)).toEqual([]);
        expect(tops).toHaveLength(4);
        // Every base/top pair reads back the same pivot: the area centroid.
        for (let i = 0; i < 4; i++) {
            expect(inferredPivot(fr, verts[i], tops[i].position, 0.5).distanceTo(exact)).toBeLessThan(1e-9);
        }
    });

    it('a straight irregular polygon tapers about its AREA centroid', () => {
        // Trapezoid (0,0) (6,0) (1,3) (0,3): vertex average (1.75, 1.5),
        // area centroid ≈ (1.98, 1.19).
        const pts = [at(fr, 0, 0), at(fr, 6, 0), at(fr, 1, 3), at(fr, 0, 3)];
        const mesh = new HalfEdgeMesh();
        const v0 = mesh.addVertex(pts[0]);
        let prev = v0;
        const verts = [v0];
        for (let i = 1; i < 4; i++) { prev = mesh.makeEdgeVertex(prev, pts[i]).vertex; verts.push(prev); }
        mesh.makeFaceEdge(prev, v0);
        const face = [...mesh.faces.values()][0];
        const ref = shoelaceCentroid(fr, pts);
        const avg = pts.reduce((acc, p) => acc.clone().add(p), new Vector3()).divideScalar(4);
        expect(ref.distanceTo(avg)).toBeGreaterThan(0.3);

        const tops = mesh.extrudeFace(face, 4, undefined, 0.5);
        expect(validateMesh(mesh)).toEqual([]);
        for (let i = 0; i < 4; i++) {
            expect(inferredPivot(fr, pts[i], tops[i].position, 0.5).distanceTo(ref)).toBeLessThan(1e-9);
        }
    });

    it('a BÉZIER-bounded planar face tapers about its exact area centroid', () => {
        // A triangle whose base is re-curved into a planar cubic Bézier
        // bulging away from the apex.
        const p0 = at(fr, -3, 0); const p1 = at(fr, 3, 0); const apexPt = at(fr, 0.5, 4);
        const mesh = new HalfEdgeMesh();
        const a = mesh.addVertex(p0);
        const b = mesh.makeEdgeVertex(a, p1).vertex;
        const c = mesh.makeEdgeVertex(b, apexPt).vertex;
        mesh.makeFaceEdge(c, a);
        const face = [...mesh.faces.values()][0];
        const baseEdge = mesh.findHalfEdge(a, b)!;
        const bez: BezierCurve = { type: 'bezier-cubic', controls: [p0.clone(), at(fr, -2, -3), at(fr, 1, -1.5), p1.clone()] };
        baseEdge.curve = bez;
        baseEdge.twin!.curve = bez;
        face.surface = { kind: 'planar' };
        const edges = mesh.getFaceEdges(face, 'outer');

        const dense: Vector3[] = [];
        const N = 20000;
        const B = (t: number) => {
            const s = 1 - t; const q = bez.controls;
            return new Vector3().addScaledVector(q[0], s * s * s).addScaledVector(q[1], 3 * s * s * t)
                .addScaledVector(q[2], 3 * s * t * t).addScaledVector(q[3], t * t * t);
        };
        for (let i = 0; i < N; i++) dense.push(B(i / N));
        dense.push(p1.clone(), apexPt.clone());
        const ref = shoelaceCentroid(fr, dense);
        const exact = loopAreaCentroid(edges, fr.n)!;
        expect(exact.distanceTo(ref)).toBeLessThan(1e-6);

        const out: { topBezierCurves?: BezierCurve[] } = {};
        mesh.extrudeFace(face, 5, out, 0.5);
        expect(out.topBezierCurves).toHaveLength(1);
        const topBez = out.topBezierCurves![0];
        for (let k = 0; k < 4; k++) {
            expect(inferredPivot(fr, bez.controls[k], topBez.controls[k], 0.5).distanceTo(exact)).toBeLessThan(1e-9);
        }
    });
});
