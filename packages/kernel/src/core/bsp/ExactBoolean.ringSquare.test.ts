/**
 * A ring's flat face cut by a square that crosses its hole (ABC 00074548,
 * a push's cutter across a washer's bore). The cut joins lines to the
 * hole circle at the square's corners, one corner at a time; once one
 * corner had made its lines boundary, the next corner's rebuild read the
 * ring's outer circle backwards (a whole circle's sense is read off the
 * face's other loops, which the rebuild had rethreaded) and took it for
 * a hole: `imprint:invalid`, an inner loop wound like its outline.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { buildMonogonSolid } from '../half-edge/DevelopedArcTrim.testutil';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { loadHostPatchImpl } from '../half-edge/HostPatchCore';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { loadFaceIntersectionSolver } from '../math/FaceIntersection';
import { exactBoolean } from './ExactBoolean';
import { withOperandWeld } from './BooleanScale';

// ABC 00074548's ring and cutter, scaled by 1/0.0024 about the ring's
// center: two sides of the square cross the hole, two pass beside it.
const R = 2, r = 1.1607, H = 0.316, s0 = -1.0552, s1 = 1.2089;

function ring(): HalfEdgeMesh {
    const outer = buildMonogonSolid({ radius: R, height: H }).mesh;
    const bore = buildMonogonSolid({ center: new Vector3(0, 0, -1), radius: r, height: H + 2 }).mesh;
    const cut = withOperandWeld([outer, bore], () => exactBoolean(outer, bore, 'difference'));
    if (cut.kind !== 'exact') throw new Error(`ring: ${cut.reason} ${cut.message}`);
    return cut.mesh;
}

/** The area of the square [s0, s1]² outside the disc of radius r: the disc there less the two caps past x = s0 and y = s0 (s1 > r, −s0 < r). */
function squareLessDisc(): number {
    const d = -s0;
    const cap = r * r * Math.acos(d / r) - d * Math.sqrt(r * r - d * d);
    // The two caps overlap nowhere: their corner (s0, s0) lies outside the disc.
    return (s1 - s0) ** 2 - (Math.PI * r * r - 2 * cap);
}

describe('a ring cut by a square across its hole (ABC 00074548)', () => {
    beforeAll(async () => {
        await Promise.all([loadDevelopedArcEvaluator(), loadHostPatchImpl(), loadCurveIntersectionSolver(), loadFaceIntersectionSolver()]);
    });

    it('cuts the corners out exactly, the outer circle still the outline', () => {
        const a = ring();
        const before = computeSignedVolume(a);
        const b = new HalfEdgeMesh();
        addCuboidShell(b, { min: new Vector3(s0, s0, -1), max: new Vector3(s1, s1, H + 1) });
        const res = withOperandWeld([a, b], () => exactBoolean(a, b, 'difference'));
        if (res.kind !== 'exact') throw new Error(`${res.stage}:${res.reason} ${res.message}`);
        expect(validateMesh(res.mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(res.volume).toBeCloseTo(before - squareLessDisc() * H, 9);
    });
});
