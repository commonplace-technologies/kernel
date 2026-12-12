/**
 * The 2D corner fillet kernel: `filletCorner` on a
 * wire L-corner, on a corner of a free face, and its typed refusals.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { addCuboidShell } from './CuboidBuilder';
import { HalfEdgeMesh, type HalfEdge } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { computeFaceSurfaceArea } from './FaceArea';
import { defaultFilletSides, filletCorner, filletCornerGeometry, planFilletCorner } from './FilletCorner';
import { toleranceContext } from '../ToleranceContext';
// (Loads the arrangement: a loop the fillet closes is filled from it, ADR-080 W23.)
import '../arrangement/ArrangementFaceSync';

const near = (mesh: HalfEdgeMesh, p: Vector3) =>
    [...mesh.vertices.values()].find((v) => v.position.distanceTo(p) < 1e-4);

const arcsOf = (mesh: HalfEdgeMesh) =>
    [...mesh.halfEdges.values()].filter((h) => h.curve.type === 'arc' && !(h.twin && h.id > h.twin.id));

/** Two wire edges meeting at the origin, along +x and +y (length 2). */
function wireL(): { mesh: HalfEdgeMesh; a: HalfEdge; b: HalfEdge } {
    const mesh = new HalfEdgeMesh();
    const c = mesh.addVertex(new Vector3(0, 0, 0));
    const a = mesh.makeFaceEdge(c, mesh.addVertex(new Vector3(2, 0, 0)));
    const b = mesh.makeFaceEdge(c, mesh.addVertex(new Vector3(0, 2, 0)));
    return { mesh, a, b };
}

/** A free 2 × 2 square face; returns the two edges at the origin. */
function quad(): { mesh: HalfEdgeMesh; a: HalfEdge; b: HalfEdge } {
    const mesh = new HalfEdgeMesh();
    const p = [[0, 0], [2, 0], [2, 2], [0, 2]].map(([x, y]) => mesh.addVertex(new Vector3(x, y, 0)));
    for (let i = 0; i < 4; i++) mesh.makeFaceEdge(p[i], p[(i + 1) % 4]);
    const a = mesh.findHalfEdge(p[0], p[1])!;
    const b = mesh.findHalfEdge(p[3], p[0])!;
    return { mesh, a, b };
}

