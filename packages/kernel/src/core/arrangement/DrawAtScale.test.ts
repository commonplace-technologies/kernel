/**
 * A straight draw on one panel of a façade costs what the panel holds,
 * not what the model holds (counts, not wall-clock, as the other count
 * gates; `npm run bench:draw` times it on models of 10,000 and 50,000
 * faces). Three reads a draw makes, each of which once walked every face
 * of the model:
 *
 * - whether both ends lie on one face off the plane (`bothOnFaceOffPlane`)
 *   asks the face-box index (`FaceBoxIndex.ts`), not every face's box;
 * - the plane's reach (`verticesNearDrawLocal`) reads the spatial index's
 *   ids without making an item of each, and is not read again while the
 *   mesh stands still;
 * - a legacy draw's foreign-loop check (`ForeignLoopMembers.ts`) walks
 *   the faces the segment touched.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Vertex } from '../half-edge/HalfEdgeMesh';
import { meshGLToHalfEdge } from '../half-edge/MeshGLConverter';
import { meshVerbContext } from '../commands/MeshHistory';
import { drawPolyline } from '../verbs/lineVerb';
import { activeMesh } from '../verbs/VerbCore';
import { foreignLoopWalkCount } from '../half-edge/ForeignLoopMembers';
import { verticesNearBox } from '../half-edge/LocalReach';
import { verticesNearDrawRemembered } from './NearDraw';
import { buildPlaneFrame, planeDistance } from './PlanarClusters';

vi.mock('../half-edge/FacePrefilter', async (importOriginal) => {
    const mod = await importOriginal<typeof import('../half-edge/FacePrefilter')>();
    return { ...mod, faceMayContainPoint: vi.fn(mod.faceMayContainPoint) };
});
import { faceMayContainPoint } from '../half-edge/FacePrefilter';

vi.setConfig({ testTimeout: 120_000 });

type V3 = [number, number, number];

/**
 * `count` wall panels in one plane (y = 0), side by side in rows, each a
 * slab 0.25 thick with a 2 × 2 grid of windows through it (22 faces).
 */
function facade(count: number): HalfEdgeMesh {
    const pos: number[] = [];
    const tris: number[] = [];
    const index = new Map<string, number>();
    const vertex = (key: string, p: V3): number => {
        let i = index.get(key);
        if (i === undefined) { i = pos.length / 3; pos.push(...p); index.set(key, i); }
        return i;
    };
    const quad = (a: number, b: number, c: number, d: number, out: V3): void => {
        const P = (i: number): V3 => [pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]];
        const [pa, pb, pc] = [P(a), P(b), P(c)];
        const u = [pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]], v = [pc[0] - pa[0], pc[1] - pa[1], pc[2] - pa[2]];
        const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
        if (n[0] * out[0] + n[1] * out[1] + n[2] * out[2] >= 0) tris.push(a, b, c, a, c, d);
        else tris.push(a, d, c, a, c, b);
    };
    const breaks = [0, 0.6, 1.8, 2.4, 3.6, 4.2];
    const size = breaks[breaks.length - 1];
    const cols = Math.ceil(Math.sqrt(count * 2));
    for (let k = 0; k < count; k++) {
        const x0 = (k % cols) * (size + 0.05), z0 = Math.floor(k / cols) * (size + 0.05);
        const vx = (i: number, j: number, c: 0 | 1) => vertex(`${k}:${i}:${j}:${c}`, [x0 + breaks[i], c * 0.25, z0 + breaks[j]]);
        const last = breaks.length - 1;
        for (let i = 0; i < last; i++) for (let j = 0; j < last; j++) {
            if (i % 2 === 1 && j % 2 === 1) {
                quad(vx(i, j, 0), vx(i + 1, j, 0), vx(i + 1, j, 1), vx(i, j, 1), [0, 0, 1]);
                quad(vx(i, j + 1, 0), vx(i + 1, j + 1, 0), vx(i + 1, j + 1, 1), vx(i, j + 1, 1), [0, 0, -1]);
                quad(vx(i, j, 0), vx(i, j + 1, 0), vx(i, j + 1, 1), vx(i, j, 1), [1, 0, 0]);
                quad(vx(i + 1, j, 0), vx(i + 1, j + 1, 0), vx(i + 1, j + 1, 1), vx(i + 1, j, 1), [-1, 0, 0]);
                continue;
            }
            quad(vx(i, j, 0), vx(i + 1, j, 0), vx(i + 1, j + 1, 0), vx(i, j + 1, 0), [0, -1, 0]);
            quad(vx(i, j, 1), vx(i + 1, j, 1), vx(i + 1, j + 1, 1), vx(i, j + 1, 1), [0, 1, 0]);
        }
        for (let i = 0; i < last; i++) {
            quad(vx(i, 0, 0), vx(i + 1, 0, 0), vx(i + 1, 0, 1), vx(i, 0, 1), [0, 0, -1]);
            quad(vx(i, last, 0), vx(i + 1, last, 0), vx(i + 1, last, 1), vx(i, last, 1), [0, 0, 1]);
        }
        for (let j = 0; j < last; j++) {
            quad(vx(0, j, 0), vx(0, j + 1, 0), vx(0, j + 1, 1), vx(0, j, 1), [-1, 0, 0]);
            quad(vx(last, j, 0), vx(last, j + 1, 0), vx(last, j + 1, 1), vx(last, j, 1), [1, 0, 0]);
        }
    }
    return meshGLToHalfEdge({ numProp: 3, vertProperties: new Float64Array(pos), triVerts: new Uint32Array(tris) }, { mergeCoplanar: true });
}

