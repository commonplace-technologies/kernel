/**
 * `validateMesh` rule 17 — loop continuity.
 *
 * ## Why the rule exists
 *
 * Rule 2 walks each face loop and checks that it CLOSES. Closure on
 * its own is a weak invariant: a cycle of the right LENGTH through
 * the wrong half-edges closes exactly as happily as the correct one.
 * The missing half is continuity — `h.next` must START where `h`
 * ENDS (`h.next.twin.vertex === h.vertex`).
 *
 * That gap is where two kernel off-by-ones lived undetected:
 * `offsetFace` (ADR-048 frame inset) and `extrudeFaceApexCollapse`
 * (ADR-002 Level 2b). Both produced meshes with the right V/E/F, the
 * right Euler characteristic, the right bounding box and a clean
 * `validateMesh` — while the app's per-command postcondition gate
 * refused them, because the gate opts into rule 11 (vertex rotation
 * closure) and the rotation walk `h → h.twin → h.twin.next` is the
 * one thing a discontinuous loop breaks.
 *
 * The rule is checked per HALF-EDGE, not per face loop, so it covers
 * the null-face boundary loops too — those are not reachable from
 * `mesh.faces` but carry the rotation just as much.
 *
 * ## What is pinned here
 *
 *  - a clean mesh reports nothing (no false positives on the loops
 *    the kernel actually builds, including boundary loops and a
 *    dangling-wire tip);
 *  - a hand-corrupted `.next` that still CLOSES — the exact shape of
 *    the two off-by-ones — is reported, and is reported by the
 *    default `validateMesh` call with no opts;
 *  - the rule stays quiet where rules 1 and 2 already speak (null
 *    twin, null next), so a broken mesh is not double-reported.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import { validateMesh } from './MeshValidator';

const continuityErrors = (mesh: HalfEdgeMesh): string[] =>
    validateMesh(mesh).filter((e) => e.includes('loop is discontinuous'));

function unitCuboid(): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
    return mesh;
}

describe('validateMesh rule 17 — loop continuity', () => {
    it('is silent on a clean closed shell', () => {
        expect(validateMesh(unitCuboid())).toEqual([]);
    });

    it('is silent on a free sheet with a boundary loop and a dangling wire', () => {
        const mesh = new HalfEdgeMesh();
        const a = mesh.addVertex(new Vector3(0, 0, 0));
        const { vertex: b } = mesh.makeEdgeVertex(a, new Vector3(2, 0, 0));
        const { vertex: c } = mesh.makeEdgeVertex(b, new Vector3(2, 2, 0));
        const { vertex: d } = mesh.makeEdgeVertex(c, new Vector3(0, 2, 0));
        mesh.makeFaceEdge(d, a);
        // A wire spur off a corner: its tip half-edge pair is its own
        // two-cycle, which is continuous.
        mesh.makeEdgeVertex(a, new Vector3(-1, -1, 0));
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('catches a swapped `.next` that still closes — the off-by-one shape', () => {
        const mesh = unitCuboid();
        expect(validateMesh(mesh)).toEqual([]);

        // Take two DISTINCT faces and swap one link in each, so both
        // loops keep their length (and therefore still close) but each
        // now threads a half-edge that starts at the wrong vertex.
        const faces = [...mesh.faces.values()];
        const h1 = faces[0].outerLoop!;
        const h2 = faces[1].outerLoop!;
        const n1 = h1.next!;
        const n2 = h2.next!;
        h1.next = n2; n2.prev = h1;
        h2.next = n1; n1.prev = h2;

        const errors = validateMesh(mesh);
        // Rule 2 is satisfied — the swap preserves both cycle lengths.
        expect(errors.filter((e) => e.includes('loop did not close'))).toEqual([]);
        expect(errors.filter((e) => e.includes('loop broken'))).toEqual([]);
        // Rule 17 is not.
        const discontinuities = errors.filter((e) => e.includes('loop is discontinuous'));
        expect(discontinuities.length).toBeGreaterThanOrEqual(2);
        expect(discontinuities[0]).toMatch(/HalfEdge .*: next .* starts at vertex/);
    });

    it('names the offending half-edge, its successor, and both vertices', () => {
        const mesh = unitCuboid();
        const faces = [...mesh.faces.values()];
        const h = faces[0].outerLoop!;
        const wrong = faces[1].outerLoop!.next!;
        h.next = wrong;

        const [msg] = continuityErrors(mesh);
        expect(msg).toContain(h.id);
        expect(msg).toContain(wrong.id);
        expect(msg).toContain(wrong.twin!.vertex.id);
        expect(msg).toContain(h.vertex.id);
    });

    it('stays quiet where rules 1 and 2 already speak', () => {
        const nullNext = unitCuboid();
        const h = [...nullNext.faces.values()][0].outerLoop!;
        h.next = null;
        expect(continuityErrors(nullNext)).toEqual([]);
        // …but rule 2 does report it, so the mesh is not silently clean.
        expect(validateMesh(nullNext).some((e) => e.includes('loop broken'))).toBe(true);

        const nullTwin = unitCuboid();
        const g = [...nullTwin.faces.values()][0].outerLoop!;
        g.next!.twin = null;
        expect(continuityErrors(nullTwin)).toEqual([]);
        expect(validateMesh(nullTwin).some((e) => e.includes('twin is null'))).toBe(true);
    });
});
