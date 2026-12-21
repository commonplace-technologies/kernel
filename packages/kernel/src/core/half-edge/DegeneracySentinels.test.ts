/**
 * The degeneracy sentinels: each guard that reported
 * success because it declined to run, or returned part of an answer as if
 * it were all of it. Every case here feeds the bad input and asserts that
 * it now fails loudly: a typed error, a validator error, or a refusal.
 *
 * Each finding was fixed here, found already moot, or assessed.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import type { Face, HalfEdge } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import { computeSignedVolume, validateMesh } from './MeshValidator';
import {
    DegenerateArcBasis,
    DegenerateBspPlane,
    DegenerateFaceNormal,
    FaceLoopCorruption,
    SingularRationalEvaluation,
    isDegenerateTriangle2D,
    walkLoopStrict,
} from './DegeneracyErrors';
import { normalizeArcBasis, type ArcCurve, type RationalBezierCubic } from './EdgeCurve';
import { arcTangentAt, tessellateArc, tessellateArcAdaptive } from '../math/ArcMath';
import { pointOnRationalBezier } from '../math/RationalBezierMath';
import { makeQuadRuledSurface } from './FaceSurface';
import { tessellateRuledFace } from './RuledSurface';
import { splitAnnularFaces } from './MeshGLConverter';
import { isSubRegionFace } from './OffsetSurface';
import { groupByPlane } from '../bsp/CoplanarResolve';
import { classifyVertexAgainstPlane } from '../bsp/BspTree';
import type { BspPolygon } from '../bsp/BspTree';
import { analyzeDevelopability } from '../analysis/Developability';
import { computeKAtUV } from '../analysis/RuledSurfaceSampler';

function cuboid(): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(2, 2, 1) });
    return mesh;
}

function topFace(mesh: HalfEdgeMesh): Face {
    const f = [...mesh.faces.values()].find((face) =>
        mesh.getFaceVertices(face).every((v) => v.position.z === 1));
    if (!f) throw new Error('fixture: no top face');
    return f;
}

function sideFace(mesh: HalfEdgeMesh): Face {
    const f = [...mesh.faces.values()].find((face) =>
        mesh.getFaceVertices(face).every((v) => v.position.y === 0));
    if (!f) throw new Error('fixture: no side face');
    return f;
}

/** Cut `face`'s outer loop: its first half-edge loses its successor. */
function breakLoop(face: Face): HalfEdge {
    const h = face.outerLoop!;
    h.next = null;
    return h;
}

describe('a face loop that does not close is reported, and strict walkers refuse it', () => {
    it('validateMesh reports the broken loop and never throws or reports clean', () => {
        const mesh = cuboid();
        breakLoop(topFace(mesh));
        let errors: string[] = [];
        expect(() => { errors = validateMesh(mesh, '+1'); }).not.toThrow();
        expect(errors.length).toBeGreaterThan(0);
    });

    it('walkLoopStrict (mesh-free walkers) throws on the same two shapes', () => {
        const mesh = cuboid();
        const face = topFace(mesh);
        expect(walkLoopStrict(face.outerLoop!, 'test')).toHaveLength(4);
        breakLoop(face);
        expect(() => walkLoopStrict(face.outerLoop!, 'test')).toThrow(FaceLoopCorruption);
    });
});

describe('validateMesh reports what it could not check', () => {
    it('rule 10: a broken loop throws from computeSignedVolume instead of summing part of it', () => {
        const mesh = cuboid();
        expect(computeSignedVolume(mesh)).toBeCloseTo(4, 9);
        breakLoop(topFace(mesh));
        expect(() => computeSignedVolume(mesh)).toThrow(FaceLoopCorruption);
    });

    it('rule 7c: a ruled face whose rail cannot be sampled is an error, not a pass as "general"', () => {
        const mesh = cuboid();
        const face = sideFace(mesh);
        const edges = mesh.getFaceHalfEdges(face);
        expect(edges).toHaveLength(4);
        face.surface = { kind: 'ruled', railA: edges[0], railB: edges[2] };
        expect(validateMesh(mesh)).toEqual([]);
        // A rational rail whose weights all vanish: every interior sample
        // throws (`SingularRationalEvaluation`), so the classifier falls
        // back to 'general'. Rule 7c used to `continue` on 'general'.
        const from = edges[0].twin!.vertex.position;
        const to = edges[0].vertex.position;
        const curve: RationalBezierCubic = {
            type: 'rational-bezier-cubic',
            controls: [from.clone(), from.clone().lerp(to, 1 / 3), from.clone().lerp(to, 2 / 3), to.clone()],
            weights: [0, 0, 0, 0],
        };
        edges[0].curve = curve;
        edges[0].twin!.curve = curve;
        const errors = validateMesh(mesh);
        expect(errors.some((e) => e.includes('rail sampling failed'))).toBe(true);
        // …and the edge's own weights are reported (rule 33).
        expect(errors.some((e) => e.includes('weight 0 is 0'))).toBe(true);
    });
});

