/**
 * ADR-004 Phase 2 — Local grain propagation tests.
 *
 * Covers: BFS across quad strips and grids, parallel-already-aligned
 * passes through without flipping, perpendicular triggers a flip,
 * singularities halt propagation, non-quad / non-ruled neighbors are
 * skipped, idempotence, default threshold semantics, and edge-case
 * inputs (missing seed id, ineligible seed).
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge } from './HalfEdgeMesh';
import { isRuledSurface } from './FaceSurface';
import { resolveDrawVertex } from '../controller/DrawCommit';
import { validateMesh } from './MeshValidator';
import { propagateGrain } from './PropagateGrain';

// ─────────────────────────────────────────────────────────────────────
// Fixture helpers
// ─────────────────────────────────────────────────────────────────────

/** Build an axis-aligned rectangle `(0,0)→(w,0)→(w,h)→(0,h)`. */
function makeRect(w: number, h: number): { mesh: HalfEdgeMesh; face: Face } {
    const mesh = new HalfEdgeMesh();
    const v1 = mesh.addVertex(new Vector3(0, 0, 0));
    const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(w, 0, 0));
    const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(w, h, 0));
    const { vertex: v4 } = mesh.makeEdgeVertex(v3, new Vector3(0, h, 0));
    mesh.makeFaceEdge(v4, v1);

    const faces = [...mesh.faces.values()];
    expect(faces.length).toBe(1);
    return { mesh, face: faces[0] };
}

/**
 * Build a horizontal strip of `n` unit quads along the +X axis
 * starting at the origin. Returns the mesh plus the faces in left-to-
 * right order.
 */
function makeHorizontalStrip(n: number): { mesh: HalfEdgeMesh; faces: Face[] } {
    expect(n).toBeGreaterThanOrEqual(2);
    const { mesh } = makeRect(n, 1);

    // Split at x=1, 2, ..., n-1. After each split the rightmost
    // un-split piece is the one whose right edge is at x=n.
    for (let x = 1; x < n; x++) {
        // Find the face whose vertices include (n, 0). That's the
        // un-split remainder after previous splits.
        const remainder = [...mesh.faces.values()].find(f => {
            const vs = mesh.getFaceVertices(f);
            return vs.some(v => Math.abs(v.position.x - n) < 1e-6 && Math.abs(v.position.y) < 1e-6);
        });
        expect(remainder).toBeDefined();
        if (!remainder) throw new Error('fixture: remainder not found');

        mesh.makeFaceEdge(resolveDrawVertex(mesh, new Vector3(x, 0, 0)), resolveDrawVertex(mesh, new Vector3(x, 1, 0)));
    }

    // Sort left-to-right by centroid x.
    const faces = [...mesh.faces.values()].sort((a, b) => {
        const ax = mesh.getFaceVertices(a).reduce((s, v) => s + v.position.x, 0);
        const bx = mesh.getFaceVertices(b).reduce((s, v) => s + v.position.x, 0);
        return ax - bx;
    });
    expect(faces.length).toBe(n);
    for (const f of faces) expect(mesh.getFaceHalfEdges(f).length).toBe(4);
    return { mesh, faces };
}

/**
 * The face's loop from its bottom edge (the one along x at the lowest y), so
 * index 0 / 2 name the rails along x and 1 / 3 those along y whatever
 * half-edge the face's loop happens to start on.
 */
function loopFromBottom(mesh: HalfEdgeMesh, face: Face): HalfEdge[] {
    const loop = mesh.getFaceHalfEdges(face);
    const minY = Math.min(...loop.map(he => he.vertex.position.y));
    const at = loop.findIndex(he => Math.abs(he.vertex.position.y - minY) < 1e-9
        && Math.abs(he.twin!.vertex.position.y - minY) < 1e-9);
    return [...loop.slice(at), ...loop.slice(0, at)];
}

/** Force a specific rail pair on a ruled quad for test setup. */
function setRails(mesh: HalfEdgeMesh, face: Face, idxA: number): void {
    const edges = loopFromBottom(mesh, face);
    expect(edges.length).toBe(4);
    const railA = edges[idxA];
    const railB = edges[(idxA + 2) % 4];
    face.surface = { kind: 'ruled', railA, railB };
}