describe('filletCorner', () => {
    it('rounds a wire L-corner: tangent arc, wings and the corner trimmed', () => {
        const { mesh, a, b } = wireL();
        const r = filletCorner(mesh, a, b, 0.5);
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(r.madeArcIds.length).toBe(1);
        const arcs = arcsOf(mesh);
        expect(arcs.length).toBe(1);
        const arc = arcs[0].curve;
        if (arc.type !== 'arc') throw new Error('not an arc');
        expect(arc.radius).toBeCloseTo(0.5, 6);
        expect(arc.center.distanceTo(new Vector3(0.5, 0.5, 0))).toBeLessThan(1e-6);
        expect(Math.abs(arc.sweepAngle)).toBeCloseTo(Math.PI / 2, 6);
        expect(near(mesh, new Vector3(0.5, 0, 0))).toBeDefined();
        expect(near(mesh, new Vector3(0, 0.5, 0))).toBeDefined();
        // The corner and both wings are gone: 4 vertices, 3 edges.
        expect(near(mesh, new Vector3(0, 0, 0))).toBeUndefined();
        expect(mesh.vertices.size).toBe(4);
        expect(mesh.halfEdges.size).toBe(6);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('rounds a corner of a free face: one face, the corner triangle dropped', () => {
        const { mesh, a, b } = quad();
        const r = filletCorner(mesh, a, b, 0.5);
        expect(r.ok).toBe(true);
        expect(mesh.faces.size).toBe(1);
        expect(arcsOf(mesh).length).toBe(1);
        expect(near(mesh, new Vector3(0, 0, 0))).toBeUndefined();
        const face = [...mesh.faces.values()][0];
        let n = 0;
        const start = face.outerLoop!;
        let h = start;
        do { n++; h = h.next!; } while (h !== start && n < 16);
        expect(n).toBe(5); // three straight sides, two shortened, and the arc
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('rounds a corner a slit leaves from: the cut-off pieces go, the slit stays a wire', () => {
        // A slit from the corner toward the middle crosses the arc, so the
        // corner the fillet cuts off is two faces, neither holding both
        // wings (fuzz hunt bucket 3a1558905d left both, with a wing gone
        // from each loop).
        const { mesh, a, b } = quad();
        const corner = near(mesh, new Vector3(0, 0, 0))!;
        mesh.makeFaceEdge(corner, mesh.addVertex(new Vector3(1, 1, 0)));
        const r = filletCorner(mesh, a, b, 0.5);
        expect(r.ok).toBe(true);
        expect(validateMesh(mesh)).toEqual([]);
        expect(mesh.faces.size).toBe(1);
        const face = [...mesh.faces.values()][0];
        expect(computeFaceSurfaceArea(mesh, face)).toBeCloseTo(4 - 0.25 * (1 - Math.PI / 4), 6);
        // The corner stays: the slit's piece outside the face still ends there.
        expect(near(mesh, new Vector3(0, 0, 0))).toBeDefined();
    });

    it('rounds an inward corner of a free face: the face grows by the corner sliver', () => {
        // An L: the corner at (1, 1) points into the face, so the arc lies
        // outside it and the face takes the arc in place of the two wings.
        const mesh = new HalfEdgeMesh();
        const p = [[0, 0], [2, 0], [2, 1], [1, 1], [1, 2], [0, 2]].map(([x, y]) => mesh.addVertex(new Vector3(x, y, 0)));
        for (let i = 0; i < 6; i++) mesh.makeFaceEdge(p[i], p[(i + 1) % 6]);
        const face = [...mesh.faces.values()][0];
        const r = filletCorner(mesh, mesh.findHalfEdge(p[2], p[3])!, mesh.findHalfEdge(p[3], p[4])!, 0.3);
        expect(r.ok).toBe(true);
        expect(validateMesh(mesh)).toEqual([]);
        expect([...mesh.faces.values()]).toEqual([face]);
        expect(near(mesh, new Vector3(1, 1, 0))).toBeUndefined();
        expect(arcsOf(mesh).every((h) => h.face === face || h.twin?.face === face)).toBe(true);
        expect(computeFaceSurfaceArea(mesh, face)).toBeCloseTo(3 + 0.09 * (1 - Math.PI / 4), 6);
    });

    it('rounds a corner of a hole: the hole shrinks, nothing fills it', () => {
        const mesh = new HalfEdgeMesh();
        const ring = (pts: number[][]) => {
            const v = pts.map(([x, y]) => mesh.addVertex(new Vector3(x, y, 0)));
            for (let i = 0; i < v.length; i++) mesh.makeFaceEdge(v[i], v[(i + 1) % v.length]);
            return v;
        };
        ring([[0, 0], [4, 0], [4, 4], [0, 4]]);
        const q = ring([[1, 1], [3, 1], [3, 3], [1, 3]]);
        const plate = [...mesh.faces.values()].find((f) => f.innerLoops.length === 1)!;
        mesh.deleteEntities(new Set([...mesh.faces.keys()].filter((id) => id !== plate.id)));
        const edge = (a: number, b: number) => mesh.findHalfEdge(q[a], q[b]) ?? mesh.findHalfEdge(q[b], q[a])!;
        const r = filletCorner(mesh, edge(0, 1), edge(3, 0), 0.3);
        expect(r.ok).toBe(true);
        expect(validateMesh(mesh)).toEqual([]);
        expect([...mesh.faces.values()]).toEqual([plate]);
        expect(computeFaceSurfaceArea(mesh, plate)).toBeCloseTo(12 + 0.09 * (1 - Math.PI / 4), 6);
    });

    it('the default sides are the far ends of each edge', () => {
        const { a, b } = wireL();
        const { firstSide, secondSide } = defaultFilletSides(a, b);
        expect(firstSide.distanceTo(new Vector3(2, 0, 0))).toBeLessThan(1e-9);
        expect(secondSide.distanceTo(new Vector3(0, 2, 0))).toBeLessThan(1e-9);
    });

    it('the cursor sets the radius in the preview geometry', () => {
        const { a, b } = wireL();
        const g = filletCornerGeometry(a, b, new Vector3(1, 0, 0), new Vector3(0, 1, 0), 0, new Vector3(0.3, 0.3, 0));
        // Bisector projection 0.3·√2, times sin 45° = 0.3.
        expect(g?.radius).toBeCloseTo(0.3, 9);
    });

    describe('typed refusals leave the mesh untouched', () => {
        const json = (m: HalfEdgeMesh) => JSON.stringify(m.toJSON());

        it('invalid-geometry: a radius that does not fit on the legs', () => {
            const { mesh, a, b } = wireL();
            const before = json(mesh);
            const r = filletCorner(mesh, a, b, 5);
            expect(r.ok).toBe(false);
            if (!r.ok) expect(r.reason).toBe('invalid-geometry');
            expect(json(mesh)).toBe(before);
        });

        it('invalid-geometry: parallel edges', () => {
            const mesh = new HalfEdgeMesh();
            const a = mesh.makeFaceEdge(mesh.addVertex(new Vector3(0, 0, 0)), mesh.addVertex(new Vector3(2, 0, 0)));
            const b = mesh.makeFaceEdge(mesh.addVertex(new Vector3(0, 1, 0)), mesh.addVertex(new Vector3(2, 1, 0)));
            const r = planFilletCorner(mesh, a, b, 0.2);
            expect(r.ok).toBe(false);
            if (!r.ok) expect(r.reason).toBe('invalid-geometry');
        });

        it('same-edge', () => {
            const { mesh, a } = wireL();
            const r = planFilletCorner(mesh, a, a.twin!, 0.5);
            expect(r.ok).toBe(false);
            if (!r.ok) expect(r.reason).toBe('same-edge');
        });

        it('manifold-edge: a corner of a face of a closed shell (ADR-034 preflight)', () => {
            const mesh = new HalfEdgeMesh();
            addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(2, 2, 2) });
            const face = [...mesh.faces.values()][0];
            const before = json(mesh);
            const r = filletCorner(mesh, face.outerLoop!, face.outerLoop!.next!, 0.3);
            expect(r.ok).toBe(false);
            if (!r.ok) expect(r.reason).toBe('manifold-edge');
            expect(json(mesh)).toBe(before);
        });
    });

    it('refuses a corner of a twisted (not flat) face, the mesh untouched', () => {
        // Fuzz hunt bucket c2e9847aaa: the arc lies in the plane of the
        // two edges, which only touches a twisted quad at the corner; the
        // cut-off part came back `planar` with an outline 0.44 off flat.
        const mesh = new HalfEdgeMesh();
        const p = [[0, 0, 1], [0, 1, 0], [1, 0, 0], [0, 0, 0]].map(([x, y, z]) => mesh.addVertex(new Vector3(x, y, z)));
        for (let i = 0; i < 4; i++) mesh.makeFaceEdge(p[i], p[(i + 1) % 4]);
        expect(mesh.faces.size).toBe(1);
        expect([...mesh.faces.values()][0].surface.kind).not.toBe('planar');
        const a = mesh.findHalfEdge(p[3], p[0]) ?? mesh.findHalfEdge(p[0], p[3])!;
        const b = mesh.findHalfEdge(p[0], p[1]) ?? mesh.findHalfEdge(p[1], p[0])!;
        const before = { v: mesh.vertices.size, h: mesh.halfEdges.size };
        const r = filletCorner(mesh, a, b, 0.1, { firstSide: p[3].position.clone(), secondSide: p[1].position.clone() });
        expect(r.ok).toBe(false);
        if (r.ok) return;
        expect(r.reason).toBe('curved-face');
        expect({ v: mesh.vertices.size, h: mesh.halfEdges.size }).toEqual(before);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('still rounds a corner of a flat face whose surface is ruled', () => {
        const { mesh, a, b } = quad();
        const face = a.face ?? a.twin!.face!;
        face.surface = { kind: 'ruled', railA: face.outerLoop!, railB: face.outerLoop!.next!.next! };
        expect(planFilletCorner(mesh, a, b, 0.5).ok).toBe(true);
    });
});

/**
 * Plan 041 P3 (class 6): the fillet's match, slack and zero bands are
 * relative to the two edges' extent, so the same corner at k× the size
 * gives the same normalized result.
 */
describe('filletCorner at any size', () => {
    /** {@link wireL} scaled by `k`, its corner moved off the origin to (k, k, 0). */
    function wireLAt(k: number): { mesh: HalfEdgeMesh; a: HalfEdge; b: HalfEdge } {
        const mesh = new HalfEdgeMesh();
        const c = mesh.addVertex(new Vector3(k, k, 0));
        const a = mesh.makeFaceEdge(c, mesh.addVertex(new Vector3(3 * k, k, 0)));
        const b = mesh.makeFaceEdge(c, mesh.addVertex(new Vector3(k, 3 * k, 0)));
        return { mesh, a, b };
    }

    it.each([1e-3, 1, 1e3])('a small fillet (radius 1/80 of the leg) rounds the corner at %s× the size', (k) => {
        const { mesh, a, b } = wireLAt(k);
        const r = filletCorner(mesh, a, b, 0.025 * k);
        expect(r.ok).toBe(true);
        const arcs = arcsOf(mesh);
        expect(arcs.length).toBe(1);
        const arc = arcs[0].curve;
        if (arc.type !== 'arc') throw new Error('not an arc');
        expect(arc.radius / k).toBeCloseTo(0.025, 9);
        // Two tangent points and two far ends; the corner and wings trimmed.
        expect(mesh.vertices.size).toBe(4);
        expect(mesh.halfEdges.size).toBe(6);
        expect(validateMesh(mesh)).toEqual([]);
    });

    /**
     * Plan 041 P3 (class 7 D1): the least radius is 1 × the model's weld
     * (`toleranceContext.linear`, set here as the auto-scale would). It was
     * an absolute 1e-6, which at 1e-3× refused a radius of 5e-4 of the size.
     * At 1e3× the relative vertex-match band refuses first either way.
     */
    describe('the least radius follows the weld', () => {
        afterEach(() => { toleranceContext.resetLinear(); });

        it.each([1e-3, 1, 1e3])('the same radius decisions at %s× the size', (k) => {
            toleranceContext.update({ linearTolerance: 1e-6 * k });
            const small = wireLAt(k);
            expect(filletCorner(small.mesh, small.a, small.b, 5e-4 * k).ok).toBe(true);
            const tiny = wireLAt(k);
            expect(filletCorner(tiny.mesh, tiny.a, tiny.b, 0.5e-6 * k).ok).toBe(false);
        });
    });

    it.each([1e-3, 1, 1e3])('the setback may pass the leg by half the slack, not by twice it, at %s× the size', (k) => {
        // A right angle: the setback is the radius; the legs are 2k, the
        // edges' extent 2k, so the slack is 2k · 1e-6.
        const { mesh, a, b } = wireLAt(k);
        const within = planFilletCorner(mesh, a, b, 2 * k * (1 + 0.5e-6));
        expect(within.ok).toBe(true);
        const beyond = planFilletCorner(mesh, a, b, 2 * k * (1 + 2e-6));
        expect(beyond.ok).toBe(false);
        if (!beyond.ok) expect(beyond.reason).toBe('invalid-geometry');
    });

    /**
     * Plan 041 P3 (class 7 D2): the lines-meet band is 1e-3 of the edges'
     * extent. Two skew wires, the second lifted `gap · k` off the first's
     * plane (the edges' extent is 2k).
     */
    function skewAt(k: number, gap: number) {
        const mesh = new HalfEdgeMesh();
        const a = mesh.makeFaceEdge(mesh.addVertex(new Vector3(k, k, 0)), mesh.addVertex(new Vector3(3 * k, k, 0)));
        const b = mesh.makeFaceEdge(mesh.addVertex(new Vector3(k, k, gap * k)), mesh.addVertex(new Vector3(k, 3 * k, gap * k)));
        return filletCornerGeometry(a, b, new Vector3(2 * k, k, 0), new Vector3(k, 2 * k, gap * k), 0.25 * k);
    }

    it.each([1e-3, 1, 1e3])('lines 2e-4 of the size apart meet at %s× the size', (k) => {
        const g = skewAt(k, 2e-4);
        expect(g).not.toBeNull();
        expect(g!.arc.radius / k).toBeCloseTo(0.25, 6);
    });

    it.each([1e-3, 1, 1e3])('lines 0.4 of the size apart do not meet at %s× the size', (k) => {
        expect(skewAt(k, 0.4)).toBeNull();
    });
});

/**
 * A tangent point within the vertex-match band of an edge's end reuses
 * that end (no sliver stub); the arc must then end at the reused vertex,
 * not at its computed tangent point, and stay tangent to both edges.
 */
describe('filletCorner when a tangent point reuses an edge end', () => {
    /** An L of legs `l1 · k` (+x) and `l2 · k` (+y), corner at (k, k, 0). */
    function lAt(k: number, l1: number, l2: number): { mesh: HalfEdgeMesh; a: HalfEdge; b: HalfEdge } {
        const mesh = new HalfEdgeMesh();
        const c = mesh.addVertex(new Vector3(k, k, 0));
        const a = mesh.makeFaceEdge(c, mesh.addVertex(new Vector3(k + l1 * k, k, 0)));
        const b = mesh.makeFaceEdge(c, mesh.addVertex(new Vector3(k, k + l2 * k, 0)));
        return { mesh, a, b };
    }

    /** The one arc, checked to end at its vertices, with its angle off each leg at its ends. */
    function arcEnds(mesh: HalfEdgeMesh) {
        const arcs = arcsOf(mesh);
        expect(arcs.length).toBe(1);
        const h = arcs[0];
        const arc = h.curve;
        if (arc.type !== 'arc') throw new Error('not an arc');
        const ends = [h.twin!.vertex.position, h.vertex.position];
        // Off tangency: the radius at a vertex on the leg along +x is along ±y, and vice versa.
        const offTangent = ends.map((p) => {
            const radial = p.clone().sub(arc.center).normalize();
            const legAlongX = Math.abs(radial.y) > Math.abs(radial.x);
            return legAlongX ? Math.abs(radial.x) : Math.abs(radial.y);
        });
        return { arc, ends, offTangent };
    }

    it.each([1e-3, 1, 1e3])('one end reused: the arc is refit through it, tangent to both legs, at %s× the size', (k) => {
        // Legs 2k and 3k; a right angle, so the setback is the radius. The
        // setback falls 1e-4 · k short of the 2k leg's end, inside the
        // match band (1e-4 of the 3k extent).
        const { mesh, a, b } = lAt(k, 2, 3);
        const r = filletCorner(mesh, a, b, 2 * k * (1 - 0.5e-4));
        expect(r.ok).toBe(true);
        expect(validateMesh(mesh)).toEqual([]);
        const { arc, ends, offTangent } = arcEnds(mesh);
        // The far end of the 2k leg is the tangent point; the other one moved to match.
        expect(ends.some((p) => p.distanceTo(new Vector3(3 * k, k, 0)) === 0)).toBe(true);
        expect(ends.some((p) => p.distanceTo(new Vector3(k, 3 * k, 0)) < 1e-12 * k)).toBe(true);
        expect(arc.radius / k).toBeCloseTo(2, 9);
        for (const e of offTangent) expect(e).toBeLessThan(1e-9);
        // The 2k leg is gone whole; the 3k leg keeps its far piece.
        expect(mesh.vertices.size).toBe(3);
        expect(mesh.halfEdges.size).toBe(4);
    });

    it.each([1e-3, 1, 1e3])('both ends reused at equal setbacks: an exact tangent arc at %s× the size', (k) => {
        const { mesh, a, b } = lAt(k, 2, 2);
        const r = filletCorner(mesh, a, b, 2 * k * (1 - 0.5e-4));
        expect(r.ok).toBe(true);
        expect(validateMesh(mesh)).toEqual([]);
        const { arc, offTangent } = arcEnds(mesh);
        expect(arc.radius / k).toBeCloseTo(2, 9);
        for (const e of offTangent) expect(e).toBeLessThan(1e-9);
        expect(mesh.vertices.size).toBe(2);
    });

    it.each([1e-3, 1, 1e3])('both ends reused at unequal setbacks: the arc ends at both, off tangency by half their difference over the radius, at %s× the size', (k) => {
        // Legs 2k and 2k + 1e-4 · k; the setback 0.5e-4 · k short of the
        // first's end, so 1.5e-4 · k short of the second's: both inside the
        // band (2e-4 · k).
        const { mesh, a, b } = lAt(k, 2, 2 * (1 + 0.5e-4));
        const r = filletCorner(mesh, a, b, 2 * k * (1 - 0.25e-4));
        expect(r.ok).toBe(true);
        expect(validateMesh(mesh)).toEqual([]);
        const { offTangent } = arcEnds(mesh);
        // |s1 − s2| / 2 = 0.5e-4 · k on a radius of ≈ 2k: 2.5e-5 rad at each end.
        for (const e of offTangent) expect(e).toBeLessThan(3e-5);
        for (const e of offTangent) expect(e).toBeGreaterThan(2e-5);
        expect(mesh.vertices.size).toBe(2);
    });
});