describe('BSP degeneracies fail loudly', () => {
    const P = (x: number, y: number) => ({ x, y });

    it('a collapsed triangle is recognized, so the separating-axis overlap answers "no overlap" for it', () => {
        expect(isDegenerateTriangle2D([P(1, 1), P(1, 1), P(1, 1)])).toBe(true);
        expect(isDegenerateTriangle2D([P(0.5, 0.5), P(1, 1), P(1.5, 1.5)])).toBe(true);
        expect(isDegenerateTriangle2D([P(0, 0), P(4, 0), P(0, 4)])).toBe(false);
    });

    it('the coplanar grouping refuses a zero normal instead of grouping it', () => {
        const poly = {
            vertices: [new Vector3(0, 0, 0), new Vector3(1, 0, 0), new Vector3(0, 1, 0)],
            normal: new Vector3(0, 0, 0),
        } as unknown as BspPolygon;
        expect(() => groupByPlane([poly], (p) => p)).toThrow(DegenerateBspPlane);
    });

    it('classifyVertexAgainstPlane refuses a zero normal instead of classifying everything "on"', () => {
        expect(classifyVertexAgainstPlane(new Vector3(0, 0, 5), new Vector3(), new Vector3(0, 0, 1))).toBe('front');
        expect(() => classifyVertexAgainstPlane(new Vector3(0, 0, 5), new Vector3(), new Vector3(0, 0, 0)))
            .toThrow(DegenerateBspPlane);
    });
});

describe('ruled-surface sentinels', () => {
    it('tessellateRuledFace throws on a loop that does not close instead of orienting by part of it', () => {
        const mesh = cuboid();
        const face = sideFace(mesh);
        const edges = mesh.getFaceHalfEdges(face);
        face.surface = { kind: 'ruled', railA: edges[0], railB: edges[2] };
        expect(tessellateRuledFace(face)).not.toBeNull();
        breakLoop(face);
        expect(() => tessellateRuledFace(face)).toThrow(FaceLoopCorruption);
    });

    it('an unmeasurable twist does not win the grain: the default rail pair stands', () => {
        // A twisted quad (corner 2 lifted) whose edge 1 has no twin, so the
        // {1, 3} pair cannot be measured. It used to measure 0 ("flat")
        // and take the grain from the twisted {0, 2} pair.
        const p = [new Vector3(0, 0, 0), new Vector3(1, 0, 0), new Vector3(1, 1, 1), new Vector3(0, 1, 0)];
        const he = (i: number, twin: boolean): HalfEdge => ({
            id: `e${i}`,
            vertex: { position: p[(i + 1) % 4] },
            twin: twin ? { vertex: { position: p[i] } } : null,
            curve: { type: 'line' },
        }) as unknown as HalfEdge;
        const edges = [he(0, true), he(1, false), he(2, true), he(3, true)];
        const s = makeQuadRuledSurface(edges);
        expect(s.kind).toBe('ruled');
        if (s.kind !== 'ruled') return;
        expect([s.railA.id, s.railB.id]).toEqual(['e0', 'e2']);
    });
});

describe('arcs and rational curves', () => {
    const arc = (normal: Vector3, refAxis: Vector3): ArcCurve => ({
        type: 'arc', center: new Vector3(), normal, refAxis, radius: 1, startAngle: 0, sweepAngle: Math.PI / 2,
    });

    it('arcTangentAt answers zero, not a unit vector pointing nowhere, on a collapsed frame', () => {
        const ok = arcTangentAt(arc(new Vector3(0, 0, 1), new Vector3(1, 0, 0)), 0);
        expect(ok.length()).toBeCloseTo(1, 12);
        const broken = arcTangentAt(arc(new Vector3(0, 0, 1), new Vector3(0, 1e-16, 1)), 0.5);
        expect(broken.lengthSq()).toBe(0);
    });

    it('normalizeArcBasis throws instead of returning a broken frame unchanged', () => {
        expect(() => normalizeArcBasis(arc(new Vector3(0, 0, 0), new Vector3(1, 0, 0)))).toThrow(DegenerateArcBasis);
        expect(() => normalizeArcBasis(arc(new Vector3(0, 0, 1), new Vector3(0, 0, 2)))).toThrow(DegenerateArcBasis);
    });

    it('a rational curve with vanishing weights throws instead of answering the origin', () => {
        const c: RationalBezierCubic = {
            type: 'rational-bezier-cubic',
            controls: [new Vector3(5, 5, 5), new Vector3(6, 5, 5), new Vector3(7, 5, 5), new Vector3(8, 5, 5)],
            weights: [0, 0, 0, 0],
        };
        expect(() => pointOnRationalBezier(c, 0.5)).toThrow(SingularRationalEvaluation);
    });

    it('tessellateArc refuses a segment count of 0 or Infinity, and the adaptive form a zero deviation', () => {
        const a = arc(new Vector3(0, 0, 1), new Vector3(1, 0, 0));
        expect(tessellateArc(a, 4)).toHaveLength(5);
        expect(() => tessellateArc(a, 0)).toThrow(/positive integer/);
        expect(() => tessellateArc(a, Infinity)).toThrow(/positive integer/);
        expect(() => tessellateArcAdaptive(a, 0)).toThrow(/maxDeviation/);
    });
});

