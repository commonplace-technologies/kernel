/**
 * Regression tests for every kernel op that creates a new
 * face must insert it into `mesh.spatialIndex`, and every op that
 * removes a face must evict its entry.
 *
 * Before the fix, operations such as `extrudeFace`, `loftBetweenEdges`,
 * `offsetFace`, and the `KEF` Euler operator produced valid topology
 * but did not touch the spatial index. The result was correct-looking
 * geometry that picking / raycasting couldn't find — callers worked
 * around it by manually reindexing every face after a mutating op.
 *
 * These tests assert the spatial-index invariant directly:
 *   - after any face-creating op, every new face is present in the
 *     index as a `type: 'face'` entry;
 *   - after any face-removing op, removed face IDs are absent.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type Vertex } from './HalfEdgeMesh';
import type { ArcCurve } from './EdgeCurve';
import { KEF } from './EulerOperators';
import { mergeTrianglePair } from './MergeTrianglePair';
import { validateMesh } from './MeshValidator';

/**
 * Assert a face is currently present in the spatial index at its
 * registered centroid. The probe is the vertex average of the face's
 * outer loop, which is within one fixture extent (~4 units) of any
 * reasonable centroid choice — a radius of 20 safely covers vertex-
 * average, ruled midpoint, or arc-center placements for every fixture
 * here. Radius stays small enough to keep the O(r^3) grid scan fast.
 */
function assertFaceIndexed(mesh: HalfEdgeMesh, face: Face): void {
    const verts = mesh.getFaceVertices(face);
    const probe = new Vector3();
    if (verts.length > 0) {
        for (const v of verts) probe.add(v.position);
        probe.divideScalar(verts.length);
    }
    const hits = mesh.spatialIndex.query(probe, 20);
    const faceHit = hits.find(h => h.id === face.id && h.type === 'face');
    if (!faceHit) {
        throw new Error(
            `face ${face.id} missing from spatial index ` +
            `(probe=${probe.toArray()})`
        );
    }
}

/**
 * Assert no spatial-index entry exists for the given face id. The grid
 * is probed with a moderate radius around the origin — every fixture
 * here is built inside a 4 × 4 × 4 envelope, and the default cell size
 * is 1 unit, so a radius of 20 covers every reachable cell without the
 * O(r^3) explosion a "big number" would cause.
 */
function assertFaceNotIndexed(mesh: HalfEdgeMesh, faceId: string): void {
    const hits = mesh.spatialIndex.query(new Vector3(), 20);
    const faceHit = hits.find(h => h.id === faceId && h.type === 'face');
    if (faceHit) {
        throw new Error(
            `face ${faceId} should have been evicted from spatial index ` +
            `but still sits at ${faceHit.position.toArray()}`
        );
    }
}

// --- Test fixtures ---------------------------------------------------------

/** Unit square in the z=0 plane. */
function makeUnitQuad(): { mesh: HalfEdgeMesh; face: Face } {
    const mesh = new HalfEdgeMesh();
    const v0 = mesh.addVertex(new Vector3(0, 0, 0));
    const { vertex: v1 } = mesh.makeEdgeVertex(v0, new Vector3(1, 0, 0));
    const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(1, 1, 0));
    const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(0, 1, 0));
    mesh.makeFaceEdge(v3, v0);
    const face = [...mesh.faces.values()][0];
    return { mesh, face };
}

/**
 * Half-disk digon face: chord along the x axis from (-1,0,0) to (1,0,0)
 * and an upper-semicircle arc through (0,1,0). Used as the base for the
 * arc-rail extrusion that originally motivated an earlier change.
 */
