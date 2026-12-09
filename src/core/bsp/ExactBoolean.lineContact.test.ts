/**
 * A solid touching the inside of the other's face along a line, from one
 * side (`ImprintLineContact`): a quarter cylinder lying in a box, its flat
 * wall up to the box's top. The imprint used to leave the line on the top
 * face as a loose wire and refuse (`imprint:invalid`); the BSP fallback's
 * union then changed with the operand order (fuzz hunt 4293349a53).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { draw, meshVerbContext } from '../../kernel';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { computeSignedVolume } from '../half-edge/MeshValidator';
import { loadExactBooleanEngine, meshDifference, meshIntersection, meshUnion } from './MeshBoolean';

type P3 = [number, number, number];

async function box(): Promise<HalfEdgeMesh> {
    const m = new HalfEdgeMesh();
    const r = await draw.cuboid(meshVerbContext(m), { base: { shape: 'rectangle', corners: [[0, 0, 1], [1.5, 0, 1], [1.5, 1.5, 1], [0, 1.5, 1]] }, height: 0.5 });
    expect(r.ok).toBe(true);
    return m;
}

/** A quarter of a cylinder of radius 0.5 about the y axis through (0.5, ·, 1), from y = 0.5 to 1: its flat wall x = 0.5 reaches the box's top. */
async function quarterCylinder(): Promise<HalfEdgeMesh> {
    const m = new HalfEdgeMesh();
    const center: P3 = [0.5, 0.5, 1];
    const r = await draw.cuboid(meshVerbContext(m), { base: { shape: 'sector', center, rim: [0.5, 0.5, 1.5], normal: [0, 1, 0], sweep: Math.PI / 2 }, height: 0.5 });
    expect(r.ok).toBe(true);
    return m;
}

const OPTS = { exactFirst: true, refitCurvedFaces: true } as const;

describe('a solid touching a face along a line inside it', () => {
    beforeAll(async () => { await loadExactBooleanEngine(); });

    it('unites and intersects exactly, in either order', async () => {
        const [a, b] = [await box(), await quarterCylinder()];
        const quarter = computeSignedVolume(b);
        for (const [x, y] of [[a, b], [b, a]]) {
            const u = meshUnion(x, y, OPTS);
            expect(u.ok && u.engine?.used).toBe('exact');
            if (u.ok) expect(computeSignedVolume(u.mesh)).toBeCloseTo(1.125, 9);
            const i = meshIntersection(x, y, OPTS);
            expect(i.ok && i.engine?.used).toBe('exact');
            if (i.ok) expect(computeSignedVolume(i.mesh)).toBeCloseTo(quarter, 9);
        }
    });

    it('hands the cut that keeps surface on both sides of the line to the fallback, as before', async () => {
        const [a, b] = [await box(), await quarterCylinder()];
        const d = meshDifference(a, b, OPTS);
        if (d.ok) expect(d.engine?.exactRefusal).toBe('sew:line-contact');
        else expect(d.reason).toBe('non-manifold-result');
    });
});
