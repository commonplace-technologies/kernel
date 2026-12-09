/**
 * Regression: arc-crossing digon (lens) threading must be
 * DETERMINISTIC, independent of entity-id (uuid) entropy.
 *
 * Root cause: `sortEdgesAtVertex` ordered darts around a vertex by the
 * chord to the far endpoint. A line + arc sharing BOTH endpoints (a
 * lens / digon) therefore had identical chord angles and tied in the
 * angular sort; the rotational order of that parallel pair was then
 * decided by uuid-seeded rotation-start / insertion order. The unlucky
 * order produced a non-closing vertex rotation, which the bounded
 * walkers masked, leaving half-edges in the digon's face loop at
 * `face = null` ~31% of the time.
 *
 * Fix: order darts by their OUTGOING TANGENT at the vertex
 * (`HalfEdgeMesh.outgoingEdgeDirection`) — for a straight edge the
 * tangent equals the chord (planar fans unchanged); for an arc it
 * leaves the vertex at the curve's local bearing, breaking the lens
 * tie. The rotation system (Edmonds) is then geometrically well-defined
 * and id-independent.
 *
 * The construction below uses REAL `uuidv4()` ids. Pre-fix this failed
 * with overwhelming probability across N trials; post-fix it must be
 * 0/N.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { arcFromThreePoints } from '../math/ArcMath';
import { validateMesh } from './MeshValidator';

describe('arc-crossing digon threading is uuid-order independent', () => {
    it('an arc crossing a line builds a valid lens on every trial', () => {
        const N = 400;
        let corruptions = 0;
        let firstErr: string[] | null = null;

        for (let i = 0; i < N; i++) {
            const mesh = new HalfEdgeMesh();
            // Existing horizontal wire edge.
            const lA = mesh.addVertex(new Vector3(-2, 0.5, 0));
            const lB = mesh.addVertex(new Vector3(2, 0.5, 0));
            mesh.makeFaceEdge(lA, lB);
            // New upper-semicircle arc crossing the line at (±0.866, 0.5).
            const arc = arcFromThreePoints(
                new Vector3(-1, 0, 0),
                new Vector3(0, 1, 0),
                new Vector3(1, 0, 0),
            );
            const aA = mesh.addVertex(new Vector3(-1, 0, 0));
            const aB = mesh.addVertex(new Vector3(1, 0, 0));
            const result = mesh.makeArcEdgeWithCrossings(aA, aB, arc, true);

            const errs = validateMesh(mesh);
            const bad =
                result.length !== 3 ||
                mesh.vertices.size !== 6 ||
                mesh.halfEdges.size !== 12 ||
                mesh.faces.size !== 1 ||
                errs.length > 0;
            if (bad) {
                corruptions++;
                if (!firstErr) firstErr = errs.slice(0, 2);
            }
        }

        // The whole point: zero id-order-dependent corruptions.
        expect({ corruptions, firstErr }).toEqual({ corruptions: 0, firstErr: null });
    });

    it('two arcs whose circles cross at 2 points build a valid lens on every trial', () => {
        // Arc-arc lens: BOTH digon darts are arcs. Beyond the chord-tie
        // (fixed by tangent-based ordering), this also exercises the
        // digon-2-cycle-survives-subsequent-resort guarantee (the
        // sub-arc build-order fix in makeArcEdgeWithCrossings).
        const N = 300;
        let corruptions = 0;
        let firstErr: string[] | null = null;

        for (let i = 0; i < N; i++) {
            const mesh = new HalfEdgeMesh();
            // Arc A — upper semicircle of the unit circle at the origin.
            const arcA = arcFromThreePoints(
                new Vector3(-1, 0, 0),
                new Vector3(0, 1, 0),
                new Vector3(1, 0, 0),
            );
            mesh.makeArcEdgeWithCrossings(
                mesh.addVertex(new Vector3(-1, 0, 0)),
                mesh.addVertex(new Vector3(1, 0, 0)),
                arcA,
                true,
            );
            // Arc B — lower semicircle of the unit circle at (0, 1.5, 0);
            // the two circles cross at (±0.661, 0.75, 0).
            const arcB = arcFromThreePoints(
                new Vector3(-1, 1.5, 0),
                new Vector3(0, 0.5, 0),
                new Vector3(1, 1.5, 0),
            );
            mesh.makeArcEdgeWithCrossings(
                mesh.addVertex(new Vector3(-1, 1.5, 0)),
                mesh.addVertex(new Vector3(1, 1.5, 0)),
                arcB,
                true,
            );

            const errs = validateMesh(mesh);
            const lens = [...mesh.faces.values()][0];
            const outerLoop = lens ? mesh.getFaceHalfEdges(lens, 'outer') : [];
            const bad =
                mesh.vertices.size !== 6 ||
                mesh.halfEdges.size !== 12 ||
                mesh.faces.size !== 1 ||
                outerLoop.length !== 2 || // lens is a digon — exactly 2 boundary darts
                errs.length > 0;
            if (bad) {
                corruptions++;
                if (!firstErr) firstErr = errs.slice(0, 2);
            }
        }

        expect({ corruptions, firstErr }).toEqual({ corruptions: 0, firstErr: null });
    });
});
