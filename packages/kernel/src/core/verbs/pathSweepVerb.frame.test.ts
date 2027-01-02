/**
 * A sweep's frame where the default used to lose it.
 *
 * - Along an upright half circle the default (fixed-up) frame broke where
 *   the path points straight down, and the sweep came out a flat plate,
 *   volume 64 times too small, with no notice (#1789). With no frame asked,
 *   an arc the fixed-up frame cannot carry takes the least turn, as an
 *   ellipse or Bézier already did.
 * - A bend between two lines of less than about 0.08° was not read as a
 *   corner: the profile stayed square to the line before it, and a closed
 *   path's frame did not come back, so the sweep fell to the faceted
 *   route, 40% short (#1791). Every bend between lines is a corner now.
 *
 * The references are area times length (Pappus's centroid theorem): the
 * profile's centroid runs along the path.
 */
import { describe, expect, it } from 'vitest';
import { Model, draw, erase, loadKernel, query, saveModel, sweep, validate } from '../../kernel/core';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { findSolidShells } from '../half-edge/DisjointShells';

type Position = 'center' | 'keep';

async function solidOf(model: Model): Promise<{ volume: number; solids: number; problems: number }> {
    const mesh = new HalfEdgeMesh();
    mesh.fromJSON(saveModel(model).mesh as Parameters<HalfEdgeMesh['fromJSON']>[0]);
    return { volume: query(model).massProperties().volume, solids: findSolidShells(mesh).solids.length, problems: (await validate(model)).problems.length };
}

describe('a sweep along an upright arc (#1789)', () => {
    it.each<[string, [number, number, number], number, Position]>([
        ['a half circle, centered', [0, 0, 2], Math.PI, 'center'],
        ['a half circle, kept where drawn', [0, 0, 2], Math.PI, 'keep'],
    ])('%s is the profile carried round it', async (_name, bulge, turn, position) => {
        await loadKernel();
        const model = new Model();
        const profile = await draw.rectangle(model, { corners: [[1.8, -0.2, 0], [2.2, -0.2, 0], [2.2, 0.2, 0], [1.8, 0.2, 0]] });
        const arch = await draw.arcTwoPoint(model, { start: [2, 0, 0], end: [-2, 0, 0], bulge });
        if (!profile.ok || !arch.ok) throw new Error('not drawn');
        const r = await sweep(model, { profileFaceId: profile.created.faces[0], pathEdgeIds: arch.created.halfEdges }, { position });
        expect(r.ok).toBe(true);
        const s = await solidOf(model);
        expect(s.problems).toBe(0);
        expect(s.solids).toBe(1);
        expect(s.volume).toBeCloseTo(0.16 * 2 * turn, 4);
    }, 120_000);
});

describe('a sweep along lines with a slight bend (#1791)', () => {
    /** A 1 × 1 profile round a closed path of five lines, one bending by `bend` / 10 rad. */
    async function ring(bend: number, position: Position) {
        await loadKernel();
        const model = new Model();
        const profile = await draw.line(model, { points: [[3, 0, 0], [3, 1, 0], [3, 1, 1], [3, 0, 1]], closed: true });
        const path = await draw.line(model, { points: [[0, 0, 5], [10, -bend / 2, 5], [20, 0, 5], [20, 15, 5], [0, 15, 5]], closed: true });
        if (!profile.ok || !path.ok) throw new Error('not drawn');
        await erase(model, { entityIds: path.created.faces });
        const r = await sweep(model, { profileFaceId: profile.created.faces[0], pathEdgeIds: path.value.halfEdgeIds }, { position });
        return { ok: r.ok, ...(r.ok ? await solidOf(model) : { volume: NaN, solids: 0, problems: 0 }) };
    }
    const length = (bend: number) => 2 * Math.hypot(10, bend / 2) + 15 + 20 + 15;

    it.each([0.1, 0.01, 0.001])('a ring bending by %f / 10 rad, centered, is the profile carried round it', async (bend) => {
        const r = await ring(bend, 'center');
        expect(r.ok).toBe(true);
        expect(r.problems).toBe(0);
        expect(r.solids).toBe(1);
        expect(r.volume).toBeCloseTo(length(bend), 3);
    }, 120_000);

    it('the same ring kept where drawn is swept, not refused', async () => {
        const slight = await ring(0.01, 'keep');
        const clear = await ring(0.1, 'keep');
        expect(slight.ok && clear.ok).toBe(true);
        expect(slight.problems).toBe(0);
        expect(slight.solids).toBe(1);
        // Kept 3 off the path, the profile sweeps a ring a little short of
        // the path's length; a slighter bend changes it by little.
        expect(Math.abs(slight.volume - clear.volume)).toBeLessThan(0.2);
    }, 120_000);

    it.each<Position>(['center', 'keep'])('an open path bending by 0.06°: the end cap is square to the last line (%s)', async (position) => {
        await loadKernel();
        const model = new Model();
        const profile = await draw.line(model, { points: [[3, 0, 0], [3, 1, 0], [3, 1, 1], [3, 0, 1]], closed: true });
        const path = await draw.line(model, { points: [[3, 0, 5], [13, 0, 5], [23, 0.01, 5]] });
        if (!profile.ok || !path.ok) throw new Error('not drawn');
        const r = await sweep(model, { profileFaceId: profile.created.faces[0], pathEdgeIds: path.created.halfEdges }, { position });
        expect(r.ok).toBe(true);
        const mesh = new HalfEdgeMesh();
        mesh.fromJSON(saveModel(model).mesh as Parameters<HalfEdgeMesh['fromJSON']>[0]);
        const last = [...mesh.vertices.values()].map((v) => v.position).filter((p) => p.x > 22.9);
        expect(last.length).toBe(4);
        const along = { x: 10, y: 0.01 };
        const n = Math.hypot(along.x, along.y);
        for (const p of last) expect(Math.abs(((p.x - last[0].x) * along.x + (p.y - last[0].y) * along.y) / n)).toBeLessThan(1e-9);
    }, 120_000);
});