/** A closed 0.3 square in the lower left margin of panel `k`'s front face (y = 0). */
function square(k: number, count: number, off = 0.1): [number, number, number][] {
    const cols = Math.ceil(Math.sqrt(count * 2));
    const x0 = (k % cols) * 4.25 + off, z0 = Math.floor(k / cols) * 4.25 + off;
    return [[x0, 0, z0], [x0 + 0.3, 0, z0], [x0 + 0.3, 0, z0 + 0.3], [x0, 0, z0 + 0.3]];
}

const PANELS = 40;
const containmentTests = () => (faceMayContainPoint as unknown as ReturnType<typeof vi.fn>).mock.calls.length;

describe('a straight draw on a façade reads the panel, not the model', () => {
    beforeEach(() => { (faceMayContainPoint as unknown as ReturnType<typeof vi.fn>).mockClear(); });

    it('tests a few faces\' boxes, and walks the loops of a few, per rectangle', async () => {
        const ctx = meshVerbContext(facade(PANELS));
        const mesh = activeMesh(ctx);
        // The first draw builds the face-box index and the kept loop walks.
        expect((await drawPolyline(ctx, { points: square(0, PANELS), closed: true })).ok).toBe(true);
        const faces = mesh.faces.size;
        expect(faces).toBeGreaterThan(PANELS * 20);

        (faceMayContainPoint as unknown as ReturnType<typeof vi.fn>).mockClear();
        const walksBefore = foreignLoopWalkCount(mesh);
        const r = await drawPolyline(ctx, { points: square(PANELS >> 1, PANELS), closed: true });
        expect(r.ok).toBe(true);
        expect(r.created.faces.length).toBeGreaterThan(0);
        // Before: every face's box, each time a segment was ranked in a
        // plane (5,293 tests on these 881 faces); now a few dozen at most.
        expect(containmentTests()).toBeLessThan(faces / 4);
        // Before: every face's loops, before and after each segment.
        expect(foreignLoopWalkCount(mesh) - walksBefore).toBeLessThan(faces / 10);
    });

    it('reads the index by id: no item is made for a vertex or an edge it holds', () => {
        const mesh = facade(8);
        const make = vi.spyOn(mesh.spatialIndex.itemSource!, 'make');
        const found = verticesNearBox(mesh, new Vector3(-1, -1, -1), new Vector3(5, 1, 5));
        expect(found?.length).toBeGreaterThan(0);
        expect(make).not.toHaveBeenCalled();
    });

    it("keeps the plane's reach while the mesh stands still, and reads it again after a write", () => {
        const mesh = facade(8);
        const frame = buildPlaneFrame(new Vector3(0, 1, 0), new Vector3(0, 0, 0));
        const tol = 1e-6;
        const onPlane = (v: Vertex) => Math.abs(planeDistance(frame, v.position)) <= tol;
        const ends = [new Vector3(0.1, 0, 0.1), new Vector3(0.4, 0, 0.1)];
        // (The first read of a new mesh settles its index: kept from the second.)
        verticesNearDrawRemembered(mesh, frame, onPlane, ends, tol);
        const first = verticesNearDrawRemembered(mesh, frame, onPlane, ends, tol);
        expect(first?.ids.size).toBeGreaterThan(0);
        expect(verticesNearDrawRemembered(mesh, frame, onPlane, ends, tol)).toBe(first);
        // Another question is read afresh.
        expect(verticesNearDrawRemembered(mesh, frame, onPlane, [ends[0], new Vector3(0.1, 0, 0.4)], tol)).not.toBe(first);
        // A write (a vertex moved, back where it was) drops what was kept.
        const v = [...mesh.vertices.values()][0];
        v.position.x += 1;
        v.position.x -= 1;
        const again = verticesNearDrawRemembered(mesh, frame, onPlane, ends, tol);
        expect(again).not.toBe(first);
        expect(again && [...again.ids].sort()).toEqual(first && [...first.ids].sort());
    });
});
