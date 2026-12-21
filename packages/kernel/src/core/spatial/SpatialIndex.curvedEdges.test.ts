/**
 * A curved edge is in the spatial index where its curve runs.
 *
 * Every site that inserts an edge item hands the index the edge's two
 * ends, and the index walked the straight line between them. A circle
 * (one vertex) sat in one cell; a wide arc, a Bezier and a window's sill
 * sat along their chords. The snap broadphase and every point query read
 * that index, so beside the curve and away from those cells the edge was
 * not there: on a radius-5 circle the on-edge snap was offered only near
 * its vertex, and on a radius-20 arc nowhere at all (the snaps are pinned
 * beside the host's snapping).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Matrix4, Vector3 } from '../math/linear';
import { SpatialIndex } from './SpatialIndex';
import { HalfEdgeMesh, type HalfEdge } from '../half-edge/HalfEdgeMesh';
import type { ArcCurve } from '../half-edge/EdgeCurve';
import { tessellateHalfEdge } from '../half-edge/EdgeTessellation';
import { loadHostPatchImpl } from '../half-edge/HostPatchCore';
import { BEZIER_KINDS, FRAMES, WALL_FRAMES, arch } from '../half-edge/CurvedEdgeChord.testutil';
import { rewriteEdgeCurve } from '../half-edge/EdgeCurveCopy';

beforeAll(async () => { await loadHostPatchImpl(); });

const has = (mesh: HalfEdgeMesh, p: Vector3, he: HalfEdge, radius = 0.01) =>
    mesh.spatialIndex.query(p, radius).some((i) => i.type === 'edge' && (i.id === he.id || i.id === he.twin!.id));

function semicircle(R: number, M = new Matrix4()): { mesh: HalfEdgeMesh; he: HalfEdge; at: (deg: number) => Vector3 } {
    const mesh = new HalfEdgeMesh();
    const P = (x: number, y: number) => new Vector3(x, y, 0).applyMatrix4(M);
    const dir = (x: number, y: number, z: number) => new Vector3(x, y, z).transformDirection(M);
    const arc: ArcCurve = {
        type: 'arc', center: P(0, 0), normal: dir(0, 0, 1), refAxis: dir(1, 0, 0),
        radius: R, startAngle: 0, sweepAngle: Math.PI,
    };
    const he = mesh.makeArcEdge(mesh.addVertex(P(R, 0)), mesh.addVertex(P(-R, 0)), arc, true);
    return { mesh, he, at: (deg) => P(R * Math.cos(deg * Math.PI / 180), R * Math.sin(deg * Math.PI / 180)) };
}

describe('SpatialIndex — an edge item with a shape', () => {
    it('is rasterized along the path and into the extra cells, and removed from all of them', () => {
        const index = new SpatialIndex(1);
        const path = [new Vector3(0, 0, 0), new Vector3(0, 10, 0), new Vector3(10, 10, 0)];
        index.edgeShape = (id) => (id === 'bent' ? { path, also: [new Vector3(20.5, 20.5, 0)] } : null);
        const item = (id: string) => ({ id, type: 'edge' as const, position: path[0], start: path[0], end: path[2] });
        index.insert(item('bent'));
        index.insert(item('straight'));
        const at = (x: number, y: number) => index.query(new Vector3(x, y, 0), 0.01).map((i) => i.id).sort();
        // On the path's corner, well off the chord.
        expect(at(0.5, 9.5)).toEqual(['bent']);
        expect(at(5.5, 10.5)).toEqual(['bent']);
        // On the chord: the straight item only (the bent one does not pass there).
        expect(at(5.5, 5.5)).toEqual(['straight']);
        expect(at(20.5, 20.5)).toEqual(['bent']);
        index.remove('bent');
        expect(at(0.5, 9.5)).toEqual([]);
        expect(at(20.5, 20.5)).toEqual([]);
        expect(at(5.5, 5.5)).toEqual(['straight']);
    });

    it('with no resolver walks the chord, as before', () => {
        const index = new SpatialIndex(1);
        const a = new Vector3(0, 0, 0), b = new Vector3(10, 10, 0);
        index.insert({ id: 'e', type: 'edge', position: a, start: a, end: b });
        expect(index.query(new Vector3(5.5, 5.5, 0), 0.01)).toHaveLength(1);
        expect(index.query(new Vector3(0.5, 9.5, 0), 0.01)).toHaveLength(0);
    });
});

describe('HalfEdgeMesh — curved edges are indexed along their curve', () => {
    for (const [frame, M] of FRAMES) {
        it(`a semicircle of radius 20 (${frame})`, () => {
            const { mesh, he, at } = semicircle(20, M);
            for (const deg of [10, 45, 90, 135, 170]) expect(has(mesh, at(deg), he)).toBe(true);
            // …and where its center snap is asked for.
            expect(has(mesh, at(0).clone().add(at(180)).multiplyScalar(0.5), he)).toBe(true);
        });

        it(`a circle of radius 20: one vertex, found all the way round (${frame})`, () => {
            const mesh = new HalfEdgeMesh();
            const center = new Vector3(3, -2, 1).applyMatrix4(M);
            const { edge } = mesh.makeCircleEdge(center, 20, new Vector3(0, 0, 1).transformDirection(M));
            const ring = tessellateHalfEdge(edge);
            expect(ring.length).toBeGreaterThan(32);
            for (let i = 0; i < ring.length; i += 7) expect(has(mesh, ring[i], edge, 0.05)).toBe(true);
        });

        for (const kind of BEZIER_KINDS) {
            it(`${kind} (${frame})`, () => {
                const f = arch(kind, M);
                for (const t of [0.2, 0.5, 0.8]) expect(has(f.mesh, f.at(t), f.he)).toBe(true);
            });

            it(`${kind}: both pieces after a split (${frame})`, () => {
                const f = arch(kind, M);
                f.mesh.splitEdge(f.he, f.at(0.5));
                const pieces = [...f.mesh.halfEdges.values()];
                for (const t of [0.25, 0.75]) {
                    expect(pieces.some((h) => has(f.mesh, f.at(t), h))).toBe(true);
                }
            });
        }
    }

    for (const [frame, make] of WALL_FRAMES) {
        it(`a window sill is re-indexed on its wall when the drawn line becomes a trim (${frame})`, () => {
            const { wall, sill } = make();
            const pts = tessellateHalfEdge(sill, undefined, wall.mesh);
            for (const i of [3, 8, 12]) expect(has(wall.mesh, pts[i], sill)).toBe(true);
        });
    }

    it('survives save and load, and a move of the edge\'s vertices', () => {
        const { mesh, he, at } = semicircle(20);
        const loaded = new HalfEdgeMesh();
        loaded.fromJSON(mesh.toJSON());
        const again = loaded.halfEdges.get(he.id)!;
        expect(has(loaded, at(90), again)).toBe(true);

        // Move the arc 50 up, as the gizmo does: vertices, curve, then the index.
        const shift = new Vector3(0, 0, 50);
        for (const v of mesh.vertices.values()) {
            v.position.add(shift);
            mesh.spatialIndex.update({ id: v.id, position: v.position, type: 'vertex' });
        }
        rewriteEdgeCurve<ArcCurve>(he, (c) => { c.center.add(shift); });
        for (const h of [he, he.twin!]) {
            const start = h.twin!.vertex.position;
            mesh.spatialIndex.update({ id: h.id, position: start, type: 'edge', start, end: h.vertex.position });
        }
        expect(has(mesh, at(90).add(shift), he)).toBe(true);
        expect(has(mesh, at(90), he)).toBe(false);
    });
});