describe('splitAnnularFaces checks the loop before it deletes anything', () => {
    it('a loop that does not close throws, and no half-edge is deleted', () => {
        const mesh = cuboid();
        breakLoop(topFace(mesh));
        const before = mesh.halfEdges.size;
        expect(() => splitAnnularFaces(mesh)).toThrow(FaceLoopCorruption);
        expect(mesh.halfEdges.size).toBe(before);
    });
});

describe('a face with no plane is refused, never offset by a zero normal', () => {
    /** The cuboid's top face, flattened onto one line (its corners collinear). */
    function collapsedTop(): { mesh: HalfEdgeMesh; face: Face } {
        const mesh = cuboid();
        const face = topFace(mesh);
        for (const v of mesh.getFaceVertices(face)) v.position.y = 0;
        return { mesh, face };
    }

    it('offsetFace (frame inset) returns null with a warning, and leaves the mesh as it was', () => {
        const { mesh, face } = collapsedTop();
        const warnings: string[] = [];
        mesh.onWarning = (m) => warnings.push(m);
        const sizes = [mesh.vertices.size, mesh.halfEdges.size, mesh.faces.size];
        expect(mesh.offsetFace(face, 0.1)).toBeNull();
        expect(warnings.some((w) => w.includes('flat face with area'))).toBe(true);
        expect([mesh.vertices.size, mesh.halfEdges.size, mesh.faces.size]).toEqual(sizes);
    });

    it('extrudeFace throws DegenerateFaceNormal before changing the mesh', () => {
        const { mesh, face } = collapsedTop();
        const sizes = [mesh.vertices.size, mesh.halfEdges.size, mesh.faces.size];
        expect(() => mesh.extrudeFace(face, 1, {})).toThrow(DegenerateFaceNormal);
        expect([mesh.vertices.size, mesh.halfEdges.size, mesh.faces.size]).toEqual(sizes);
    });

    it('isSubRegionFace throws when a neighbor has no plane to vote with', () => {
        const mesh = cuboid();
        const face = topFace(mesh);
        expect(isSubRegionFace(mesh, face)).toBe(false);
        // Collapse a side face onto a line without touching the top face.
        const side = sideFace(mesh);
        for (const v of mesh.getFaceVertices(side)) if (v.position.z === 0) v.position.set(v.position.x, 0, 1);
        expect(() => isSubRegionFace(mesh, face)).toThrow(DegenerateFaceNormal);
    });

    it('isSubRegionFace reads a curved neighbor whose corners lie on one line by its boundary', () => {
        // On z = 0: a half annulus between two half circles about the origin, a `ruled` face whose
        // four corners lie on the diameter (DeepCAD 0080-00807373, where this threw), and a
        // triangle beside it. The annulus is flat and coplanar with the triangle: a sub-region.
        const mesh = new HalfEdgeMesh();
        const at = (x: number, y = 0) => mesh.addVertex(new Vector3(x, y, 0));
        const [p1, p2, p3, p4] = [at(-2), at(-1), at(1), at(2)];
        const half = (r: number): ArcCurve => ({
            type: 'arc', center: new Vector3(), normal: new Vector3(0, 0, 1), radius: r,
            startAngle: 0, sweepAngle: Math.PI, refAxis: new Vector3(1, 0, 0),
        });
        mesh.makeFaceEdge(p2, p3);
        mesh.makeArcEdge(p3, p2, half(1), false, true);
        mesh.makeFaceEdge(p1, p2);
        mesh.makeFaceEdge(p3, p4);
        mesh.makeArcEdge(p4, p1, half(2));
        // A triangle below the diameter, sharing the annulus's straight edge from p1 to p2.
        const below = at(-1.5, -1);
        mesh.makeFaceEdge(p2, below);
        mesh.makeFaceEdge(below, p1);
        const faces = [...mesh.faces.values()];
        const ring = faces.find((f) => mesh.getFaceHalfEdges(f).filter((h) => h.curve.type === 'arc').length === 2)!;
        const around = faces.find((f) => mesh.getFaceVertices(f).length === 3)!;
        expect(ring && around).toBeTruthy();
        const arcs = mesh.getFaceHalfEdges(ring).filter((h) => h.curve.type === 'arc');
        ring.surface = { kind: 'ruled', railA: arcs[0], railB: arcs[1] };
        expect(mesh.computePathNormal(mesh.getFaceVertices(ring)).lengthSq()).toBe(0);
        expect(isSubRegionFace(mesh, around)).toBe(true);
        // Its inner half circle tipped out of the plane, the ruled face is coplanar with nothing:
        // not a sub-region, and no throw.
        const inner = arcs.find((h) => (h.curve as ArcCurve).radius === 1)!;
        const tipped: ArcCurve = { ...(inner.curve as ArcCurve), normal: new Vector3(0, -1, 1).normalize() };
        inner.curve = tipped;
        if (inner.twin) inner.twin.curve = { ...tipped };
        expect(isSubRegionFace(mesh, around)).toBe(false);
    });
});

