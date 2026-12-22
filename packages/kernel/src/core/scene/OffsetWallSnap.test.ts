/**
 * A push straight through a ledge whose side walls are a mesh's triangles
 * joined into one face each, their corners a hair off the face's plane
 * (`snapWallsToCutterSides`).
 *
 * A block with a step, as an STL reader builds one (Thingi10K 1519470): the
 * ledge is the lower top, and each side wall runs on past the ledge's end
 * up the step, so the wall is no copy of the ledge's outline and the
 * wall-following cutter is not built. The corners along the walls' feet
 * stray 2.4e-7 m off the walls' planes, each its own way, twice the weld.
 * The straight prism on the ledge's outline met the walls neither apart
 * nor as one, and the exact Boolean refused the carve
 * (`offset.composer-failed`). The walls are now put on the prism's sides
 * first: the ledge and the block under it go, the step stays.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { loadBooleanComposer } from '../bsp/BooleanComposer.testutil';
import { applyFaceOffset, type OffsetNotice } from './OffsetCore';
import { snapWallsToCutterSides } from './OffsetWallSnap';

beforeAll(async () => {
    await loadBooleanComposer();
}, 30_000);

const [WIDTH, LENGTH, LEDGE_END] = [0.04, 0.1, 0.06];
const [LEDGE, STEP] = [0.007, 0.01];
const NOISE = 2.4e-7;
/** Where the walls' feet are split, and which way each corner there strays. */
const FEET = [0.015, 0.03, 0.045, 0.075, 0.09];
const stray = (k: number) => NOISE * (k % 2 === 0 ? 1 : -1);

/** The stepped block, its walls' feet strayed; the ledge's face. */
function steppedBlock() {
    const positions = new Map<string, Vector3>();
    const put = (key: string, x: number, y: number, z: number) => { positions.set(key, new Vector3(x, y, z)); return key; };
    const side = (s: 'L' | 'R', x: number) => ({
        foot: [put(`${s}0`, x, 0, 0), ...FEET.map((y, k) => put(`${s}f${k}`, x + (s === 'R' ? 1 : -1) * stray(k), y, 0)), put(`${s}1`, x, LENGTH, 0)],
        top: [put(`${s}2`, x, LENGTH, STEP), put(`${s}3`, x, LEDGE_END, STEP), put(`${s}4`, x, LEDGE_END, LEDGE), put(`${s}5`, x, 0, LEDGE)],
    });
    const [l, r] = [side('L', 0), side('R', WIDTH)];
    const [L, R] = [[...l.foot, ...l.top], [...r.foot, ...r.top]];
    const [n, lf, rf] = [L.length, l.foot, r.foot];
    const [L2, L3, L4, L5, R2, R3, R4, R5] = [L[n - 4], L[n - 3], L[n - 2], L[n - 1], R[n - 4], R[n - 3], R[n - 2], R[n - 1]];
    const faces: string[][] = [
        R, // the right wall, round its L
        [...L].reverse(), // the left wall
        [L5, R5, R4, L4], // the ledge
        [L4, R4, R3, L3], // the step's riser
        [L3, R3, R2, L2], // the step's top
        [rf[rf.length - 1], lf[lf.length - 1], L2, R2], // the far end
        [lf[0], rf[0], R5, L5], // the near end
        [...lf, ...[...rf].reverse()], // the floor
    ];
    const mesh = meshOf(positions, faces);
    const ledge = [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f).every((v) => v.position.z === LEDGE))!;
    return { mesh, ledge };
}

/** A closed mesh from face loops of vertex keys. */
function meshOf(positions: ReadonlyMap<string, Vector3>, faces: readonly string[][]): HalfEdgeMesh {
    let next = 0;
    const id = (s: string) => `${s}${next++}`;
    const vid = new Map([...positions.keys()].map((k) => [k, id('v')]));
    const edges = new Map<string, { id: string; vertex: string; twin: string; next: string; prev: string; face: string }>();
    const out = new Map<string, string>();
    const faceData = faces.map((loop) => {
        const fid = id('f');
        const es = loop.map((k, i) => {
            const to = loop[(i + 1) % loop.length];
            const e = { id: id('e'), vertex: vid.get(to)!, twin: '', next: '', prev: '', face: fid };
            edges.set(`${k}>${to}`, e);
            out.set(k, e.id);
            return e;
        });
        es.forEach((e, i) => { e.next = es[(i + 1) % es.length].id; e.prev = es[(i - 1 + es.length) % es.length].id; });
        return { id: fid, outerLoop: es[0].id, innerLoops: [] };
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

describe('Push straight through a ledge whose walls stray a hair off their planes', () => {
    it('carves the ledge and the block under it away, the step left standing', () => {
        const { mesh, ledge } = steppedBlock();
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        const before = computeSignedVolume(mesh);
        const notices: string[] = [];
        const distance = -2 * LEDGE;
        const result = applyFaceOffset(mesh, { faceId: ledge.id, distance, shear: new Vector3(), startState: mesh.toJSON(), operandSign: () => '+1' }, {
            notify: (n: OffsetNotice) => { notices.push(n.code); },
            formatDistance: String,
        });
        expect(notices).toEqual([]);
        expect(result.applied).toBe(true);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        // What is left is the step: the block beyond the ledge's end, full height.
        expect(computeSignedVolume(mesh)).toBeCloseTo(WIDTH * (LENGTH - LEDGE_END) * STEP, 9);
        expect(before - computeSignedVolume(mesh)).toBeCloseTo(WIDTH * LEDGE_END * LEDGE, 9);
        for (const v of mesh.vertices.values()) expect(v.position.y).toBeGreaterThan(LEDGE_END - 1e-9);
    });
});

describe('The walls put on the cutter\'s sides, then put back', () => {
    // A carve that refuses after the walls were moved puts them back: a refusal leaves the model as it found it.
    it('returns every corner to where it was', () => {
        const { mesh, ledge } = steppedBlock();
        const before = mesh.toJSON();
        const unsnap = snapWallsToCutterSides(mesh, ledge, new Vector3(0, 0, -1));
        expect(unsnap).not.toBeNull();
        expect(mesh.toJSON()).not.toEqual(before);
        unsnap!();
        expect(mesh.toJSON()).toEqual(before);
    });
});