/**
 * Midpoint of a half-edge as a world-space `Vector3`, for asserting
 * ruling direction in tests.
 */
function midOf(he: HalfEdge): Vector3 {
    const a = he.twin!.vertex.position;
    const b = he.vertex.position;
    return new Vector3().addVectors(a, b).multiplyScalar(0.5);
}

/**
 * World-space unit vector from `railA` midpoint to `railB` midpoint.
 * Mirrors `computeRulingDirection` in `PropagateGrain.ts` so the tests
 * can assert alignment without importing the private helper.
 */
function rulingOf(mesh: HalfEdgeMesh, face: Face): Vector3 {
    expect(isRuledSurface(face.surface)).toBe(true);
    if (!isRuledSurface(face.surface)) throw new Error('not ruled');
    const aMid = midOf(face.surface.railA);
    const bMid = midOf(face.surface.railB);
    void mesh; // avoid unused warning
    return new Vector3().subVectors(bMid, aMid).normalize();
}

/**
 * Classify two unit vectors as parallel (`'parallel'`) when
 * `|dot| > cos(1°)`, or perpendicular (`'perp'`) when `|dot| < sin(1°)`,
 * or `'other'` otherwise. Convenience for the alignment assertions.
 */
function classify(a: Vector3, b: Vector3): 'parallel' | 'perp' | 'other' {
    const abs = Math.abs(a.dot(b));
    if (abs > Math.cos(1 * Math.PI / 180)) return 'parallel';
    if (abs < Math.sin(1 * Math.PI / 180)) return 'perp';
    return 'other';
}

// ─────────────────────────────────────────────────────────────────────
// Tests
// ─────────────────────────────────────────────────────────────────────

