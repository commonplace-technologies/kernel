/**
 * The weld a Boolean takes for its operands is read from a size that a
 * rigid motion does not change ({@link rigidSpan}). It was read from the
 * diagonal of the operands' axis-aligned box, which grows by up to √3 as
 * they turn, so the same pair welded an edge in one frame and kept it in
 * another (OCCT bopcut ZE7–ZF1 under the rigid-motion check; a faceted
 * 183-face operand of the frame hunt, 6.4e-6 against 6e-6).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Matrix4, Quaternion, Vector3 } from 'three';
import './CurvedSurfaceBuilders';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import { rigidSpan, withOperandWeld } from './BooleanScale';
import { toleranceContext } from '../ToleranceContext';
import { bakeRigidTransform } from '../scene/bakeRigidTransform';
import { loadKernel } from '../kernelLoad';

beforeAll(async () => {
    await loadKernel();
}, 120_000);

function slab(): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    addCuboidShell(m, { min: new Vector3(0, 0, 0), max: new Vector3(3, 0.2, 0.05) });
    return m;
}

function turned(m: HalfEdgeMesh, axis: Vector3, angle: number, shift: Vector3): HalfEdgeMesh {
    const q = new Quaternion().setFromAxisAngle(axis.clone().normalize(), angle);
    bakeRigidTransform(m, new Matrix4().compose(shift, q, new Vector3(1, 1, 1)));
    return m;
}

const weldOf = (m: HalfEdgeMesh): number => withOperandWeld([m], () => toleranceContext.linear);

describe('the operand weld under a rigid motion', () => {
    const motions: Array<[string, Vector3, number, Vector3]> = [
        ['a quarter turn about z', new Vector3(0, 0, 1), Math.PI / 4, new Vector3(0, 0, 0)],
        ['an oblique turn and a far shift', new Vector3(1, 2, 3), 1.1, new Vector3(40, -25, 7)],
    ];
    for (const [name, axis, angle, shift] of motions) {
        it(`is the same after ${name}`, () => {
            const at = weldOf(slab());
            const moved = weldOf(turned(slab(), axis, angle, shift));
            expect(Math.abs(moved - at)).toBeLessThan(1e-12 * at);
            expect(Math.abs(rigidSpan([turned(slab(), axis, angle, shift)]) - rigidSpan([slab()]))).toBeLessThan(1e-12);
        });
    }

    it('equals the box diagonal for a box in its own frame', () => {
        expect(rigidSpan([slab()])).toBeCloseTo(Math.sqrt(3 * 3 + 0.2 * 0.2 + 0.05 * 0.05), 12);
    });
});
