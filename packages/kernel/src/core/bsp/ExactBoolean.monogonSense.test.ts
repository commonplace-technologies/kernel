/**
 * Whole circles (self-loop edges: the caps of a cylinder or cone) through
 * the exact Boolean. Nothing records which way such an edge is walked:
 * `selfLoopArcForward` reads it off the geometry (each face facing away
 * from the other, unless a hole fixes it), and the validator reads a
 * face's front off the same walk, so a face turned over passes it. The
 * operands are a box, a cylinder and a cone as the STEP reader builds
 * them (one band, two caps, one seam): the shapes of OCCT's
 * `bopcommon_simple/ZF8`, `bopcut_simple/ZD1` and `bopcut_simple/ZF9`
 * (the corpus suite `occt-boolean`). Each once came back from the exact
 * engine with the wrong volume and no complaint:
 *
 * - a cone through a box's floor: the disc cut round the cone faced into
 *   the solid (2.93 for 6.33);
 * - a cylinder or cone left whole inside the other solid (a void): the
 *   void was counted as material (7.07 for 5.50).
 *
 * The exact engine now winds those circles right, and its validate
 * stage still refuses such a result should one recur: a vector area that
 * is not zero (`validate:turned-over`) or a volume outside the operands'
 * bounds (`validate:volume-bounds`). Both engines must give the closed
 * form here.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { meshFromJSON } from '../half-edge/HalfEdgeMeshIO';
import { computeMassProperties } from '../half-edge/MassProperties';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { loadHostPatchImpl } from '../half-edge/HostPatchCore';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { loadFaceIntersectionSolver } from '../math/FaceIntersection';
import { exactBoolean } from './ExactBoolean';
import { meshDifference, meshIntersection } from './MeshBoolean';
import { volumeOutOfBounds } from './VolumeBounds';

beforeAll(async () => {
    await Promise.all([loadDevelopedArcEvaluator(), loadHostPatchImpl(), loadCurveIntersectionSolver(), loadFaceIntersectionSolver()]);
});

const FIXTURE = JSON.parse(readFileSync(join(__dirname, 'ExactBoolean.monogonSense.fixture.json'), 'utf8')) as
    Record<string, { a: unknown; b: unknown }>;
const operands = (name: string) => {
    const a = new HalfEdgeMesh(), b = new HalfEdgeMesh();
    meshFromJSON(a, FIXTURE[name].a);
    meshFromJSON(b, FIXTURE[name].b);
    return { a, b };
};

const CASES = [
    // A 4 cube; a cone of radii 1 and 0.5, height 5, from z = −1: the frustum of radii 0.9 and 0.5 inside.
    { name: 'coneThroughBoxTop', op: 'intersection', volume: (Math.PI * 4 / 3) * (0.81 + 0.45 + 0.25) },
    // Radius 1 height 2, less radius 0.5 height 1 inside it.
    { name: 'cylinderVoidInCylinder', op: 'difference', volume: 2 * Math.PI - Math.PI / 4 },
    // A 4 cube, less a cone of radii 1 and 0.5, height 2, inside it.
    { name: 'coneVoidInBox', op: 'difference', volume: 64 - (Math.PI * 2 / 3) * (1 + 0.5 + 0.25) },
] as const;

describe('whole circles through the exact Boolean', () => {
    for (const c of CASES) {
        it(`${c.name}: the exact engine and the BSP engine's re-fit both give the closed form`, () => {
            const { a, b } = operands(c.name);
            const r = exactBoolean(a, b, c.op);
            expect(r.kind === 'refused' ? `${r.stage}:${r.reason}` : 'exact').toBe('exact');
            if (r.kind !== 'refused') expect(computeMassProperties(r.mesh).volume!).toBeCloseTo(c.volume, 9);
            const bsp = (c.op === 'difference' ? meshDifference : meshIntersection)(a, b, { refitCurvedFaces: true });
            expect(bsp.ok).toBe(true);
            if (!bsp.ok) return;
            expect(computeMassProperties(bsp.mesh).volume!).toBeCloseTo(c.volume, 9);
        }, 120_000);
    }
});

describe('volumeOutOfBounds', () => {
    it('holds each operation between the bounds its operands set', () => {
        expect(volumeOutOfBounds('union', 6, 1, 6.5)).toBeNull();
        expect(volumeOutOfBounds('union', 6, 1, 5)).not.toBeNull();
        expect(volumeOutOfBounds('intersection', 6, 1, 1)).toBeNull();
        expect(volumeOutOfBounds('intersection', 6, 1, 1.5)).not.toBeNull();
        expect(volumeOutOfBounds('difference', 6, 1, 5.5)).toBeNull();
        // A void counted as material: 6 + 1.
        expect(volumeOutOfBounds('difference', 6, 1, 7)).not.toBeNull();
        expect(volumeOutOfBounds('difference', 6, 1, 4.5)).not.toBeNull();
    });
});
