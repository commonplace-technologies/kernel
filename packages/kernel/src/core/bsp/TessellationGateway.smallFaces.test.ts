/**
 * The BSP tessellation of small parts. Two causes left a soup open at
 * DeepCAD's scale 1 (a part about 0.1 across), so every Boolean on it was
 * refused `numerical-failure`:
 *
 *  - a flat face skipped as having no area by a floor in model units
 *    (`|n|² < 1e-12`: a box 1e-4 across had no faces at all);
 *  - a flat cap carried as a `trimmed-rail` region of a rail pair that
 *    folds over itself (a D-shaped profile ruled from its line to an arc of
 *    more than a quarter turn), triangulated on that pair's own grid, which
 *    reads one point of the line at two places: a gap along the line.
 */
import { Vector3 } from '../math/linear';
import { describe, expect, it } from 'vitest';

import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { computeSignedVolume } from '../half-edge/MeshValidator';
import type { BspPolygon } from './BspTree';
import { meshDifference } from './MeshBoolean';
import fixture from './TessellationGateway.flatTrimmedRail.fixture.json';
import { tessellateMeshForBsp } from './TessellationGateway';

/** Directed polygon edges with no reverse: 0 for a closed soup. */
function openEdges(polys: readonly BspPolygon[]): number {
    const key = (v: Vector3) => `${v.x}|${v.y}|${v.z}`;
    const edges = new Set<string>();
    for (const p of polys) for (let i = 0; i < p.vertices.length; i++) edges.add(`${key(p.vertices[i])}>${key(p.vertices[(i + 1) % p.vertices.length])}`);
    let open = 0;
    for (const e of edges) { const [a, b] = e.split('>'); if (!edges.has(`${b}>${a}`)) open++; }
    return open;
}

const box = (lo: number, hi: number) => {
    const m = new HalfEdgeMesh();
    addCuboidShell(m, { min: new Vector3(lo, lo, lo), max: new Vector3(hi, hi, hi) });
    return m;
};

describe('BSP tessellation of small parts', () => {
    it.each([1, 1e-3, 1e-4])('a box %s across keeps its faces, and a cut goes through', (s) => {
        expect(tessellateMeshForBsp(box(0, s), 'A')).toHaveLength(12);
        const r = meshDifference(box(0, s), box(s / 2, 2 * s));
        expect(r.ok).toBe(true);
        if (r.ok) expect(computeSignedVolume(r.mesh) / s ** 3).toBeCloseTo(0.875, 9);
    });

    it('a flat cap on a folded rail pair tessellates closed', () => {
        const solid = new HalfEdgeMesh();
        solid.fromJSON(fixture.solid as never);
        expect([...solid.faces.values()].filter((f) => f.surface.kind === 'trimmed-rail')).toHaveLength(3);
        expect(openEdges(tessellateMeshForBsp(solid, 'A'))).toBe(0);
    });
});
