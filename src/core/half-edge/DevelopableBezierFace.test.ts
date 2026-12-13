/**
 * ADR-009 Phase F.2 — tests for the `DevelopableBezierSurface`
 * variant, the Lang–Röschel ladder validator, and the
 * `makeDevelopableBezierFace` kernel op.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { isDevelopableBezier } from './FaceSurface';
import type { BezierCurve } from './EdgeCurve';
import { isLangRoschelDevelopable, type RulingFamily } from '../math/BezierMath';
import { validateMesh } from './MeshValidator';
import { setEdgeCurve } from './RadialRingCore';

/**
 * Build a cubic Bezier on rail A — a hump in +Y, P0 at (0,0,0),
 * P3 at (3,0,0). Used as the "α" rail for both cylindrical and
 * conic test patches.
 */
function makeRailACurve(): BezierCurve {
    return {
        type: 'bezier-cubic',
        controls: [
            new Vector3(0, 0, 0),
            new Vector3(1, 2, 0),
            new Vector3(2, 2, 0),
            new Vector3(3, 0, 0),
        ],
    };
}

/**
 * Cylindrical partner: railB = railA + d, with d a constant offset.
 * Each rung j has `d_j ≡ d`, so `(d_j × d_{j+1}) = 0` and the
 * triple product vanishes identically. Exact developable per
 * ADR-009 §5.
 */
function makeCylindricalPartner(railA: BezierCurve, offset: Vector3): BezierCurve {
    return {
        type: 'bezier-cubic',
        controls: [
            railA.controls[0].clone().add(offset),
            railA.controls[1].clone().add(offset),
            railA.controls[2].clone().add(offset),
            railA.controls[3].clone().add(offset),
        ],
    };
}

/**
 * Conic partner: railB = c + s·(railA - c) for fixed apex c and
 * uniform scale s. Each rung is a ray from c, so all rungs share
 * the apex — coplanar by construction at every j. Exact developable
 * per ADR-009 §5.
 */
function makeConicPartner(railA: BezierCurve, apex: Vector3, scale: number): BezierCurve {
    const transform = (p: Vector3): Vector3 =>
        apex.clone().add(p.clone().sub(apex).multiplyScalar(scale));
    return {
        type: 'bezier-cubic',
        controls: [
            transform(railA.controls[0]),
            transform(railA.controls[1]),
            transform(railA.controls[2]),
            transform(railA.controls[3]),
        ],
    };
}

/**
 * Make a non-developable partner by taking a cylindrical partner
 * and twisting one interior control OUT of the rung quad plane —
 * specifically, off the +Y face the cylindrical rungs all sit in.
 * Pushing P_B_1 by `(0, 0.5, 0)` puts it at `(1, 2.5, 1)` while the
 * rest of the quad sits at `y = 2`; the rung-0 four-tuple becomes
 * non-coplanar and the ladder triple product is nonzero.
 */
function makeNonDevelopablePartner(railA: BezierCurve): BezierCurve {
    const offset = new Vector3(0, 0, 1);
    const c = makeCylindricalPartner(railA, offset);
    c.controls[1] = c.controls[1].clone().add(new Vector3(0, 0.5, 0));
    return c;
}

/**
 * Build a mesh with two parallel Bezier wire edges. Returns the
 * mesh, both half-edges (railA and railB), and the corner vertices.
 * The two rails do not share a face yet — `makeDevelopableBezierFace`
 * will close the loop with two ruling edges and create the face.
 *
 * railA goes (0,0,0) → (3,0,0); railB goes (offset(0,0,0)) →
 * (offset+(3,0,0)). For the boundary walk to be CCW with the
 * developable-bezier convention (railA u=0→1, railB u=1→0), railB
 * is created in REVERSE direction so the boundary loop runs
 *   railA → ruling1 → railB → ruling0
 * with both rulings as straight lines.
 */
