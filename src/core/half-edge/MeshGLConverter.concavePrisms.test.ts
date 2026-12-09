/**
 * `halfEdgeToMeshGL` on concave prisms, from every loop start, in three
 * frames. Companion to `MeshGLConverter.concaveFan.test.ts`, which
 * locks the fix on Boolean output; this file locks it on authored solids.
 *
 * A corner fan is the face only when the polygon is star-shaped from the
 * fan's corner. On a U cap (no corner sees the rest) or an L cap started
 * anywhere but its one all-seeing corner, the fan's triangles leave the
 * face and overlap inside it. Such a soup keeps the right signed volume
 * and every directed edge keeps its reverse, so manifold-3d accepts it,
 * and then returns a wrong Boolean with no error: a sealed shell of an L
 * prism came back as one genus-1 shell in a tilted frame (found
 * 2026-10-01).
 *
 * The lock is the soup's unsigned AREA against the solid's closed-form
 * surface area, for every loop start of both caps. Signed volume and
 * watertightness cannot see the defect.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { addCuboidShell, addPolygonPrismShell } from './CuboidBuilder';
import { halfEdgeToMeshGL, type MeshGLSoup } from './MeshGLConverter';
import { differenceOf, expectReadsAsSolid, loadManifoldOracle } from './ManifoldOracle.testutil';
import { loadExactBooleanEngine } from '../bsp/MeshBoolean';
import { computeEulerPoincareCounts, computeSignedVolume, validateMesh } from './MeshValidator';
import {
    FRAMES, L_FOOTPRINT, U_FOOTPRINT, buildPrism, footprintArea, footprintPerimeter,
    type Footprint,
} from './ConcavePrismFixtures.testutil';

beforeAll(async () => {
    await Promise.all([loadManifoldOracle(), loadExactBooleanEngine()]);
}, 30_000);

/** Five-pointed star: ten corners, five reflex, none sees every other. */
const STAR_FOOTPRINT: Footprint = Array.from({ length: 10 }, (_, i) => {
    const r = i % 2 === 0 ? 3 : 1.2;
    const a = (i * Math.PI) / 5;
    return [r * Math.cos(a), r * Math.sin(a)] as const;
});

const SHAPES: readonly { name: string; footprint: Footprint }[] = [
    { name: 'L', footprint: L_FOOTPRINT },
    { name: 'U', footprint: U_FOOTPRINT },
    { name: 'star', footprint: STAR_FOOTPRINT },
];

function point(soup: MeshGLSoup, i: number): Vector3 {
    const p = soup.vertProperties;
    return new Vector3(p[3 * i], p[3 * i + 1], p[3 * i + 2]);
}

/** Sum of the triangles' unsigned areas. */
function soupArea(soup: MeshGLSoup): number {
    let area = 0;
    const t = soup.triVerts;
    for (let i = 0; i < t.length; i += 3) {
        const a = point(soup, t[i]);
        area += point(soup, t[i + 1]).sub(a).cross(point(soup, t[i + 2]).sub(a)).length() / 2;
    }
    return area;
}

/** Directed edges with no reverse partner (counted with multiplicity). */
function openDirectedEdges(triVerts: Uint32Array): number {
    const dir = new Map<string, number>();
    for (let t = 0; t < triVerts.length; t += 3) {
        for (let k = 0; k < 3; k++) {
            const key = `${triVerts[t + k]},${triVerts[t + (k + 1) % 3]}`;
            dir.set(key, (dir.get(key) ?? 0) + 1);
        }
    }
    let open = 0;
    for (const [key, c] of dir) {
        const [a, b] = key.split(',');
        open += Math.max(0, c - (dir.get(`${b},${a}`) ?? 0));
    }
    return open;
}

function capsOf(mesh: HalfEdgeMesh, corners: number): Face[] {
    return [...mesh.faces.values()].filter(f => mesh.getFaceVertices(f, 'outer').length === corners);
}

describe('halfEdgeToMeshGL: concave planar faces', () => {
    for (const { name, footprint } of SHAPES) {
        for (const frame of FRAMES) {
            it(`${name} prism, ${frame.name}: the soup area is the surface area from every loop start`, () => {
                const n = footprint.length;
                const s = frame.scale;
                const expected = (2 * footprintArea(footprint) + footprintPerimeter(footprint)) * s * s;
                const mesh = buildPrism(footprint, frame);
                const caps = capsOf(mesh, n);
                expect(caps).toHaveLength(2);

                // Rotate both caps' loop starts together through all n corners.
                for (let start = 0; start < n; start++) {
                    const soup = halfEdgeToMeshGL(mesh, 1);
                    expect(soup.triVerts.length / 3).toBe(2 * (n - 2) + 2 * n);
                    expect(openDirectedEdges(soup.triVerts)).toBe(0);
                    expect(soupArea(soup) / expected).toBeCloseTo(1, 5);
                    for (const cap of caps) cap.outerLoop = cap.outerLoop!.next;
                }
            });
        }
    }

    it('a convex cap takes n − 2 triangles over its corners', () => {
        const mesh = new HalfEdgeMesh();
        const hexagon = Array.from({ length: 6 }, (_, i) =>
            new Vector3(2 * Math.cos((i * Math.PI) / 3), 2 * Math.sin((i * Math.PI) / 3), 0));
        addPolygonPrismShell(mesh, hexagon, 1);
        const soup = halfEdgeToMeshGL(mesh, 1);
        // Two hexagonal caps of four triangles each, six walls of two (the
        // corner fan this pinned went with the converter's own emission,
        // plan 2026-11-24 T3); no point added.
        expect(soup.triVerts.length / 3).toBe(2 * 4 + 6 * 2);
        expect(soup.vertProperties.length / 3).toBe(12);
        expect(openDirectedEdges(soup.triVerts)).toBe(0);
    });
});

describe('the Boolean difference on a concave host', () => {
    for (const frame of FRAMES) {
        it(`U prism minus a block through one arm, ${frame.name}`, () => {
            const s = frame.scale;
            const host = buildPrism(U_FOOTPRINT, frame);
            // A block across the left arm (x 0..1), y 1.5..2.5, through the
            // full height with clearance. It removes 1 x 1 x 1 of material.
            const cutter = new HalfEdgeMesh();
            addCuboidShell(cutter, {
                min: new Vector3(-0.5 * s, 1.5 * s, -0.5 * s),
                max: new Vector3(1.5 * s, 2.5 * s, 1.5 * s),
            });
            for (const v of cutter.vertices.values()) v.position.applyMatrix4(frame.matrix);

            const result = differenceOf(host, [cutter]);
            expect(validateMesh(result)).toEqual([]);
            const counts = computeEulerPoincareCounts(result);
            // The arm is severed: the tip is a separate block.
            expect({ C: counts.C, G: counts.G }).toEqual({ C: 2, G: 0 });
            expect(computeSignedVolume(result) / (6 * s * s * s)).toBeCloseTo(1, 4);
            // manifold-3d reads the cut's soup as the same two blocks.
            expect(expectReadsAsSolid(result).components).toBe(2);
        });
    }
});
