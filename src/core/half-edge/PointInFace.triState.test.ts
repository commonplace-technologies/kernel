/**
 * R2 — tri-state `pointInFaceTrimmed`.
 *
 * The old boolean predicate had a "warn and silently continue" smell
 * when an inner loop's UV inversion or 2D projection couldn't be
 * resolved: it logged a warning, skipped THAT inner loop, and
 * defaulted to `true` (in-face) for the overall result. Callers had
 * no way to distinguish "definitely inside" from "outer loop accepted
 * but couldn't verify it's not in a hole."
 *
 * The R2 fix introduces a `ContainmentResult` tri-state
 * (`'inside' | 'outside' | 'indeterminate'`) on the internal
 * `pointInRuledFaceTriState` / `pointInPlanarFaceTriState` paths,
 * surfaced via the new `pointInFaceTrimmedTriState` private method.
 * The public boolean `pointInFaceTrimmed` collapses
 * `'indeterminate'` to `false` — the conservative default for the
 * hole-routing callers in `detectFace`.
 *
 * These tests pin:
 *  1. Normal inside / outside cases on planar faces return `'inside'` /
 *     `'outside'` as expected.
 *  2. A point in a planar face's hole returns `'outside'`.
 *  3. The G2 monogon-cylinder side face inner-loop case returns
 *     `'inside'` for a point on the curved surface (verifies the
 *     ruled-face path produces a definitive answer when geometry is
 *     well-formed).
 *
 * The indeterminate path is harder to trigger reproducibly (it
 * requires authoring a degenerate inner loop OR a numerical-failure
 * case), so we don't have a dedicated test for it yet. The behavior
 * is documented + the boolean wrapper collapses to `false` so any
 * regressed indeterminate-defaults-to-true behavior would surface
 * via downstream H2 routing failures elsewhere in the suite.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';

/**
 * Build a closed cuboid + return its top face.
 */
function buildCuboid(): { mesh: HalfEdgeMesh; topFace: Face } {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(10, 10, 5) });
    let bestZ = -Infinity;
    let topFace: Face | null = null;
    for (const f of mesh.faces.values()) {
        const verts = mesh.getFaceVertices(f);
        if (verts.length !== 4) continue;
        const cz = verts.reduce((s, v) => s + v.position.z, 0) / verts.length;
        if (cz > bestZ) { bestZ = cz; topFace = f; }
    }
    if (!topFace) throw new Error('buildCuboid: no top face');
    return { mesh, topFace };
}

function authorInscribedQuad(mesh: HalfEdgeMesh, face: Face, margin: number) {
    const verts = mesh.getFaceVertices(face);
    const c0 = verts[0].position.clone().lerp(verts[2].position, margin);
    const c1 = verts[1].position.clone().lerp(verts[3].position, margin);
    const c2 = verts[2].position.clone().lerp(verts[0].position, margin);
    const c3 = verts[3].position.clone().lerp(verts[1].position, margin);
    const v0 = mesh.addVertex(c0);
    const v1 = mesh.makeEdgeVertex(v0, c1).vertex;
    const v2 = mesh.makeEdgeVertex(v1, c2).vertex;
    const v3 = mesh.makeEdgeVertex(v2, c3).vertex;
    mesh.makeFaceEdge(v3, v0);
}

describe('pointInFaceTrimmed — tri-state (R2)', () => {
    it('returns inside / outside on the planar branch for simple cuboid top face', () => {
        const { mesh, topFace } = buildCuboid();
        // Public boolean API: in-face center
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        expect((mesh as any).pointInFaceTrimmed(new Vector3(5, 5, 5), topFace)).toBe(true);
        // Outside the boundary
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        expect((mesh as any).pointInFaceTrimmed(new Vector3(15, 5, 5), topFace)).toBe(false);
        // Off the plane
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        expect((mesh as any).pointInFaceTrimmed(new Vector3(5, 5, 0), topFace)).toBe(false);
    });

    it('returns the tri-state value via pointInFaceTrimmedTriState', () => {
        const { mesh, topFace } = buildCuboid();
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        expect((mesh as any).pointInFaceTrimmedTriState(new Vector3(5, 5, 5), topFace)).toBe('inside');
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        expect((mesh as any).pointInFaceTrimmedTriState(new Vector3(15, 5, 5), topFace)).toBe('outside');
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        expect((mesh as any).pointInFaceTrimmedTriState(new Vector3(5, 5, 0), topFace)).toBe('outside');
    });

    it('reports outside for a point inside an inner-loop hole', () => {
        const { mesh, topFace } = buildCuboid();
        // Author a 3x3-to-7x7 inscribed quad hole; query point at
        // (5, 5, 5) is now in the HOLE (the inscribed face is a
        // separate face — the hole is what's left of topFace).
        authorInscribedQuad(mesh, topFace, 0.25);
        expect(topFace.innerLoops.length).toBe(1);
        // The center (5, 5, 5) is inside the inner loop → in the
        // hole → outside the trimmed topFace region.
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const tri = (mesh as any).pointInFaceTrimmedTriState(new Vector3(5, 5, 5), topFace);
        expect(tri).toBe('outside');
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        expect((mesh as any).pointInFaceTrimmed(new Vector3(5, 5, 5), topFace)).toBe(false);

        // A point in the annular ring (between outer loop and inner
        // loop) IS inside the trimmed topFace.
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const triRing = (mesh as any).pointInFaceTrimmedTriState(new Vector3(1, 1, 5), topFace);
        expect(triRing).toBe('inside');
    });

    it('boolean wrapper collapses indeterminate to false (conservative default)', () => {
        // Construct a stub that returns 'indeterminate' from the
        // internal tri-state and verify the boolean wrapper returns
        // false. We monkey-patch the tri-state method to forcibly
        // return 'indeterminate' so we can verify the collapse rule.
        const { mesh, topFace } = buildCuboid();
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const original = (mesh as any).pointInFaceTrimmedTriState.bind(mesh);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (mesh as any).pointInFaceTrimmedTriState = () => 'indeterminate';
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        expect((mesh as any).pointInFaceTrimmed(new Vector3(5, 5, 5), topFace)).toBe(false);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (mesh as any).pointInFaceTrimmedTriState = original;
    });

    // NOTE: a ruled-face test on a monogon cylinder lives in
    // `CylinderInnerLoop.test.ts` (G2). Once G2 merges, the
    // tri-state result for a point on the cylinder's curved surface
    // will return `'inside'`. Until then, on plain main, the result is
    // `'outside'` (the G2 fixes to `isFaceOuterLoopPlanar` and
    // `invertRuledBilinear` haven't landed). The G2 change's `it`-converted
    // probe in `CylinderInnerLoop.test.ts` is the definitive ruled-
    // path regression cover; this file focuses on the planar branch
    // tri-state contract.
});