function makeRailMesh(curveA: BezierCurve, curveB: BezierCurve): {
    mesh: HalfEdgeMesh;
    railA: ReturnType<HalfEdgeMesh['makeBezierEdge']>;
    railB: ReturnType<HalfEdgeMesh['makeBezierEdge']>;
} {
    const mesh = new HalfEdgeMesh();
    // railA: (0,0,0) → (3,0,0)
    const va0 = mesh.addVertex(curveA.controls[0].clone());
    const va3 = mesh.addVertex(curveA.controls[3].clone());
    const railA = mesh.makeBezierEdge(va0, va3, curveA);

    // railB: walk in reverse so (P3 → P0) — boundary loop has
    // railB walking u=1→0 per the developable-bezier convention.
    const vb0 = mesh.addVertex(curveB.controls[3].clone()); // origin of railB-half = P3 of curveB
    const vb3 = mesh.addVertex(curveB.controls[0].clone()); // dest of railB-half = P0 of curveB
    const railB = mesh.makeBezierEdge(vb0, vb3, curveB);

    return { mesh, railA, railB };
}

// ─── isLangRoschelDevelopable ──────────────────────────────────────

describe('isLangRoschelDevelopable', () => {
    it('accepts a cylindrical partner (constant offset)', () => {
        const a = makeRailACurve();
        const b = makeCylindricalPartner(a, new Vector3(0, 0, 1));
        const { railA, railB } = makeRailMesh(a, b);
        const result = isLangRoschelDevelopable(railA, railB);
        expect(result.ok).toBe(true);
        expect(result.worstRatio).toBeLessThan(1e-10);
    });

    it('accepts a conic partner (uniform scale from apex)', () => {
        const a = makeRailACurve();
        const b = makeConicPartner(a, new Vector3(1.5, 0, 5), 0.5);
        const { railA, railB } = makeRailMesh(a, b);
        const result = isLangRoschelDevelopable(railA, railB);
        expect(result.ok).toBe(true);
        expect(result.worstRatio).toBeLessThan(1e-10);
    });

    it('rejects a twisted non-developable partner', () => {
        const a = makeRailACurve();
        const b = makeNonDevelopablePartner(a);
        const { railA, railB } = makeRailMesh(a, b);
        const result = isLangRoschelDevelopable(railA, railB);
        expect(result.ok).toBe(false);
        expect(result.reason).toMatch(/rung/);
        expect(result.rungIndex).toBeGreaterThanOrEqual(0);
    });

    it('rejects when railA is not a Bezier edge', () => {
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(new Vector3(0, 0, 0));
        const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(3, 0, 0));
        // v1 → v2 is a straight line edge.
        const lineEdge = mesh.findHalfEdge(v1, v2)!;

        const a = makeRailACurve();
        const b = makeCylindricalPartner(a, new Vector3(0, 0, 1));
        const { railB } = makeRailMesh(a, b);

        const result = isLangRoschelDevelopable(lineEdge, railB);
        expect(result.ok).toBe(false);
        expect(result.reason).toMatch(/railA is not a Bezier/);
    });

    it('rejects rails with a degenerate (near-zero) ruling', () => {
        // railB equal to railA — every rung d_j = 0.
        const a = makeRailACurve();
        const b: BezierCurve = {
            type: 'bezier-cubic',
            controls: a.controls.map((c) => c.clone()) as BezierCurve['controls'],
        };
        // Need separate vertex pairs since makeBezierEdge dedups by vertex.
        const mesh = new HalfEdgeMesh();
        const va0 = mesh.addVertex(a.controls[0].clone());
        const va3 = mesh.addVertex(a.controls[3].clone());
        const railA = mesh.makeBezierEdge(va0, va3, a);
        const vb0 = mesh.addVertex(b.controls[3].clone().add(new Vector3(0, 0, 1e-10)));
        const vb3 = mesh.addVertex(b.controls[0].clone().add(new Vector3(0, 0, 1e-10)));
        const railB = mesh.makeBezierEdge(vb0, vb3, b);

        const result = isLangRoschelDevelopable(railA, railB);
        expect(result.ok).toBe(false);
        expect(result.reason).toMatch(/degenerate/);
    });
});

