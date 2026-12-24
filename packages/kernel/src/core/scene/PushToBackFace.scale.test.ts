/**
 * The two checks a push of a flat face makes before it builds (does it
 * land on the part's back, `partEmptiedByPush`; does it go past it,
 * `pushedPastBack`) read the model's closed shells once between them, and
 * read the outline of a face parallel to the pushed one only when a point
 * of the push's sweep is tested against it, and not at all when the point
 * lies outside the outline's box. On a 10,000-face façade the two checks
 * took about 0.2 s of a push. Counts, not wall-clock.
 */
import { describe, expect, it, vi } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { meshVerbContext } from '../commands/MeshHistory';
import { drawPolyline } from '../verbs/lineVerb';
import { pushFaceVerb } from '../verbs/offsetVerb';

vi.mock('../half-edge/DisjointShells', async (importOriginal) => {
    const mod = await importOriginal<typeof import('../half-edge/DisjointShells')>();
    return { ...mod, findSolidShells: vi.fn(mod.findSolidShells) };
});
import { findSolidShells } from '../half-edge/DisjointShells';

describe('the back checks of a push read the model\'s shells once', () => {
    it('a pocket pushed into one of forty slabs', { timeout: 60_000 }, async () => {
        const m = new HalfEdgeMesh();
        // Forty slabs in a row, their fronts and backs all parallel to the face pushed.
        for (let k = 0; k < 40; k++) addCuboidShell(m, { min: new Vector3(3 * k, 0, 0), max: new Vector3(3 * k + 2, 1, 2) });
        const ctx = meshVerbContext(m);
        const drawn = await drawPolyline(ctx, { points: [[0.5, 0, 0.5], [1.5, 0, 0.5], [1.5, 0, 1.5], [0.5, 0, 1.5]], closed: true });
        expect(drawn.ok).toBe(true);
        if (!drawn.ok) return;
        const calls = vi.mocked(findSolidShells);
        calls.mockClear();
        const r = await pushFaceVerb(ctx, { faceId: drawn.created.faces[0], distance: -0.4 });
        expect(r.ok).toBe(true);
        // Once for both checks (it was once each); nothing else in this push reads them.
        expect(calls).toHaveBeenCalledTimes(1);
    });
});