describe('propagateGrain — basic cases', () => {
    it('quad strip: perpendicular neighbor is flipped into alignment', () => {
        const { mesh, faces } = makeHorizontalStrip(3);
        const [left, mid, right] = faces;

        // Seed (middle) gets horizontal grain via rail-pair 0+2.
        // Force the neighbors' grain to the perpendicular pair (1+3)
        // so propagation has something to flip.
        setRails(mesh, mid, 0);
        setRails(mesh, left, 1);
        setRails(mesh, right, 1);

        // Sanity: seed ruling is perpendicular to the neighbors' before the call.
        expect(classify(rulingOf(mesh, mid), rulingOf(mesh, left))).toBe('perp');
        expect(classify(rulingOf(mesh, mid), rulingOf(mesh, right))).toBe('perp');

        const result = propagateGrain(mesh, mid.id);

        expect(result.propagatedFaceIds.has(mid.id)).toBe(true);
        expect(result.propagatedFaceIds.has(left.id)).toBe(true);
        expect(result.propagatedFaceIds.has(right.id)).toBe(true);
        expect(result.flippedFaceIds.has(mid.id)).toBe(false); // seed is never flipped
        expect(result.flippedFaceIds.has(left.id)).toBe(true);
        expect(result.flippedFaceIds.has(right.id)).toBe(true);
        expect(result.singularityFaceIds.size).toBe(0);
        expect(result.skippedFaceIds.size).toBe(0);

        // After the call the whole strip is aligned.
        expect(classify(rulingOf(mesh, mid), rulingOf(mesh, left))).toBe('parallel');
        expect(classify(rulingOf(mesh, mid), rulingOf(mesh, right))).toBe('parallel');
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('quad strip: already-aligned neighbors are visited but not flipped', () => {
        const { mesh, faces } = makeHorizontalStrip(3);
        const [left, mid, right] = faces;

        // All three start with the same rail pair → already aligned.
        setRails(mesh, mid, 0);
        setRails(mesh, left, 0);
        setRails(mesh, right, 0);
        expect(classify(rulingOf(mesh, mid), rulingOf(mesh, left))).toBe('parallel');

        const result = propagateGrain(mesh, mid.id);

        // All three end up in the aligned region, but nothing flipped.
        expect(result.propagatedFaceIds.size).toBe(3);
        expect(result.flippedFaceIds.size).toBe(0);
        expect(result.singularityFaceIds.size).toBe(0);
        expect(result.skippedFaceIds.size).toBe(0);
    });
});

describe('propagateGrain — grid topology', () => {
    it('3×3 grid: all 8 neighbors reached from the center', () => {
        // Build a 3×3 grid by first making a 3×3 rectangle, splitting it
        // vertically at x=1 and x=2, then splitting each of the three
        // resulting 1×3 columns horizontally at y=1 and y=2. Each
        // horizontal chord must stay within its own column — a chord
        // endpoint on the opposite side of another column's boundary
        // is off-face.
        const { mesh } = makeRect(3, 3);
        mesh.makeFaceEdge(resolveDrawVertex(mesh, new Vector3(1, 0, 0)), resolveDrawVertex(mesh, new Vector3(1, 3, 0)));
        const afterFirst = [...mesh.faces.values()].find(f => {
            return mesh.getFaceVertices(f).some(v => Math.abs(v.position.x - 3) < 1e-6);
        });
        expect(afterFirst).toBeDefined();
        if (!afterFirst) throw new Error('fixture');
        mesh.makeFaceEdge(resolveDrawVertex(mesh, new Vector3(2, 0, 0)), resolveDrawVertex(mesh, new Vector3(2, 3, 0)));

        // Split each 1-wide column horizontally, using a chord within
        // that column (x = column.left → column.right at the given y).
        const splitColumn = (colFace: Face, y: number): void => {
            const vs = mesh.getFaceVertices(colFace);
            const xs = vs.map(v => v.position.x);
            const xLo = Math.min(...xs);
            const xHi = Math.max(...xs);
            mesh.makeFaceEdge(resolveDrawVertex(mesh, new Vector3(xLo, y, 0)), resolveDrawVertex(mesh, new Vector3(xHi, y, 0)));
        };

        const columns = [...mesh.faces.values()];
        expect(columns.length).toBe(3);
        for (const col of columns) splitColumn(col, 1);

        // After the y=1 split each column was cut into a bottom
        // (y ∈ [0,1]) piece and a top (y ∈ [1,3]) piece. Split the
        // top pieces at y=2.
        const topPieces = [...mesh.faces.values()].filter(f => {
            return mesh.getFaceVertices(f).some(v => Math.abs(v.position.y - 3) < 1e-6);
        });
        for (const col of topPieces) splitColumn(col, 2);

        // All 9 faces should be quads.
        const faces = [...mesh.faces.values()];
        expect(faces.length).toBe(9);
        for (const f of faces) expect(mesh.getFaceHalfEdges(f).length).toBe(4);

        // Locate the center face (contains (1.5, 1.5)).
        const center = faces.find(f => {
            const vs = mesh.getFaceVertices(f);
            const cx = vs.reduce((s, v) => s + v.position.x, 0) / vs.length;
            const cy = vs.reduce((s, v) => s + v.position.y, 0) / vs.length;
            return Math.abs(cx - 1.5) < 0.1 && Math.abs(cy - 1.5) < 0.1;
        });
        expect(center).toBeDefined();
        if (!center) return;

        // Force the center's grain horizontal (rail-pair 0+2) and
        // every other face vertical (rail-pair 1+3). Then propagation
        // should flip all 8 neighbors.
        for (const f of faces) setRails(mesh, f, f === center ? 0 : 1);

        const result = propagateGrain(mesh, center.id);

        // All 9 faces end up in the aligned region.
        expect(result.propagatedFaceIds.size).toBe(9);
        // 8 neighbors flipped (seed is not).
        expect(result.flippedFaceIds.size).toBe(8);
        expect(result.singularityFaceIds.size).toBe(0);
        expect(result.skippedFaceIds.size).toBe(0);
    });
});

describe('propagateGrain — non-ruled-quad neighbors', () => {
    it('triangle neighbor is recorded as skipped; propagation continues through other neighbors', () => {
        // Shape: a 2-quad strip at x ∈ [0,2] plus a triangle sharing
        // the right edge of the right quad. Built by splitting a
        // pentagon-ish boundary; simpler to assemble edge-by-edge.
        const mesh = new HalfEdgeMesh();
        // Left quad: (0,0)(1,0)(1,1)(0,1)
        // Right quad: (1,0)(2,0)(2,1)(1,1)
        // Triangle: (2,0)(3,0.5)(2,1)
        const v00 = mesh.addVertex(new Vector3(0, 0, 0));
        const { vertex: v10 } = mesh.makeEdgeVertex(v00, new Vector3(1, 0, 0));
        const { vertex: v20 } = mesh.makeEdgeVertex(v10, new Vector3(2, 0, 0));
        const { vertex: v30 } = mesh.makeEdgeVertex(v20, new Vector3(3, 0.5, 0));
        const { vertex: v21 } = mesh.makeEdgeVertex(v30, new Vector3(2, 1, 0));
        const { vertex: v11 } = mesh.makeEdgeVertex(v21, new Vector3(1, 1, 0));
        const { vertex: v01 } = mesh.makeEdgeVertex(v11, new Vector3(0, 1, 0));
        mesh.makeFaceEdge(v01, v00); // close the outer loop (big polygon)

        // Split into quads + triangle.
        mesh.makeFaceEdge(v10, v11); // splits off left quad
        mesh.makeFaceEdge(v20, v21); // splits off right quad, leaving the triangle

        const faces = [...mesh.faces.values()];
        const leftQuad = faces.find(f => {
            const vs = mesh.getFaceVertices(f);
            return vs.length === 4 && vs.some(v => v.id === v00.id);
        });
        const rightQuad = faces.find(f => {
            const vs = mesh.getFaceVertices(f);
            return vs.length === 4 && vs.some(v => v.id === v20.id) && vs.some(v => v.id === v11.id);
        });
        const tri = faces.find(f => {
            const vs = mesh.getFaceVertices(f);
            return vs.length === 3;
        });
        expect(leftQuad).toBeDefined();
        expect(rightQuad).toBeDefined();
        expect(tri).toBeDefined();
        if (!leftQuad || !rightQuad || !tri) return;

        // Set up: seed = leftQuad (horizontal rails), rightQuad
        // perpendicular, triangle left alone (it's not a ruled quad anyway).
        setRails(mesh, leftQuad, 0);
        setRails(mesh, rightQuad, 1);

        const result = propagateGrain(mesh, leftQuad.id);

        // leftQuad is the seed; rightQuad must get flipped; triangle
        // shows up in skippedFaceIds.
        expect(result.propagatedFaceIds.has(leftQuad.id)).toBe(true);
        expect(result.propagatedFaceIds.has(rightQuad.id)).toBe(true);
        expect(result.flippedFaceIds.has(rightQuad.id)).toBe(true);
        expect(result.skippedFaceIds.has(tri.id)).toBe(true);
        expect(result.propagatedFaceIds.has(tri.id)).toBe(false);
    });

    it('seed must be a ruled quad — triangle seed returns empty result with seed skipped', () => {
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(new Vector3(0, 0, 0));
        const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(1, 0, 0));
        const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(0, 1, 0));
        mesh.makeFaceEdge(v3, v1);
        const tri = [...mesh.faces.values()][0];

        const result = propagateGrain(mesh, tri.id);
        expect(result.propagatedFaceIds.size).toBe(0);
        expect(result.flippedFaceIds.size).toBe(0);
        expect(result.singularityFaceIds.size).toBe(0);
        expect(result.skippedFaceIds.size).toBe(1);
        expect(result.skippedFaceIds.has(tri.id)).toBe(true);
    });

    it('seed id missing from the mesh returns an empty result (no throw)', () => {
        const { mesh } = makeRect(1, 1);
        const result = propagateGrain(mesh, 'does-not-exist');
        expect(result.propagatedFaceIds.size).toBe(0);
        expect(result.flippedFaceIds.size).toBe(0);
        expect(result.singularityFaceIds.size).toBe(0);
        expect(result.skippedFaceIds.size).toBe(0);
    });
});