// ─── makeDevelopableBezierFace ─────────────────────────────────────

describe('makeDevelopableBezierFace', () => {
    it('builds a 4-edge face with the developable-bezier descriptor', () => {
        const a = makeRailACurve();
        const b = makeCylindricalPartner(a, new Vector3(0, 0, 1));
        const { mesh, railA, railB } = makeRailMesh(a, b);

        const face = mesh.makeDevelopableBezierFace(railA, railB);
        expect(face).not.toBeNull();
        expect(isDevelopableBezier(face!.surface)).toBe(true);
        if (isDevelopableBezier(face!.surface)) {
            expect(face!.surface.railA).toBe(railA);
            expect(face!.surface.railB).toBe(railB);
        }

        const halfEdges = mesh.getFaceHalfEdges(face!, 'outer');
        expect(halfEdges.length).toBe(4);
        // Two rails, two straight-line rulings.
        const lineCount = halfEdges.filter((h) => h.curve.type === 'line').length;
        const bezierCount = halfEdges.filter((h) => h.curve.type === 'bezier-cubic').length;
        expect(lineCount).toBe(2);
        expect(bezierCount).toBe(2);
    });

    it('returns null when the rails violate Lang–Röschel', () => {
        const a = makeRailACurve();
        const b = makeNonDevelopablePartner(a);
        const { mesh, railA, railB } = makeRailMesh(a, b);

        const face = mesh.makeDevelopableBezierFace(railA, railB);
        expect(face).toBeNull();
        // Mesh should be unchanged — no new face, no orphan ruling edges.
        expect(mesh.faces.size).toBe(0);
    });

    it('returns null when railA is not a Bezier edge', () => {
        const mesh = new HalfEdgeMesh();
        const va0 = mesh.addVertex(new Vector3(0, 0, 0));
        const { vertex: va3 } = mesh.makeEdgeVertex(va0, new Vector3(3, 0, 0));
        const lineEdge = mesh.findHalfEdge(va0, va3)!;

        const b = makeCylindricalPartner(makeRailACurve(), new Vector3(0, 0, 1));
        const vb0 = mesh.addVertex(b.controls[3].clone());
        const vb3 = mesh.addVertex(b.controls[0].clone());
        const railB = mesh.makeBezierEdge(vb0, vb3, b);

        const face = mesh.makeDevelopableBezierFace(lineEdge, railB);
        expect(face).toBeNull();
    });

    it('returns null when rails already have a face', () => {
        const a = makeRailACurve();
        const b = makeCylindricalPartner(a, new Vector3(0, 0, 1));
        const { mesh, railA, railB } = makeRailMesh(a, b);

        // First call creates the face.
        const first = mesh.makeDevelopableBezierFace(railA, railB);
        expect(first).not.toBeNull();
        // Second call: railA / railB now have face !== null, so reject.
        const second = mesh.makeDevelopableBezierFace(railA, railB);
        expect(second).toBeNull();
    });
});

// ─── MeshValidator ladder rule ─────────────────────────────────────

