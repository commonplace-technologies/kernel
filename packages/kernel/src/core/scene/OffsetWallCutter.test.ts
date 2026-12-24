/**
 * A push into a flat face whose walls are a mesh's triangles, each leaning
 * its own way (`wallFollowingCutter`).
 *
 * A round boss on a plate, as an STL draws one: its top a 40-gon, its wall
 * a strip of triangles down to a foot whose corners stray from the top's
 * by up to 4e-4 (Thingi10K 43932's walls lean about 1.5e-4 rad over a
 * height of 2.8). A square hole runs through boss and plate, so the top is
 * pushed by the composer. A prism on the top's outline, its sides flat,
 * misses the feet of the walls by more than the weld: the exact Boolean
 * refuses the carve (`cannot-build`), or makes it and leaves the walls
 * standing as a shell under 1e-3 thick. The cutter's sides
 * are now the walls themselves down to the plate, and straight down the
 * push below it: the boss goes, and a pocket half its height deep is cut
 * into the plate under its foot.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { loadBooleanComposer } from '../bsp/BooleanComposer.testutil';
import { applyFaceOffset, type OffsetNotice } from './OffsetCore';
import { planOffset } from '../half-edge/OffsetPlan';
import { wallFollowingCutter, wallsMissPrism } from './OffsetWallCutter';

beforeAll(async () => {
    await loadBooleanComposer();
}, 30_000);

const SIDES = 40;
const RADIUS = 8;
const NOISE = 4e-4;
const [TOP, FOOT, HOLE] = [3, 1, 1];

/** Where corner `k` of the boss's foot strays to: off the top's corner by up to `NOISE`, each its own way. */
const stray = (k: number): [number, number] => [NOISE * Math.sin(7 * k + 1), NOISE * Math.cos(5 * k + 2)];

interface Shape { readonly mesh: HalfEdgeMesh; readonly top: Face; readonly topRing: Vector3[]; readonly footRing: Vector3[] }

function boss(): Shape {
    const positions = new Map<string, Vector3>();
    const put = (key: string, p: Vector3) => { positions.set(key, p); return key; };
    const ring = (prefix: string, z: number, r: (k: number) => [number, number]) => Array.from({ length: SIDES }, (_, k) => {
        const a = (2 * Math.PI * k) / SIDES;
        const [dx, dy] = r(k);
        return put(`${prefix}${k}`, new Vector3(RADIUS * Math.cos(a) + dx, RADIUS * Math.sin(a) + dy, z));
    });
    const t = ring('t', TOP, () => [0, 0]);
    const b = ring('b', FOOT, stray);
    const square = (prefix: string, half: number, z: number) => [[-1, -1], [1, -1], [1, 1], [-1, 1]]
        .map(([x, y], i) => put(`${prefix}${i}`, new Vector3(half * x, half * y, z)));
    const [s1, s0] = [square('s1_', 20, FOOT), square('s0_', 20, 0)];
    const [h3, h0] = [square('h3_', HOLE, TOP), square('h0_', HOLE, 0)];
    const faces: { outer: string[]; inner?: string[][] }[] = [];
    faces.push({ outer: t, inner: [[...h3].reverse()] }); // the boss's top, the hole through it
    for (let k = 0; k < SIDES; k++) { // the boss's wall: two triangles to a side, each its own plane
        const j = (k + 1) % SIDES;
        faces.push({ outer: [t[j], t[k], b[k]] }, { outer: [t[j], b[k], b[j]] });
    }
    faces.push({ outer: s1, inner: [[...b].reverse()] }); // the plate's top, the boss's foot on it
    for (let i = 0; i < 4; i++) {
        const j = (i + 1) % 4;
        faces.push({ outer: [s1[j], s1[i], s0[i], s0[j]] }); // the plate's sides
        faces.push({ outer: [h3[i], h3[j], h0[j], h0[i]] }); // the hole's walls
    }
    faces.push({ outer: [...s0].reverse(), inner: [h0] }); // the plate's floor
    const mesh = meshOf(positions, faces);
    const top = [...mesh.faces.values()].find((f) => f.innerLoops.length === 1
        && mesh.getFaceVertices(f).every((v) => v.position.z === TOP))!;
    return { mesh, top, topRing: t.map((k) => positions.get(k)!), footRing: b.map((k) => positions.get(k)!) };
}