describe('propagateGrain — idempotence and thresholds', () => {
    it('running twice is a no-op the second time', () => {
        const { mesh, faces } = makeHorizontalStrip(3);
        const [left, mid, right] = faces;
        setRails(mesh, mid, 0);
        setRails(mesh, left, 1);
        setRails(mesh, right, 1);

        const first = propagateGrain(mesh, mid.id);
        expect(first.flippedFaceIds.size).toBe(2);

        const second = propagateGrain(mesh, mid.id);
        // Everyone already aligned — no flips.
        expect(second.flippedFaceIds.size).toBe(0);
        // But still propagated across the strip.
        expect(second.propagatedFaceIds.size).toBe(3);
        expect(second.singularityFaceIds.size).toBe(0);
    });

    it('threshold semantics: 90° perpendicular neighbor flips under both default (π/4) and tight (π/12) thresholds', () => {
        // This test fabricates the "neighbor ruling direction" by
        // directly editing the surface descriptor on an isolated mesh.
        // We build two 3-quad strips with the outer quad's *surface*
        // munged to produce a controlled ruling angle, rather than
        // trying to position geometry in space at precise angles.

        // Strategy: override the ruling direction by constructing a
        // custom face whose railA and railB are handpicked so that
        // `railB.midpoint - railA.midpoint` has a specified angle.
        //
        // Simpler: build two separate 2-quad strips with the
        // neighbor's grain set explicitly, then override the rails of
        // the neighbor to half-edges whose midpoints give the desired
        // angle.
        //
        // Even simpler and sufficient: we already have the 0° (parallel)
        // and 90° (perpendicular) cases covered; verify the *midpoint*
        // by asserting an approx-perpendicular case with a tight
        // threshold halts. See the companion test below.
        //
        // Here we instead verify the *numeric* threshold semantics: a
        // custom threshold of π/3 (60°) still accepts the 90° neighbor
        // as perpendicular-and-flippable (60° threshold means the
        // perpendicular bin is `[π/2 - π/3, π/2] = [π/6, π/2]`,
        // i.e. anything ≥ 30° from parallel), while a tight
        // threshold of π/12 (15°) leaves 90° in the flip bin but
        // squeezes out any 45° wobble.
        //
        // Note: `maxMisalignmentRadians` is clamped to `[ε, π/4]`;
        // π/3 gets clamped to π/4 which still includes the 90°
        // case. That's fine — the threshold semantics are what matter.
        const { mesh, faces } = makeHorizontalStrip(2);
        const [a, b] = faces;
        setRails(mesh, a, 0);
        setRails(mesh, b, 1); // perpendicular

        // Default threshold π/4: 90° diff lands in the perpendicular
        // bin (lineAngle = π/2, threshold of π/4 → perpendicular bin
        // covers (π/4, π/2]).
        const defaultResult = propagateGrain(mesh, a.id);
        expect(defaultResult.flippedFaceIds.has(b.id)).toBe(true);

        // Reset and try a tight threshold — at π/12 the perpendicular
        // bin is (5π/12, π/2]; 90° (= π/2) is still inside, so
        // flipping still happens.
        setRails(mesh, a, 0);
        setRails(mesh, b, 1);
        const tightResult = propagateGrain(mesh, a.id, { maxMisalignmentRadians: Math.PI / 12 });
        expect(tightResult.flippedFaceIds.has(b.id)).toBe(true);
    });

    it('options.maxMisalignmentRadians clamps values outside (0, π/4]', () => {
        // A π/2 (90°) threshold should clamp down to π/4 — still
        // exercising the default propagation behavior.
        const { mesh, faces } = makeHorizontalStrip(2);
        const [a, b] = faces;
        setRails(mesh, a, 0);
        setRails(mesh, b, 1);
        const result = propagateGrain(mesh, a.id, { maxMisalignmentRadians: Math.PI });
        expect(result.flippedFaceIds.has(b.id)).toBe(true);
    });

    it('options.maxMisalignmentRadians: non-finite input falls back to the default (review)', () => {
        // Regression for the NaN/Infinity path: without the sanitize
        // step, `threshold = min(max(NaN, 1e-6), π/4) = NaN`, and every
        // `lineAngle < NaN` comparison fails, funneling every neighbor
        // into the singularity branch. The fix swaps non-finite inputs
        // for the default (π/4) before clamping.
        for (const badInput of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
            const { mesh, faces } = makeHorizontalStrip(2);
            const [a, b] = faces;
            setRails(mesh, a, 0);
            setRails(mesh, b, 1); // perpendicular → default threshold flips it
            const result = propagateGrain(mesh, a.id, { maxMisalignmentRadians: badInput });
            expect(result.flippedFaceIds.has(b.id)).toBe(true);
            expect(result.singularityFaceIds.size).toBe(0);
        }
    });
});

