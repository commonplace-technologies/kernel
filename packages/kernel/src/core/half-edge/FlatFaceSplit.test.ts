/**
 * Plan 080 P8: a flat face split along a line or an arc through its
 * plane's arrangement gives what the split by region gives
 * (`HalfEdgeMesh.splitFace`): the same pieces, the same one keeping the
 * face's id, and each outline from the same start.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { loadKernel } from '../kernelLoad';
import { Vector3 } from '../math/linear';
import { setEngineTally } from '../arrangement/EngineTally';
import { HalfEdgeMesh, type Face, type HalfEdge, type Vertex } from './HalfEdgeMesh';
import { LINE_CURVE, type ArcCurve, type EdgeCurve } from './EdgeCurve';
import { splitFaceAlong } from './FlatFaceSplit';
import { validateMesh } from './MeshValidator';
import { isDetachedWire } from './VertexRing';

beforeAll(async () => { await loadKernel(); }, 30000);
afterEach(() => setEngineTally(null));

type P = readonly [number, number];
const OUTLINE: P[] = [[0, 0], [6, 0], [6, 4], [3, 4], [3, 6], [0, 6]];
const HOLE: P[] = [[1, 1], [2, 1], [2, 2], [1, 2]];
/** A plane that is not a coordinate plane. */
const N = new Vector3(1, 2, 3).normalize();
const U = new Vector3(2, -1, 0).normalize();
const V = N.clone().cross(U);
const at = ([x, y]: P) => new Vector3(5, -2, 1).addScaledVector(U, x).addScaledVector(V, y);

/** An L-shaped sheet with a square hole. */
function sheet(): { mesh: HalfEdgeMesh; face: Face; v: (p: P) => Vertex } {
    const mesh = new HalfEdgeMesh();
    const ring = (ps: readonly P[]) => {
        const vs = ps.map((p) => mesh.addVertex(at(p)));
        vs.forEach((a, i) => mesh.makeFaceEdge(a, vs[(i + 1) % vs.length]));
    };
    ring(OUTLINE);
    ring(HOLE);
    const face = [...mesh.faces.values()].find((f) => f.innerLoops.length === 1)!;
    return { mesh, face, v: (p) => mesh.findVertexAt(at(p), 1e-6)! };
}

/** Each face as its loops of corners, the outline from its start, the kept face first. */
function facesOf(mesh: HalfEdgeMesh, kept: Face): string[] {
    const index = new Map([...mesh.vertices.values()].map((x, i) => [x, i]));
    const read = (f: Face) => {
        const holes = f.innerLoops.map((_, k) => {
            const ids = mesh.getFaceVertices(f, k).map((x) => index.get(x)!);
            const s = ids.indexOf(Math.min(...ids));
            return [...ids.slice(s), ...ids.slice(0, s)].join(' ');
        }).sort();
        return [mesh.getFaceVertices(f, 'outer').map((x) => index.get(x)!).join(' '), ...holes].join(' / ');
    };
    const rest = [...mesh.faces.values()].filter((f) => f !== kept).map(read).sort();
    return [mesh.faces.get(kept.id) === kept ? read(kept) : 'gone', ...rest];
}

/** The arc from `a` to `b` about a center `bulge` chord lengths to the chord's left. */
function arc(a: P, b: P, bulge: number): ArcCurve {
    const d: P = [b[0] - a[0], b[1] - a[1]];
    const center = at([(a[0] + b[0]) / 2 - d[1] * bulge, (a[1] + b[1]) / 2 + d[0] * bulge]);
    const from = at(a).sub(center);
    const to = at(b).sub(center);
    const sweepAngle = Math.atan2(from.clone().cross(to).dot(N), from.dot(to));
    return { type: 'arc', center, normal: N.clone(), radius: from.length(), startAngle: 0, sweepAngle, refAxis: from.normalize() };
}

describe('a flat face split through its plane', () => {
    const cases: [string, P, P, EdgeCurve][] = [
        ['across the face', [6, 0], [3, 4], LINE_CURVE],
        ['the other way', [3, 4], [6, 0], LINE_CURVE],
        ['beside the hole, which goes with its piece', [0, 6], [3, 4], LINE_CURVE],
        ['from the outline to the hole, a wire', [0, 0], [1, 1], LINE_CURVE],
        ['along an arc', [6, 0], [3, 4], arc([6, 0], [3, 4], 1)],
        ['along an arc bulging the other way', [6, 0], [3, 4], arc([6, 0], [3, 4], -1)],
        ['along an arc beside an edge', [6, 0], [6, 4], arc([6, 0], [6, 4], -1)],
    ];
    it.each(cases)('%s: as the split by region', (_name, a, b, curve) => {
        const one = sheet();
        const events: string[] = [];
        setEngineTally((e) => events.push(e));
        const h: HalfEdge = splitFaceAlong(one.mesh, one.face, one.v(a), one.v(b), curve);
        setEngineTally(null);
        expect(events).toContain('split:arrangement');
        expect(h.twin!.vertex).toBe(one.v(a));
        expect(h.vertex).toBe(one.v(b));
        expect(validateMesh(one.mesh)).toEqual([]);
        const two = sheet();
        two.mesh.splitFace(two.face, two.v(a), two.v(b), curve);
        expect(facesOf(one.mesh, one.face)).toEqual(facesOf(two.mesh, two.face));
    });

    it('two lines from the outline to the hole divide the face at the second', () => {
        const run = (split: (m: HalfEdgeMesh, f: Face, a: Vertex, b: Vertex) => HalfEdge) => {
            const { mesh, face, v } = sheet();
            const first = split(mesh, face, v([0, 0]), v([1, 1]));
            expect(isDetachedWire(first)).toBe(true);
            split(mesh, face, v([0, 6]), v([1, 2]));
            expect(validateMesh(mesh)).toEqual([]);
            return facesOf(mesh, face);
        };
        const plane = run(splitFaceAlong);
        expect(plane).toHaveLength(3); // the pane in the hole, and the two parts
        expect(plane).toEqual(run((m, f, a, b) => m.splitFace(f, a, b)));
    });
});
