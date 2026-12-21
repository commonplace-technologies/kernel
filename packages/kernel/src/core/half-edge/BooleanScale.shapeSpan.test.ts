/**
 * The size the imprint's band, the classifier's cap and the grouping's
 * reach are read from ({@link shapeSpan}): the same in every frame, and
 * covering a curved face's bulge past its corners. They were read from
 * the diagonal of the faces' axis-aligned bounds, which grows by up to √3
 * as the operands turn (the tolerance review of 2026-12-16).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Matrix4, Quaternion, Vector3 } from 'three';
import './CurvedSurfaceBuilders';
import '../arrangement/ArrangementFaceSync';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import { rigidSpan, shapeSpan } from './BooleanScale';
import { bakeRigidTransform } from '../scene/bakeRigidTransform';
import { loadKernel } from '../kernelLoad';
import { draw, meshVerbContext, offset } from '../kernelApi';

beforeAll(async () => {
    await loadKernel();
}, 120_000);

function slab(): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    addCuboidShell(m, { min: new Vector3(0, 0, 0), max: new Vector3(3, 0.2, 0.05) });
    return m;
}

/** A cylinder of radius 2 and height 0.5 raised from a drawn circle: its corners lie on its seam. */
async function cylinder(): Promise<HalfEdgeMesh> {
    const mesh = new HalfEdgeMesh();
    const ctx = meshVerbContext(mesh);
    expect((await draw.circle(ctx, { center: [0, 0, 0], radius: 2, normal: [0, 0, 1] })).ok).toBe(true);
    const disc = [...mesh.faces.values()][0];
    expect((await offset(ctx, { mode: 'push', faceIds: [disc.id], distance: 0.5 })).ok).toBe(true);
    return mesh;
}

function turned(m: HalfEdgeMesh, axis: Vector3, angle: number, shift: Vector3): HalfEdgeMesh {
    const q = new Quaternion().setFromAxisAngle(axis.clone().normalize(), angle);
    bakeRigidTransform(m, new Matrix4().compose(shift, q, new Vector3(1, 1, 1)));
    return m;
}

describe('shapeSpan', () => {
    it('is a box\'s diagonal for a box', () => {
        expect(shapeSpan([slab()])).toBeCloseTo(rigidSpan([slab()]), 12);
    });

    it('covers a cylinder whose corners are all on its seam', async () => {
        const c = await cylinder();
        expect(rigidSpan([c])).toBeLessThan(1);
        // The cylinder's own diameter across its rims is sqrt(4² + 0.5²).
        expect(shapeSpan([c])).toBeGreaterThanOrEqual(Math.hypot(4, 0.5) - 1e-9);
    });

    it('is the same after an oblique turn and a far shift', async () => {
        const at = shapeSpan([await cylinder(), slab()]);
        const moved = shapeSpan([turned(await cylinder(), new Vector3(1, 2, 3), 1.1, new Vector3(40, -25, 7)),
            turned(slab(), new Vector3(1, 2, 3), 1.1, new Vector3(40, -25, 7))]);
        expect(Math.abs(moved - at)).toBeLessThan(1e-9 * at);
    });
});