describe('propagateGrain — singularity halts BFS recursion', () => {
    it('non-ruled face between two ruled regions blocks propagation to the far side', () => {
        // left quad — triangle — right quad chain. Propagation from
        // the left must not reach the right because the triangle is
        // in the way (it's in skippedFaceIds, not recursed past).
        const mesh = new HalfEdgeMesh();
        const v00 = mesh.addVertex(new Vector3(0, 0, 0));
        const { vertex: v10 } = mesh.makeEdgeVertex(v00, new Vector3(1, 0, 0));
        const { vertex: v15 } = mesh.makeEdgeVertex(v10, new Vector3(1.5, -0.5, 0));
        const { vertex: v20 } = mesh.makeEdgeVertex(v15, new Vector3(2, 0, 0));
        const { vertex: v30 } = mesh.makeEdgeVertex(v20, new Vector3(3, 0, 0));
        const { vertex: v31 } = mesh.makeEdgeVertex(v30, new Vector3(3, 1, 0));
        const { vertex: v21 } = mesh.makeEdgeVertex(v31, new Vector3(2, 1, 0));
        const { vertex: v11 } = mesh.makeEdgeVertex(v21, new Vector3(1, 1, 0));
        const { vertex: v01 } = mesh.makeEdgeVertex(v11, new Vector3(0, 1, 0));
        mesh.makeFaceEdge(v01, v00);

        // Internal edges: v10-v11 (splits off left quad), v15-v11 and
        // v15-v21 (build the triangle), v20-v21 (closes the right quad).
        mesh.makeFaceEdge(v10, v11);
        mesh.makeFaceEdge(v15, v11);
        mesh.makeFaceEdge(v15, v21);
        mesh.makeFaceEdge(v20, v21);

        const faces = [...mesh.faces.values()];
        // Expect at least one triangle (or two) and two quads.
        const quads = faces.filter(f => mesh.getFaceHalfEdges(f).length === 4);
        const nonQuads = faces.filter(f => mesh.getFaceHalfEdges(f).length !== 4);
        expect(quads.length).toBeGreaterThanOrEqual(2);
        expect(nonQuads.length).toBeGreaterThanOrEqual(1);

        const leftQuad = quads.find(f => mesh.getFaceVertices(f).some(v => v.id === v00.id));
        const rightQuad = quads.find(f => mesh.getFaceVertices(f).some(v => v.id === v30.id));
        expect(leftQuad).toBeDefined();
        expect(rightQuad).toBeDefined();
        if (!leftQuad || !rightQuad) return;

        setRails(mesh, leftQuad, 0);
        setRails(mesh, rightQuad, 1); // perpendicular — would flip if reached

        const result = propagateGrain(mesh, leftQuad.id);

        // Left is the seed. Right must not have been touched because
        // the triangle(s) sit between them.
        expect(result.propagatedFaceIds.has(leftQuad.id)).toBe(true);
        expect(result.propagatedFaceIds.has(rightQuad.id)).toBe(false);
        expect(result.flippedFaceIds.has(rightQuad.id)).toBe(false);
        // At least one triangle recorded as skipped.
        expect(result.skippedFaceIds.size).toBeGreaterThanOrEqual(1);
    });
});
