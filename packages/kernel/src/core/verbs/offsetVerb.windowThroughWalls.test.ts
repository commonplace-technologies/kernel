/**
 * A window pushed through walls raised from a ring around a floor face
 * (#1549, part 1). The walls are an open sheet: no face under them. The
 * pane's push through them was refused `cannot-build`, while the same
 * push on a closed solid builds; it is now tried on the sheet capped, as a
 * `too-far` refusal already was (`OffsetCappedSheet.ts`), and the caps
 * taken out.
 *
 * Ground truth: the pane (1 × 1 at x 2…3, z 1…2) goes; the 0.3 tunnel adds
 * four sides; the inner wall gets the matching hole. The walls stay open
 * only along the outer foot, as before. A door, which reaches the walls'
 * open foot, is still refused: what it needs is part 2 of the issue.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Model, draw, offset, query, validate } from '@commonplace-technologies/kernel';
import { loadKernel } from '../kernelLoad';

beforeAll(async () => { await loadKernel(); });

type P = [number, number, number];

async function wallsOnFloor() {
    const model = new Model();
    const q = query(model);
    await draw.rectangle(model, { corners: [[0, 0, 0], [6, 0, 0], [6, 4, 0], [0, 4, 0]] });
    await draw.rectangle(model, { corners: [[0.3, 0.3, 0], [5.7, 0.3, 0], [5.7, 3.7, 0], [0.3, 3.7, 0]] });
    const ring = q.pickFace([0.1, 0.1, 9], [0, 0, -1])!.faceId;
    expect((await offset(model, { mode: 'push', faceIds: [ring], distance: 3 })).ok).toBe(true);
    return { model, q };
}

/** Edges with one face: the sheet's open boundary. */
function openEdges(q: ReturnType<typeof query>): number {
    return q.edgeIds().filter((id) => q.edge(id)!.faceIds.length === 1).length;
}

async function pushPane(z0: number, z1: number) {
    const { model, q } = await wallsOnFloor();
    const openBefore = openEdges(q);
    const corners: P[] = [[2, 0, z0], [3, 0, z0], [3, 0, z1], [2, 0, z1]];
    await draw.rectangle(model, { corners });
    const eye: P = [2.5, -5, (z0 + z1) / 2];
    const pane = q.pickFace(eye, [0, 1, 0])!.faceId;
    const r = await offset(model, { mode: 'push', faceIds: [pane], distance: -0.3 });
    return { model, q, r, eye, openBefore };
}

describe('a window through walls on a floor (#1549 part 1)', () => {
    it('cuts through: a tunnel of four sides, a hole in the inner wall, the same open foot', async () => {
        const { model, q, r, eye, openBefore } = await pushPane(1, 2);
        expect(r.ok).toBe(true);
        expect(validate(model).problems).toEqual([]);
        expect(q.counts()).toEqual({ faceCount: 14, edgeCount: 36, vertexCount: 24 });
        // Seen through the window: the far wall's inner face, at y 3.7.
        const hit = q.pickFace(eye, [0, 1, 0])!;
        expect(hit.point[1]).toBeCloseTo(3.7, 9);
        // No edge with three faces, and the open boundary is the walls' outer foot as before.
        expect(q.edgeIds().every((id) => q.edge(id)!.faceIds.length <= 2)).toBe(true);
        expect(openEdges(q)).toBe(openBefore);
        // The tunnel's sides: four faces of 1 × 0.3.
        const sides = q.faceIds().filter((id) => Math.abs((q.face(id)!.area ?? 0) - 0.3) < 1e-9);
        expect(sides).toHaveLength(4);
    });

    it('a door, down to the walls\' open foot, is still refused (part 2 of the issue)', async () => {
        const { r } = await pushPane(0, 2);
        expect(r.ok).toBe(false);
        expect(r.error?.code).toBe('cannot-build');
    });
});