describe('a developability verdict that was not measured is not "developable"', () => {
    it('a surface kind the analysis does not read is undetermined and not developable', () => {
        const face = { surface: { kind: 'nurbs-surface' } } as unknown as Face;
        const r = analyzeDevelopability(face);
        expect(r.isDevelopable).toBe(false);
        expect(r.undetermined).toBe(true);
    });

    it('a ruled face the sampler declines is undetermined and not developable', () => {
        const mesh = cuboid();
        const face = sideFace(mesh);
        const other = topFace(mesh);
        // Rails that are not this face's (and not a cylinder's or cone's
        // pair, which is developable by construction): the classifier says
        // 'general', and `sampleRuledFace` declines.
        const edges = mesh.getFaceHalfEdges(other);
        face.surface = { kind: 'ruled', railA: edges[0], railB: edges[1] };
        const r = analyzeDevelopability(face);
        expect(r.isDevelopable).toBe(false);
        expect(r.undetermined).toBe(true);
    });

    it('K at a singular point is undefined (null), not 0', () => {
        const zero = new Vector3();
        expect(computeKAtUV({ alphaDot: zero, beta: zero, betaDot: zero } as never, 0.5)).toBeNull();
    });
});

describe('a planar face with no area is not valid', () => {
    it('rule 34 reports a face whose straight outline encloses no area', () => {
        const mesh = cuboid();
        const top = topFace(mesh);
        expect(validateMesh(mesh)).toEqual([]);
        // Fold the top outline onto the line y = 0: its corners stay where
        // they are in x and z, so the loop runs out and back.
        for (const v of mesh.getFaceVertices(top)) v.position.y = 0;
        const errors = validateMesh(mesh, '+1', { checkZeroArea: true });
        expect(errors).toContain(`Face ${top.id}: zero-area face (its straight outer loop encloses no area)`);
    });

    it('a top whose outline crosses itself into two equal halves is a crossing, not a face with no area', () => {
        // A sweep round a U-turn narrower than its profile leaves faces like
        // this (ADR-108 Layer 4 keeps the sweep and reports the crossing):
        // its Newell area cancels, yet it covers two triangles.
        const mesh = cuboid();
        const top = topFace(mesh);
        const [a, b] = mesh.getFaceVertices(top).map((v) => v.position);
        const ax = a.x, ay = a.y;
        a.set(b.x, b.y, a.z);
        b.set(ax, ay, b.z);
        const corners = mesh.getFaceVertices(top).map((v) => v.position);
        const n = new Vector3();
        for (let i = 0; i < corners.length; i++) {
            const p = corners[i], q = corners[(i + 1) % corners.length];
            n.x += (p.y - q.y) * (p.z + q.z); n.y += (p.z - q.z) * (p.x + q.x); n.z += (p.x - q.x) * (p.y + q.y);
        }
        expect(n.length()).toBe(0); // the fixture: two equal halves, wound opposite ways
        const errors = validateMesh(mesh, undefined, { checkZeroArea: true });
        expect(errors.filter((e) => e.includes('zero-area'))).toEqual([]);
    });

    it('a loop that runs out and back over a bent path is reported: it crosses nothing', () => {
        const mesh = cuboid();
        const top = topFace(mesh);
        // Corners 0, 1, 2, 3 → 0, 1, 2, 1: the loop retraces its second side.
        const vs = mesh.getFaceVertices(top);
        vs[3].position.copy(vs[1].position);
        const errors = validateMesh(mesh, undefined, { checkZeroArea: true });
        expect(errors).toContain(`Face ${top.id}: zero-area face (its straight outer loop encloses no area)`);
    });
});
