/**
 * The exact Boolean of a counterbored block and a box whose top plane cuts
 * the counterbore's wall right round (NIST FTC 10 AP242-e2: the corpus box
 * subtract, its top face cutting three counterbore walls by full circles).
 *
 * A circle that is a face's whole loop has no ends to say which way its
 * two halves walk it: the sense is read from a hole (`holeAnchoredSense`),
 * from the wall's other rim when that one is a hole, and otherwise from a
 * centroid rule that takes every floor for a cylinder's bottom cap. The
 * counterbore's floor faces UP, against that rule; it read its sense from
 * the hole at the top of the wall. Cutting the wall by a full circle puts
 * a second wall between the floor and that hole, so the floor's rim fell
 * to the centroid rule and walked the wrong way: the floor's outer loop
 * wound like its own hole, and the imprint refused (`invalid`, "innerLoops[0]
 * winding is same-direction as outer"). The sense is now read across the
 * stack of walls (`wallPropagatedSense`).
 *
 * Block 4 × 4 × 2, a counterbore of radius 1 from z = 1 up, a through hole
 * of radius ½; the box, inside the block, covers the counterbore from
 * z = ½ to 1½: its top cuts the counterbore's wall half way up, its bottom
 * the through hole's, and the floor between is inside it. At three sizes.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { validateMesh } from '../half-edge/MeshValidator';
import { buildMonogonSolid } from '../half-edge/DevelopedArcTrim.testutil';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { loadFaceIntersectionSolver } from '../math/FaceIntersection';
import { exactBoolean } from './ExactBoolean';
import { withOperandWeld } from './BooleanScale';

beforeAll(async () => {
    await Promise.all([loadDevelopedArcEvaluator(), loadCurveIntersectionSolver(), loadFaceIntersectionSolver()]);
}, 120_000);

const T = 120_000;

function subtract(a: HalfEdgeMesh, b: HalfEdgeMesh): { mesh: HalfEdgeMesh; volume: number } {
    const res = withOperandWeld([a, b], () => exactBoolean(a, b, 'difference'));
    if (res.kind !== 'exact') throw new Error(`refused at ${res.stage}: ${res.reason} — ${res.message}`);
    expect(validateMesh(res.mesh, '+1', { expectClosed: true })).toEqual([]);
    return { mesh: res.mesh, volume: res.volume };
}

describe('exact Boolean: a box whose top cuts a counterbore wall right round', () => {
    for (const s of [1, 2.5e-3, 40]) {
        it(`scale ${s}`, () => {
            const block = new HalfEdgeMesh();
            addCuboidShell(block, { min: new Vector3(-2 * s, -2 * s, 0), max: new Vector3(2 * s, 2 * s, 2 * s) });
            const bore = buildMonogonSolid({ center: new Vector3(0, 0, s), radius: s, height: 1.5 * s }).mesh;
            const hole = buildMonogonSolid({ center: new Vector3(0, 0, -0.5 * s), radius: 0.5 * s, height: 2 * s }).mesh;
            const bored = subtract(block, bore).mesh;
            const part = subtract(bored, hole).mesh;
            // The floor at z = 1 is a washer facing up.
            const floor = [...part.faces.values()].filter((f) => f.innerLoops.length === 1 && f.outerLoop?.vertex.position.z === s);
            expect(floor).toHaveLength(1);

            const box = new HalfEdgeMesh();
            addCuboidShell(box, { min: new Vector3(-1.5 * s, -1.5 * s, 0.5 * s), max: new Vector3(1.5 * s, 1.5 * s, 1.5 * s) });
            const cut = subtract(part, box);
            // Curve sense: every whole circle, the ring the box's top cut included, stores its direction.
            const unstored = [...cut.mesh.halfEdges.values()].filter((h) => h.twin!.vertex === h.vertex && h.curveForward === undefined);
            expect(unstored.map((h) => h.id)).toEqual([]);

            // What the box takes: its square from z = ½ to 1½ less the
            // through hole (to z = 1) and the counterbore (z = 1 to 1½).
            // Volumes are read on a tessellation of the walls: compared as
            // a fraction of the part's.
            const before = (32 - Math.PI - 0.25 * Math.PI) * s ** 3;
            const taken = (9 - 0.125 * Math.PI - 0.5 * Math.PI) * s ** 3;
            expect(Math.abs(cut.volume / before - (before - taken) / before)).toBeLessThan(1e-3);
        }, T);
    }
});