describe('MeshValidator developable-bezier rule', () => {
    it('passes for a freshly-constructed cylindrical patch', () => {
        const a = makeRailACurve();
        const b = makeCylindricalPartner(a, new Vector3(0, 0, 1));
        const { mesh, railA, railB } = makeRailMesh(a, b);
        mesh.makeDevelopableBezierFace(railA, railB);

        const errors = validateMesh(mesh);
        // Filter to F2-relevant errors: rule 7.5.
        const ladderErrors = errors.filter((e) => e.includes('developable-bezier'));
        expect(ladderErrors).toEqual([]);
    });

    it('flags a face whose curve was post-construction-mutated to break the ladder', () => {
        const a = makeRailACurve();
        const b = makeCylindricalPartner(a, new Vector3(0, 0, 1));
        const { mesh, railA, railB } = makeRailMesh(a, b);
        const face = mesh.makeDevelopableBezierFace(railA, railB);
        expect(face).not.toBeNull();

        // Vandalism: shift a rail control OFF the rung-quad plane.
        // Cylindrical rungs all sit in y=2 (interior controls); push
        // P_A_1 by +Y to lift it off that plane and break coplanarity.
        // A new record on both halves (never a write in place).
        if (railA.curve.type === 'bezier-cubic') {
            const controls: typeof railA.curve.controls = [...railA.curve.controls];
            controls[1] = controls[1].clone().add(new Vector3(0, 0.5, 0));
            setEdgeCurve(railA, { ...railA.curve, controls });
        }

        const errors = validateMesh(mesh);
        const ladderErrors = errors.filter((e) => e.includes('Lang–Röschel'));
        expect(ladderErrors.length).toBeGreaterThanOrEqual(1);
    });
});

// ─── Serialization round-trip ──────────────────────────────────────

describe('developable-bezier face serialization', () => {
    it('round-trips through toJSON / fromJSON preserving the descriptor', () => {
        const a = makeRailACurve();
        const b = makeCylindricalPartner(a, new Vector3(0, 0, 1));
        const { mesh, railA, railB } = makeRailMesh(a, b);
        const face = mesh.makeDevelopableBezierFace(railA, railB);
        expect(face).not.toBeNull();

        const json = mesh.toJSON();
        const restored = new HalfEdgeMesh();
        restored.fromJSON(json);

        // Find a developable-bezier face in the restored mesh.
        const restoredFaces = Array.from(restored.faces.values()).filter((f) =>
            isDevelopableBezier(f.surface),
        );
        expect(restoredFaces.length).toBe(1);
        const rf = restoredFaces[0];
        if (isDevelopableBezier(rf.surface)) {
            expect(rf.surface.railA.curve.type).toBe('bezier-cubic');
            expect(rf.surface.railB.curve.type).toBe('bezier-cubic');
        }

        // The ladder still holds on the restored mesh.
        const errors = validateMesh(restored);
        const ladderErrors = errors.filter((e) => e.includes('developable-bezier'));
        expect(ladderErrors).toEqual([]);
    });
});

// ─── F3a — makeDevelopableBezierFaceFromRail ──────────────────────

/**
 * Make a single Bezier wire-edge from a curve. Rail walks forward —
 * `rail.twin.vertex` is at `controls[0]`, `rail.vertex` is at
 * `controls[3]`.
 */
function makeWireRail(mesh: HalfEdgeMesh, curve: BezierCurve) {
    const v0 = mesh.addVertex(curve.controls[0].clone());
    const v3 = mesh.addVertex(curve.controls[3].clone());
    return mesh.makeBezierEdge(v0, v3, curve);
}

