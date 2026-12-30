/**
 * A curved face of an open sheet pushed through the sheet's own faces (ABC
 * 0007-00073035: half the wall of an oval bore, pushed in). A closed solid
 * pushed so is joined with or cut by the volume the face sweeps; the sheet
 * is cut the same way, its open ends capped for the cut and opened again.
 * The bore here is an oval tube, its outline two cubic Bézier curves that
 * meet smoothly at a point beside the oval's widest, one deep.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { meshVerbContext } from '../commands/MeshHistory';
import { _resetMeshPostconditionGate, setMeshPostconditionGate, setMeshPostconditionRefusalHandler } from '../commands/MeshPostconditionGate';
import { buildBrepShell, isBrepShellRefusal } from '../half-edge/BrepShellBuilder';
import { sampleHalfEdgeUniform } from '../half-edge/EdgeTessellation';
import { HalfEdgeMesh, type Face, type HalfEdge } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { lineTrim } from '../half-edge/TrimmedNurbsFace.testutil';
import { loadKernel } from '../kernelLoad';
import { pushFaceVerb } from '../verbs/offsetVerb';

type Outline = ReadonlyArray<readonly [number, number]>;
type Curve = [Vector3, Vector3, Vector3, Vector3];

/** The oval in `(x, z)`: over the top from its left end, and back under. Its widest point on the right is on the lower curve. */
const UPPER: Outline = [[0, 0], [0, 0.5], [0.8, 0.55], [1, 0.15]];
const LOWER: Outline = [[1, 0.15], [1.2, -0.25], [0, -0.5], [0, 0]];

/** The oval tube's wall, one deep along y, both ends open; its faces front the inside when `bore`. */
function tube(scale: number, bore: boolean): { mesh: HalfEdgeMesh; upper: Face; lower: Face } {
    const mesh = new HalfEdgeMesh();
    const at = (x: number, y: number, z: number) => new Vector3(x, y, z).multiplyScalar(scale);
    const row = (o: Outline, y: number) => ({ type: 'bezier-cubic' as const, controls: o.map(([x, z]) => at(x, y, z)) as Curve });
    const wall = (o: Outline) => {
        const controls = o.flatMap(([x, z]) => [0, 1, 2, 3].map((j) => at(x, j / 3, z)));
        return { kind: 'trimmed-patch' as const, patch: { kind: 'rational-bezier-bicubic-patch' as const, controls, weights: controls.map(() => 1) }, reversed: bore };
    };
    const round = (near: number, right: number, far: number, left: number, flip: boolean) => {
        const loop = [
            { edge: near, reversed: false, paramTrim: lineTrim([0, 0], [1, 0]) },
            { edge: right, reversed: flip, paramTrim: lineTrim([1, 0], [1, 1]) },
            { edge: far, reversed: true, paramTrim: lineTrim([1, 1], [0, 1]) },
            { edge: left, reversed: !flip, paramTrim: lineTrim([0, 1], [0, 0]) },
        ];
        if (!bore) return loop;
        const back = [[[0, 0], [0, 1]], [[0, 1], [1, 1]], [[1, 1], [1, 0]], [[1, 0], [0, 0]]] as const;
        return [...loop].reverse().map((u, i) => ({ edge: u.edge, reversed: !u.reversed, paramTrim: lineTrim([...back[i][0]], [...back[i][1]]) }));
    };
    const r = buildBrepShell(mesh, {
        vertices: [at(0, 0, 0), at(1, 0, 0.15), at(1, 1, 0.15), at(0, 1, 0)],
        edges: [
            { from: 0, to: 1, curve: row(UPPER, 0) }, { from: 1, to: 2 }, { from: 3, to: 2, curve: row(UPPER, 1) }, { from: 0, to: 3 },
            { from: 1, to: 0, curve: row(LOWER, 0) }, { from: 2, to: 3, curve: row(LOWER, 1) },
        ],
        faces: [
            { surface: wall(UPPER), loops: [round(0, 1, 2, 3, false)] },
            { surface: wall(LOWER), loops: [round(4, 3, 5, 1, false)] },
        ],
    });
    if (isBrepShellRefusal(r)) throw new Error(r.detail);
    const [upper, lower] = [...mesh.faces.values()];
    return { mesh, upper, lower };
}