function makeHalfDiskDigon(): { mesh: HalfEdgeMesh; face: Face } {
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

// --- Tests ------------------------------------------------------------------

describe('HalfEdgeMesh — spatial-index invariants on topology ops', () => {
    it('extrudeFace: all new top + side faces are indexed', () => {
        const { mesh, face } = makeUnitQuad();
        const baseId = face.id;

        mesh.extrudeFace(face, 1.0);

        // Base face is consumed; 1 top + 4 side faces created.
        expect(mesh.faces.size).toBe(5);
        assertFaceNotIndexed(mesh, baseId);
        for (const f of mesh.faces.values()) assertFaceIndexed(mesh, f);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('extrudeFace with arc rails: half-disk extrusion indexes the curved side face', () => {
        // The original motivating case. A half-disk digon
        // extruded up by 2 produces a ruled side face with arc rails;
        // its centroid sits at S(0.5, 0.5) = (0, 1, 1) — on the top of
        // the arc, not on the chord plane.
        const { mesh, face } = makeHalfDiskDigon();
        mesh.extrudeFace(face, 2.0);

        for (const f of mesh.faces.values()) assertFaceIndexed(mesh, f);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('extrudeFaceApexCollapse: bottom + N triangular sides are indexed', () => {
        // scale === 0 triggers the apex-collapse path: the base face is
        // reused as a reversed bottom cap, and N triangular side faces
        // are created.
        const { mesh, face } = makeUnitQuad();
        const baseId = face.id;
        const out: { apexVertex?: Vertex } = {};
        mesh.extrudeFace(face, 1.0, out, 0);

        // Base face persists (reused as bottom cap); 4 triangular sides.
        expect(mesh.faces.size).toBe(5);
        expect(mesh.faces.has(baseId)).toBe(true);
        for (const f of mesh.faces.values()) assertFaceIndexed(mesh, f);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('loftBetweenEdges: the new lofted face is indexed', () => {
        // Build two parallel boundary edges (wire edges, no face on
        // either side) and loft between them.
        const mesh = new HalfEdgeMesh();
        const a0 = mesh.addVertex(new Vector3(0, 0, 0));
        const { edge: aEdge } = mesh.makeEdgeVertex(a0, new Vector3(1, 0, 0));
        // B runs against A, so the loft is a quad, not a bow tie (rule 8g).
        const b0 = mesh.addVertex(new Vector3(1, 0, 1));
        const { edge: bEdge } = mesh.makeEdgeVertex(b0, new Vector3(0, 0, 1));

        // Pick rail half-edges whose current face is null (boundary).
        const railA = aEdge.face === null ? aEdge : aEdge.twin!;
        const railB = bEdge.face === null ? bEdge : bEdge.twin!;

        const loftFace = mesh.loftBetweenEdges(railA, railB);
        expect(loftFace).not.toBeNull();
        assertFaceIndexed(mesh, loftFace!);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('offsetFace: inner face + all side frame faces are indexed', () => {
        const { mesh, face } = makeUnitQuad();
        const baseId = face.id;

        const result = mesh.offsetFace(face, 0.2);
        expect(result).not.toBeNull();
        // Base face consumed; 1 inner face + 4 side frame faces.
        expect(mesh.faces.size).toBe(5);
        assertFaceNotIndexed(mesh, baseId);
        for (const f of mesh.faces.values()) assertFaceIndexed(mesh, f);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('makeFaceEdge closing a loop: new face is indexed (regression guard)', () => {
        // detectFace has indexed its new faces for a long time; this
        // test locks it as part of the contract so a refactor
        // can't silently regress.
        const mesh = new HalfEdgeMesh();
        const v0 = mesh.addVertex(new Vector3(0, 0, 0));
        const { vertex: v1 } = mesh.makeEdgeVertex(v0, new Vector3(1, 0, 0));
        const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(1, 1, 0));
        const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(0, 1, 0));
        mesh.makeFaceEdge(v3, v0);

        expect(mesh.faces.size).toBe(1);
        const face = [...mesh.faces.values()][0];
        assertFaceIndexed(mesh, face);
    });

    it('splitFace (via makeFaceEdge on a common face): both resulting faces are indexed', () => {
        const { mesh, face } = makeUnitQuad();
        const baseId = face.id;

        // Split the quad along a diagonal.
        const verts = mesh.getFaceVertices(face);
        mesh.makeFaceEdge(verts[0], verts[2]);

        // Both halves should be indexed. The original face survives
        // (splitFace reassigns one loop to the existing face and
        // creates a new face for the other).
        expect(mesh.faces.size).toBe(2);
        expect(mesh.faces.has(baseId)).toBe(true);
        for (const f of mesh.faces.values()) assertFaceIndexed(mesh, f);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('mergeTrianglePair: dying face is evicted, surviving face reindexed', () => {
        // Build a quad, split diagonally → two triangles. Merge the
        // shared diagonal edge back into a quad. The killed face must
        // be evicted from the spatial index; the surviving face's
        // centroid has moved (from one triangle's centroid to the
        // merged quad's) so it must be reindexed.
        const { mesh, face } = makeUnitQuad();
        const verts = mesh.getFaceVertices(face);
        mesh.makeFaceEdge(verts[0], verts[2]);
        expect(mesh.faces.size).toBe(2);
        const triA = [...mesh.faces.values()][0];
        const triB = [...mesh.faces.values()][1];

        // Find the shared diagonal half-edge.
        let sharedEdgeId: string | null = null;
        for (const he of mesh.halfEdges.values()) {
            if (!he.twin) continue;
            if (he.face === triA && he.twin.face === triB) {
                sharedEdgeId = he.id;
                break;
            }
            if (he.face === triB && he.twin.face === triA) {
                sharedEdgeId = he.id;
                break;
            }
        }
        expect(sharedEdgeId).not.toBeNull();

        const result = mergeTrianglePair(mesh, sharedEdgeId!);
        expect(result).not.toBeNull();

        // One face merged away; its id must be gone from the index.
        const dyingId = (result!.mergedFace === triA) ? triB.id : triA.id;
        expect(mesh.faces.size).toBe(1);
        assertFaceNotIndexed(mesh, dyingId);
        assertFaceIndexed(mesh, result!.mergedFace);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('KEF directly: dying face is evicted, surviving face reindexed', () => {
        // Exercise KEF standalone (without the triangle-pair
        // precondition that `mergeTrianglePair` enforces) by
        // building a quad, splitting it diagonally into two triangles,
        // then dissolving the diagonal via KEF directly.
        const { mesh, face } = makeUnitQuad();
        const verts = mesh.getFaceVertices(face);
        mesh.makeFaceEdge(verts[0], verts[2]);
        expect(mesh.faces.size).toBe(2);

        // Find the diagonal half-edge (shared between the two triangles).
        const faces = [...mesh.faces.values()];
        let sharedEdgeId: string | null = null;
        for (const he of mesh.halfEdges.values()) {
            if (!he.twin) continue;
            if (!he.face || !he.twin.face) continue;
            if (he.face === faces[0] && he.twin.face === faces[1]) {
                sharedEdgeId = he.id;
                break;
            }
            if (he.face === faces[1] && he.twin.face === faces[0]) {
                sharedEdgeId = he.id;
                break;
            }
        }
        expect(sharedEdgeId).not.toBeNull();

        const heBefore = mesh.halfEdges.get(sharedEdgeId!)!;
        const survivingId = heBefore.face!.id;
        const dyingFaceId = heBefore.twin!.face!.id;

        KEF(mesh, sharedEdgeId!);

        expect(mesh.faces.size).toBe(1);
        assertFaceNotIndexed(mesh, dyingFaceId);
        const surviving = mesh.faces.get(survivingId);
        expect(surviving).toBeDefined();
        assertFaceIndexed(mesh, surviving!);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('punchHole: does not alter the enclosing face index entry (outer-loop-only centroid)', () => {
        // punchHole attaches an inner ring to an existing face; the
        // face's outer loop is unchanged so its indexed centroid stays
        // put. This test locks the invariant that punching a hole does
        // not silently evict or dislocate the face from the index.
        const mesh = new HalfEdgeMesh();
        // Build an outer quad...
        const a0 = mesh.addVertex(new Vector3(0, 0, 0));
        const { vertex: a1 } = mesh.makeEdgeVertex(a0, new Vector3(4, 0, 0));
        const { vertex: a2 } = mesh.makeEdgeVertex(a1, new Vector3(4, 4, 0));
        const { vertex: a3 } = mesh.makeEdgeVertex(a2, new Vector3(0, 4, 0));
        mesh.makeFaceEdge(a3, a0);
        // ...and a disjoint inner quad inside it.
        const b0 = mesh.addVertex(new Vector3(1, 1, 0));
        const { vertex: b1 } = mesh.makeEdgeVertex(b0, new Vector3(3, 1, 0));
        const { vertex: b2 } = mesh.makeEdgeVertex(b1, new Vector3(3, 3, 0));
        const { vertex: b3 } = mesh.makeEdgeVertex(b2, new Vector3(1, 3, 0));
        mesh.makeFaceEdge(b3, b0);

        // Find the outer face (4 corners at 4-unit extent) and the
        // inner face (4 corners inside).
        let outerFace: Face | null = null;
        let innerFace: Face | null = null;
        for (const f of mesh.faces.values()) {
            const vs = mesh.getFaceVertices(f);
            const maxX = Math.max(...vs.map(v => v.position.x));
            if (maxX >= 3.5) outerFace = f;
            else innerFace = f;
        }
        if (!outerFace || !innerFace) {
            throw new Error('test setup: could not classify inner/outer faces');
        }

        // Before punch: both indexed.
        assertFaceIndexed(mesh, outerFace);
        assertFaceIndexed(mesh, innerFace);
        const outerIdBefore = outerFace.id;

        // Punch the inner loop's twin into the outer face (inner loops
        // wind opposite to outer). The inner quad's boundary has
        // face=innerFace; the twins have face=null (boundary). After
        // punching, the twins belong to outerFace as an inner ring.
        const innerStart: Vertex = b0;
        const heFromB0 = innerStart.halfEdge;
        if (!heFromB0 || !heFromB0.twin) throw new Error('setup');
        // Walk to find the half-edge on the inner face.
        let innerLoopHE = heFromB0;
        if (innerLoopHE.face !== innerFace) innerLoopHE = innerLoopHE.twin!;
        const twinStart = innerLoopHE.twin!;
        mesh.punchHole(outerFace, twinStart);

        // Outer face is still indexed under the same id.
        expect(mesh.faces.has(outerIdBefore)).toBe(true);
        assertFaceIndexed(mesh, outerFace);
    });

    it('extrudeFace then raycast: the spatial index returns the top face centroid', () => {
        // End-to-end picking smoke test: after an extrude, a raycast
        // that traverses the top face's grid cell must return a hit
        // for that face. Before the fix, the top face had no spatial-
        // index entry so the raycast would miss it entirely.
        const { mesh, face } = makeUnitQuad();
        mesh.extrudeFace(face, 1.0);

        let topFace: Face | null = null;
        for (const f of mesh.faces.values()) {
            const vs = mesh.getFaceVertices(f);
            if (vs.every(v => Math.abs(v.position.z - 1) < 1e-9)) {
                topFace = f;
                break;
            }
        }
        if (!topFace) throw new Error('top face not found');

        // Raycast downward through the top face centroid. Use a
        // finite `far` — `Infinity` blows up the DDA walker's step
        // budget.
        const hits = mesh.spatialIndex.raycast(
            new Vector3(0.5, 0.5, 5),
            new Vector3(0, 0, -1),
            0,
            10,
        );
        const hasTopFace = hits.some(h => h.id === topFace!.id && h.type === 'face');
        expect(hasTopFace).toBe(true);
    });
});