describe('makeDevelopableBezierFaceFromRail', () => {
    it('builds a face from a cylindrical family', () => {
        const mesh = new HalfEdgeMesh();
        const rail = makeWireRail(mesh, makeRailACurve());
        const family: RulingFamily = { kind: 'cylindrical', offset: new Vector3(0, 0, 1) };

        const face = mesh.makeDevelopableBezierFaceFromRail(rail, family);
        expect(face).not.toBeNull();
        expect(isDevelopableBezier(face!.surface)).toBe(true);

        // Boundary: 2 Bezier rails + 2 line rulings.
        const halfEdges = mesh.getFaceHalfEdges(face!, 'outer');
        expect(halfEdges.length).toBe(4);
        const lineCount = halfEdges.filter((h) => h.curve.type === 'line').length;
        const bezierCount = halfEdges.filter((h) => h.curve.type === 'bezier-cubic').length;
        expect(lineCount).toBe(2);
        expect(bezierCount).toBe(2);

        // Validator clean.
        const errors = validateMesh(mesh);
        expect(errors.filter((e) => e.includes('developable-bezier'))).toEqual([]);
    });

    it('builds a face from a conic family', () => {
        const mesh = new HalfEdgeMesh();
        const rail = makeWireRail(mesh, makeRailACurve());
        const family: RulingFamily = {
            kind: 'conic',
            apex: new Vector3(1.5, 0, 5),
            scale: 0.5,
        };

        const face = mesh.makeDevelopableBezierFaceFromRail(rail, family);
        expect(face).not.toBeNull();
        if (isDevelopableBezier(face!.surface)) {
            const ladder = isLangRoschelDevelopable(
                face!.surface.railA,
                face!.surface.railB,
            );
            expect(ladder.ok).toBe(true);
        }
    });

    it('returns null when the rail is not a Bezier edge', () => {
        const mesh = new HalfEdgeMesh();
        const v0 = mesh.addVertex(new Vector3(0, 0, 0));
        const { vertex: v3 } = mesh.makeEdgeVertex(v0, new Vector3(3, 0, 0));
        const lineEdge = mesh.findHalfEdge(v0, v3)!;

        const face = mesh.makeDevelopableBezierFaceFromRail(lineEdge, {
            kind: 'cylindrical',
            offset: new Vector3(0, 0, 1),
        });
        expect(face).toBeNull();
    });

    it('returns null when the rail already has a face', () => {
        // Build a rail that participates in a face by making a digon
        // arc face first... actually simplest: build a F2 face, then
        // try to use one of its rails as input.
        const mesh = new HalfEdgeMesh();
        const rail = makeWireRail(mesh, makeRailACurve());
        const family: RulingFamily = { kind: 'cylindrical', offset: new Vector3(0, 0, 1) };

        // First call attaches a face to the rail.
        mesh.makeDevelopableBezierFaceFromRail(rail, family);
        // Second call: the rail now has a face. Reject.
        const second = mesh.makeDevelopableBezierFaceFromRail(rail, family);
        expect(second).toBeNull();
    });

    it('returns null on a degenerate ruling family (zero offset)', () => {
        const mesh = new HalfEdgeMesh();
        const rail = makeWireRail(mesh, makeRailACurve());
        const verticesBefore = mesh.vertices.size;

        const face = mesh.makeDevelopableBezierFaceFromRail(rail, {
            kind: 'cylindrical',
            offset: new Vector3(0, 0, 0),
        });
        expect(face).toBeNull();
        // Mesh untouched on solver-detected degeneracy — no orphan
        // partner edge or vertices.
        expect(mesh.vertices.size).toBe(verticesBefore);
    });

    it('returns null on a degenerate conic (apex at a control)', () => {
        const mesh = new HalfEdgeMesh();
        const railCurve = makeRailACurve();
        const rail = makeWireRail(mesh, railCurve);
        const verticesBefore = mesh.vertices.size;

        // Apex coincides with rail's P0 — rung 0 collapses.
        const face = mesh.makeDevelopableBezierFaceFromRail(rail, {
            kind: 'conic',
            apex: railCurve.controls[0].clone(),
            scale: 0.5,
        });
        expect(face).toBeNull();
        expect(mesh.vertices.size).toBe(verticesBefore);
    });

    it('produces a face that round-trips through toJSON / fromJSON', () => {
        const mesh = new HalfEdgeMesh();
        const rail = makeWireRail(mesh, makeRailACurve());
        const face = mesh.makeDevelopableBezierFaceFromRail(rail, {
            kind: 'cylindrical',
            offset: new Vector3(0, 0, 1),
        });
        expect(face).not.toBeNull();

        const json = mesh.toJSON();
        const restored = new HalfEdgeMesh();
        restored.fromJSON(json);

        const restoredFaces = Array.from(restored.faces.values()).filter((f) =>
            isDevelopableBezier(f.surface),
        );
        expect(restoredFaces.length).toBe(1);
        const errors = validateMesh(restored);
        expect(errors.filter((e) => e.includes('developable-bezier'))).toEqual([]);
    });
});