const bezier = (o: Outline, k: 0 | 1, t: number): number => {
    const u = 1 - t;
    return u * u * u * o[0][k] + 3 * u * u * t * o[1][k] + 3 * u * t * t * o[2][k] + t * t * t * o[3][k];
};
const points = (o: Outline) => Array.from({ length: 401 }, (_, i) => [bezier(o, 0, i / 400), bezier(o, 1, i / 400)] as const);

/**
 * The area left of the oval once `pushed` has moved into it by `d`, square
 * to the line between its ends: along each line in that direction, the
 * length inside the oval less `d` where it enters through `pushed`.
 */
function areaLeft(pushed: 'upper' | 'lower', d: number): number {
    const len = Math.hypot(1, 0.15), c = 1 / len, s = 0.15 / len;
    const turn = (p: readonly [number, number]) => [p[0] * c + p[1] * s, p[1] * c - p[0] * s] as const;
    const curves = { upper: points(UPPER).map(turn), lower: points(LOWER).map(turn) };
    const lines = 4000, lo = -0.2, step = 1.4 / lines;
    let area = 0;
    for (let i = 0; i < lines; i++) {
        const x = lo + (i + 0.5) * step;
        const hits = (['upper', 'lower'] as const).flatMap((on) => curves[on].slice(1).flatMap((q, k) => {
            const p = curves[on][k];
            return (p[0] > x) === (q[0] > x) ? [] : [{ on, z: p[1] + ((x - p[0]) / (q[0] - p[0])) * (q[1] - p[1]) }];
        })).sort((a, b) => a.z - b.z);
        if (hits.length !== 2) continue;
        const entered = pushed === 'upper' ? hits[1] : hits[0];
        area += Math.max(0, hits[1].z - hits[0].z - (entered.on === pushed ? d : 0)) * step;
    }
    return area;
}

/** The mesh's open edges, one loop of them after another. */
function openLoops(mesh: HalfEdgeMesh): HalfEdge[][] {
    const free = new Set([...mesh.halfEdges.values()].filter((h) => !h.face && h.twin?.face));
    const loops: HalfEdge[][] = [];
    for (const start of free) {
        const loop: HalfEdge[] = [];
        for (let h: HalfEdge = start; free.delete(h); h = h.next!) loop.push(h);
        if (loop.length > 0) loops.push(loop);
    }
    return loops;
}

/** The area an open end encloses (the shoelace formula over points along its edges), in the oval's own size. */
function endArea(loop: readonly HalfEdge[], scale: number): number {
    const ps = loop.flatMap((h) => sampleHalfEdgeUniform(h, 401).slice(1));
    return Math.abs(ps.reduce((a, p, i) => { const q = ps[(i + 1) % ps.length]; return a + p.x * q.z - q.x * p.z; }, 0)) / 2 / (scale * scale);
}

beforeAll(async () => { await loadKernel(); }, 60_000);
beforeEach(() => { setMeshPostconditionGate(true); setMeshPostconditionRefusalHandler(() => {}); });
afterEach(() => { _resetMeshPostconditionGate(); });

describe.each([1, 0.01, 250])('half an oval tube\'s wall pushed into the tube, scale %s', (scale) => {
    describe.each([['fronting the outside', false], ['fronting the inside', true]] as const)('%s', (_, bore) => {
        it.each([['upper', 0.1], ['upper', 0.2], ['lower', 0.05], ['lower', 0.2]] as const)('the %s wall by %s', async (which, d) => {
            const t = tube(scale, bore);
            expect(validateMesh(t.mesh)).toEqual([]);
            const r = await pushFaceVerb(meshVerbContext(t.mesh), { faceId: t[which].id, distance: (bore ? d : -d) * scale });
            expect(r.ok ? 'built' : r.error.code).toBe('built');
            expect(validateMesh(t.mesh, '+1', { checkFacesMeet: true })).toEqual([]);
            const ends = openLoops(t.mesh);
            // A hair of the tube beside the pushed wall's straight side stays, as a piece of its own.
            const areas = ends.map((end) => endArea(end, scale)).sort((a, b) => b - a);
            expect(areas[0]).toBeCloseTo(areas[1], 9);
            expect(areas.reduce((a, b) => a + b, 0) / 2).toBeCloseTo(areaLeft(which, d), 3);
            expect(areas[2] ?? 0).toBeLessThan(0.001);
        });
    });
});
