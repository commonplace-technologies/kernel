/**
 * `draw.arc` takes two shapes (the owner's words, 31 Dec): through three
 * points, or about a center. `draw.arcTwoPoint` and `draw.arcCenterRadius`
 * are its earlier names and draw the same arcs.
 */
import { describe, expect, it } from 'vitest';
import { meshVerbContext } from './commands/MeshHistory';
import { HalfEdgeMesh } from './half-edge/HalfEdgeMesh';
import { canRun, draw } from './kernelApi';

const corners = (m: HalfEdgeMesh) => [...m.vertices.values()].map((v) => [v.position.x, v.position.y, v.position.z].map((x) => Math.round(x * 1e9) / 1e9 + 0)).sort();

describe('draw.arc, two shapes', () => {
    it('through three points', async () => {
        const m = new HalfEdgeMesh();
        const r = await draw.arc(meshVerbContext(m), { start: [1, 0, 0], through: [Math.SQRT1_2, Math.SQRT1_2, 0], end: [0, 1, 0] });
        expect(r.ok).toBe(true);
        expect(corners(m)).toEqual([[0, 1, 0], [1, 0, 0]]);
    });

    it('about a center draws what draw.arcCenterRadius draws', async () => {
        const operands = { center: [0, 0, 0], start: [1, 0, 0], sweepDegrees: 90 } as const;
        const a = new HalfEdgeMesh();
        const b = new HalfEdgeMesh();
        const ra = await draw.arc(meshVerbContext(a), operands);
        const rb = await draw.arcCenterRadius(meshVerbContext(b), operands);
        expect(ra.ok && rb.ok).toBe(true);
        expect(corners(a)).toEqual(corners(b));
        expect(corners(a)).toEqual([[0, 1, 0], [1, 0, 0]]);
    });

    it('about a center refuses what draw.arcCenterRadius refuses', async () => {
        const r = await draw.arc(meshVerbContext(new HalfEdgeMesh()), { center: [0, 0, 0], start: [0, 0, 0], sweepDegrees: 90 });
        expect(r.ok).toBe(false);
        if (!r.ok) expect(r.error.code).toBe('zero-radius');
    });

    it('neither shape is refused as invalid operands', async () => {
        const r = await draw.arc(meshVerbContext(new HalfEdgeMesh()), { start: [0, 0, 0] });
        expect(r.ok).toBe(false);
        if (!r.ok) expect(r.error.code).toBe('invalid-operands');
        expect((await canRun(meshVerbContext(new HalfEdgeMesh()), 'draw.arc', { center: [0, 0, 0], start: [1, 0, 0], sweepDegrees: 45 })).ok).toBe(true);
    });
});
