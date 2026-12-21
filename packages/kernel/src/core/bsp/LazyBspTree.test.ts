/**
 * The Boolean's lazy BSP tree with its memory savings (`LazyBspTree.ts`):
 * a reader inside the reach box is told what the tree without them tells
 * it, a packed on-plane bin answers as its polygons do, and a read past
 * the reach throws.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { placed, sphere, torus } from '../half-edge/RevolvedSolids.testutil';
import { buildBspTree, classifyPointAgainstBspTree, type BspNode, type BspPolygon } from './BspTree';
import { classifyPolygonsAgainstBspTree, type PolygonVerdict } from './Classify';
import { lazyBspTree, reachBoxOf } from './LazyBspTree';
import { tessellateMeshForBsp } from './TessellationGateway';

const box = (min: Vector3, max: Vector3): BspPolygon[] => {
    const m = new HalfEdgeMesh();
    addCuboidShell(m, { min, max });
    return tessellateMeshForBsp(m, 'B');
};

const samePoint = (p: Vector3, q: Vector3) => p.x === q.x && p.y === q.y && p.z === q.z;
const sameVerdicts = (a: PolygonVerdict[], b: PolygonVerdict[]) =>
    a.length === b.length && a.every((v, i) => v.kind === b[i].kind
        && v.polygon.vertices.length === b[i].polygon.vertices.length
        && v.polygon.vertices.every((p, k) => samePoint(p, b[i].polygon.vertices[k])));

const centroid = (p: BspPolygon) => p.vertices.reduce((s, v) => s.add(v), new Vector3()).divideScalar(p.vertices.length);

describe('lazyBspTree with a reach box', () => {
    for (const [name, make] of [
        ['a sphere', () => sphere(1)],
        ['a sphere far from the origin', () => placed(sphere(0.3), { translate: new Vector3(1e3, -2e3, 5e2) })],
        ['a torus', () => torus(2, 0.5)],
    ] as const) {
        it(`classifies a small box's polygons and points as the whole tree does, for ${name}`, () => {
            const polysA = tessellateMeshForBsp(make(), 'A');
            const lo = new Vector3(), hi = new Vector3();
            for (const p of polysA) for (const v of p.vertices) { lo.min(v); hi.max(v); }
            // A box a fifth of the solid's size, off its center: most of the tree is out of its reach.
            const size = hi.clone().sub(lo);
            const min = lo.clone().add(size.clone().multiplyScalar(0.55));
            const polysB = box(min, min.clone().add(size.clone().multiplyScalar(0.2)));

            const full = lazyBspTree(polysA)!;
            const reached = lazyBspTree(polysA, reachBoxOf(polysB))!;
            expect(sameVerdicts(classifyPolygonsAgainstBspTree(polysB, reached), classifyPolygonsAgainstBspTree(polysB, full))).toBe(true);
            for (const p of polysB) {
                for (const q of [centroid(p), ...p.vertices]) {
                    expect(classifyPointAgainstBspTree(q, reached)).toBe(classifyPointAgainstBspTree(q, full));
                }
            }
        });
    }

    it('throws when read past its reach, rather than read a child it did not keep', () => {
        const polysA = tessellateMeshForBsp(sphere(1), 'A');
        const far = box(new Vector3(5, 5, 5), new Vector3(6, 6, 6));
        const reached = lazyBspTree(polysA, reachBoxOf(far))!;
        expect(() => {
            for (const p of tessellateMeshForBsp(sphere(1), 'B')) classifyPointAgainstBspTree(centroid(p), reached);
        }).toThrow(/reach/);
    });
});

describe('lazyBspTree on-plane bins', () => {
    /** A flat 6×6 grid of triangles on z = 0 under a cap: the root's bin holds 72 triangles. */
    const gridSoup = (): BspPolygon[] => {
        const n = new Vector3(0, 0, -1);
        const out: BspPolygon[] = [];
        for (let i = 0; i < 6; i++) {
            for (let j = 0; j < 6; j++) {
                const a = new Vector3(i, j, 0), b = new Vector3(i + 1, j, 0), c = new Vector3(i + 1, j + 1, 0), d = new Vector3(i, j + 1, 0);
                out.push({ vertices: [a, c, b], normal: n }, { vertices: [a, d, c], normal: n });
            }
        }
        out.push({ vertices: [new Vector3(0, 0, 1), new Vector3(6, 0, 1), new Vector3(0, 6, 1)], normal: new Vector3(0, 0, 1) });
        return out;
    };

    it('keeps a large bin packed and gives back the same polygons and the same on-plane answers', () => {
        const polys = gridSoup();
        const eager = buildBspTree(polys) as BspNode;
        const lazy = lazyBspTree(polys)!;
        expect(eager.polygons.length).toBe(72);
        const got = lazy.polygons;
        expect(got.length).toBe(72);
        got.forEach((p, i) => {
            expect(p.normal).toBe(eager.polygons[i].normal);
            p.vertices.forEach((v, k) => expect(samePoint(v, eager.polygons[i].vertices[k])).toBe(true));
        });
        expect(lazy.onPlaneContains).toBeDefined();
        for (const q of [new Vector3(0.5, 0.25, 0), new Vector3(6, 6, 0), new Vector3(3, 3, 0), new Vector3(-0.1, 2, 0), new Vector3(7, 1, 0)]) {
            expect(classifyPointAgainstBspTree(q, lazy)).toBe(classifyPointAgainstBspTree(q, eager));
        }
        expect(classifyPointAgainstBspTree(new Vector3(3, 3, 0), lazy)).toBe('on');
    });
});