/** A closed mesh from face loops of vertex keys. */
function meshOf(positions: ReadonlyMap<string, Vector3>, faces: readonly { outer: string[]; inner?: string[][] }[]): HalfEdgeMesh {
    let next = 0;
    const id = (s: string) => `${s}${next++}`;
    const vid = new Map([...positions.keys()].map((k) => [k, id('v')]));
    const edges = new Map<string, { id: string; vertex: string; twin: string; next: string; prev: string; face: string }>();
    const out = new Map<string, string>();
    const faceData = faces.map(({ outer, inner = [] }) => {
        const fid = id('f');
        const loopOf = (loop: string[]) => {
            const es = loop.map((k, i) => {
                const to = loop[(i + 1) % loop.length];
                const e = { id: id('e'), vertex: vid.get(to)!, twin: '', next: '', prev: '', face: fid };
                edges.set(`${k}>${to}`, e);
                out.set(k, e.id);
                return e;
            });
            es.forEach((e, i) => { e.next = es[(i + 1) % es.length].id; e.prev = es[(i - 1 + es.length) % es.length].id; });
            return es[0].id;
        };
        return { id: fid, outerLoop: loopOf(outer), innerLoops: inner.map(loopOf) };
    });
    for (const [key, e] of edges) {
        const [a, b] = key.split('>');
        e.twin = edges.get(`${b}>${a}`)!.id;
    }
    const mesh = new HalfEdgeMesh();
    mesh.fromJSON({
        vertices: [...positions].map(([k, p]) => ({ id: vid.get(k)!, position: [p.x, p.y, p.z], halfEdge: out.get(k)! })),
        halfEdges: [...edges.values()],
        faces: faceData,
    });
    return mesh;
}

/** The area a ring of points in a plane `z = const` bounds. */
function area(ring: readonly Vector3[]): number {
    let a = 0;
    for (let i = 0; i < ring.length; i++) {
        const [p, q] = [ring[i], ring[(i + 1) % ring.length]];
        a += p.x * q.y - p.y * q.x;
    }
    return Math.abs(a) / 2;
}

describe('Push into a face whose walls are triangles each leaning its own way', () => {
    it('cuts the boss away and a pocket under its foot, the walls the cutter\'s sides', () => {
        const { mesh, top, topRing, footRing } = boss();
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        const distance = -(TOP - FOOT) - 0.5;
        expect(planOffset(mesh, top, distance).kind).toBe('composer-carve');

        const cutter = wallFollowingCutter(mesh, top, new Vector3(0, 0, 1), distance)!;
        expect(cutter).not.toBeNull();
        expect(validateMesh(cutter, '+1', { expectClosed: true })).toEqual([]);
        // Its sides above the plate are the boss's wall triangles, corner for corner.
        const corners = new Set([...cutter.vertices.values()].map((v) => v.position.toArray().join(',')));
        for (const p of [...topRing, ...footRing]) expect(corners.has(p.toArray().join(','))).toBe(true);

        const before = computeSignedVolume(mesh);
        const notices: string[] = [];
        const result = applyFaceOffset(mesh, { faceId: top.id, distance, shear: new Vector3(), startState: mesh.toJSON(), operandSign: () => '+1' }, {
            notify: (n: OffsetNotice) => { notices.push(n.code); },
            formatDistance: String,
        });
        expect(notices).toEqual([]);
        expect(result.applied).toBe(true);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        // The boss (its foot strays by under 4e-4) and half a unit of plate under the foot, less the hole.
        const hole = (2 * HOLE) ** 2;
        const removed = (area(topRing) - hole) * (TOP - FOOT) + (area(footRing) - hole) * 0.5;
        expect(before - computeSignedVolume(mesh)).toBeCloseTo(removed, 1);
        // Nothing is left above the plate's top but the hole's rim.
        for (const v of mesh.vertices.values()) expect(v.position.z).toBeLessThan(FOOT + 1e-9);
    });

    it.each([0.1, 0.9])('leaves no thin shell of the wall standing, %d into the plate', (deep) => {
        const { mesh, top } = boss();
        const result = applyFaceOffset(mesh, { faceId: top.id, distance: FOOT - TOP - deep, shear: new Vector3(), startState: mesh.toJSON(), operandSign: () => '+1' }, {
            notify: () => {},
            formatDistance: String,
        });
        expect(result.applied).toBe(true);
        for (const v of mesh.vertices.values()) expect(v.position.z).toBeLessThan(FOOT + 1e-9);
    });

    it('reads a wall that misses the prism, and one that lies on it', () => {
        const { mesh, top } = boss();
        const nn = new Vector3(0, 0, 1);
        const cutter = wallFollowingCutter(mesh, top, nn, -2.5)!;
        expect(wallsMissPrism(cutter, cutter, nn, -2.5)).toBe(false);
        for (const v of mesh.vertices.values()) { // the foot put straight under the top
            const k = Math.round(Math.atan2(v.position.y, v.position.x) * SIDES / (2 * Math.PI));
            const a = (2 * Math.PI * k) / SIDES;
            if (v.position.z === FOOT && Math.hypot(v.position.x, v.position.y) < 10) v.position.set(RADIUS * Math.cos(a), RADIUS * Math.sin(a), FOOT);
        }
        const straight = wallFollowingCutter(mesh, top, nn, -2.5)!;
        expect(wallsMissPrism(straight, straight, nn, -2.5)).toBe(false);
        expect(wallsMissPrism(cutter, straight, nn, -2.5)).toBe(true);
    });
});
