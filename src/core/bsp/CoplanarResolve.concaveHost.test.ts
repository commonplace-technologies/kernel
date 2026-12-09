/**
 * The windowpane must not engage on a
 * concave host. `tryResolveHoledHost` replaced a coplanar group's output
 * with four trapezoids spanning the host's convex HULL: on a U-shaped
 * host face that filled the U's notch. The hull now has to be the host
 * (and the hole) itself, as `convexExtentHull` already requires: the
 * fragments must cover the hull's area.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { buildBspTree, type BspPolygon } from './BspTree';
import type { PolygonVerdict } from './Classify';
import { resolveCoplanarOnFragments, type SidedOnVerdict } from './CoplanarResolve';
import { tessellateMeshForBsp } from './TessellationGateway';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { buildPrism, FRAMES, U_FOOTPRINT } from '../half-edge/ConcavePrismFixtures.testutil';
import '../half-edge/CurvedSurfaceBuilders';

/** A square in z = `z` as two triangles, facing +z (`up`) or −z. */
function square(x0: number, x1: number, y0: number, y1: number, z: number, up: boolean, faceId: string, meshId: string): BspPolygon[] {
    const p = (x: number, y: number) => new Vector3(x, y, z);
    const [a, b, c, d] = [p(x0, y0), p(x1, y0), p(x1, y1), p(x0, y1)];
    const normal = new Vector3(0, 0, up ? 1 : -1);
    const sourceFace = { meshId, faceId, sourceKind: 'planar' as const };
    return up
        ? [{ vertices: [a, b, c], normal, sourceFace }, { vertices: [a, c, d], normal, sourceFace }]
        : [{ vertices: [a, c, b], normal, sourceFace }, { vertices: [a, d, c], normal, sourceFace }];
}

/** An `'on'` verdict: the two faces are opposed, so each lies against the other's plane's normal. */
function on(polygon: BspPolygon, side: 'A' | 'B'): SidedOnVerdict {
    const verdict: Extract<PolygonVerdict, { kind: 'on' }> = { kind: 'on', polygon, onFront: false };
    return { side, verdict };
}

/** Area of a planar polygon in z, by the shoelace formula. */
function areaZ(p: BspPolygon): number {
    let twice = 0;
    const v = p.vertices;
    for (let i = 0; i < v.length; i++) {
        const a = v[i], b = v[(i + 1) % v.length];
        twice += a.x * b.y - b.x * a.y;
    }
    return Math.abs(twice) / 2;
}

describe('CoplanarResolve: a concave host is not windowpaned over its hull', () => {
    it('a block on the base of a U keeps the U notch open (union)', () => {
        // A: the U prism (footprint area 7, hull 3 × 3), its top at z = 1,
        // as three rectangles that carry none of the hole's corners.
        const treeA = buildBspTree(tessellateMeshForBsp(buildPrism(U_FOOTPRINT, FRAMES[0]), 'A'))!;
        const block = new HalfEdgeMesh();
        addCuboidShell(block, { min: new Vector3(0.2, 0.2, 1), max: new Vector3(0.8, 0.8, 1.5) });
        const treeB = buildBspTree(tessellateMeshForBsp(block, 'B'))!;
        const host = [
            ...square(0, 1, 0, 3, 1, true, 'A-top', 'A'),
            ...square(1, 2, 0, 1, 1, true, 'A-top', 'A'),
            ...square(2, 3, 0, 3, 1, true, 'A-top', 'A'),
        ];
        // B's floor, sitting on A's top: the shared square dissolves.
        const hole = square(0.2, 0.8, 0.2, 0.8, 1, false, 'B-floor', 'B');
        const kept = resolveCoplanarOnFragments(
            [...host.map((p) => on(p, 'A')), ...hole.map((p) => on(p, 'B'))], treeA, treeB, 'union',
        );
        const area = kept.reduce((s, p) => s + areaZ(p), 0);
        // The U's top less the block's footprint; the notch (area 2) stays open.
        expect(area).toBeCloseTo(7 - 0.36, 9);
        // Nothing kept lies over the notch, x ∈ (1, 2), y ∈ (1, 3).
        const overNotch = kept.some((p) => {
            const c = p.vertices.reduce((s, v) => s.add(v), new Vector3()).divideScalar(p.vertices.length);
            return c.x > 1 && c.x < 2 && c.y > 1 && c.y < 3;
        });
        expect(overNotch).toBe(false);
    });
});
