/**
 * ADR-002 Level 2b — apex collapse (`scale === 0`) on a face that has
 * neighbors.
 *
 * `extrudeFaceApexCollapse` was written for a free sketch face: it
 * re-wires the twins of the base loop into the original face, which
 * becomes the pyramid's bottom cap. On the top of a closed box those
 * twins are the walls' own loop half-edges. Stitching them into a cap
 * took one edge out of every wall's loop and left the mesh one face
 * over (V 9, E 16, F 10, χ 3): four loops that never close, 120 "has
 * face=… instead of …" reports, four stale rail descriptors, and the
 * W13 gate refusing the command. A face with a neighbor is now
 * replaced by the apex fan, as the tapered path replaces it by walls
 * and a top.
 *
 * `ApexCollapseExtrude.test.ts` covers the free-face (bottom-cap) case.
 */
import { afterEach, describe, it, expect } from 'vitest';
import { Euler, Quaternion, Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type Vertex } from './HalfEdgeMesh';
import {
    computeEulerPoincareCounts,
    computeSignedVolume,
    validateMesh,
} from './MeshValidator';
import { addPolygonPrismShell } from './CuboidBuilder';
import { MeshHistory } from '../commands/MeshHistory';
import { SnapshotCommand } from '../commands/MeshCommands';
import {
    setMeshPostconditionGate,
    setMeshPostconditionRefusalHandler,
    _resetMeshPostconditionGate,
    type MeshPostconditionRefusal,
} from '../commands/MeshPostconditionGate';

interface Frame {
    name: string;
    /** Uniform scale, applied before the rigid motion. */
    s: number;
    map: (p: Vector3) => Vector3;
}

const rigid = (euler: Euler, t: Vector3, s: number) => {
    const q = new Quaternion().setFromEuler(euler);
    return (p: Vector3) => p.multiplyScalar(s).applyQuaternion(q).add(t);
};

const FRAMES: Frame[] = [
    { name: 'axis-aligned', s: 1, map: (p) => p },
    {
        name: 'rotated, off-origin',
        s: 1,
        map: rigid(new Euler(0.7, -0.4, 1.1), new Vector3(137.5, -62.25, 41.125), 1),
    },
    {
        name: 'building scale, rotated, off-origin',
        s: 40,
        map: rigid(new Euler(-0.3, 0.9, 2.2), new Vector3(-820, 1400, 260), 40),
    },
];

const W = 3;
const D = 2;
const H = 1.5;

/** Closed prism over `base` (local z = 0), raised `H` along local +z. */
function prism(frame: Frame, base: ReadonlyArray<readonly [number, number]>) {
    const mesh = new HalfEdgeMesh();
    const at = (x: number, y: number, z: number) => frame.map(new Vector3(x, y, z));
    addPolygonPrismShell(mesh, base.map(([x, y]) => at(x, y, 0)), H * frame.s);
    return { mesh, at };
}

const BOX: ReadonlyArray<readonly [number, number]> = [[0, 0], [W, 0], [W, D], [0, D]];

const centroidOf = (mesh: HalfEdgeMesh, f: Face) => {
    const vs = mesh.getFaceVertices(f, 'outer');
    return vs.reduce((a, v) => a.add(v.position), new Vector3()).divideScalar(vs.length);
};

function faceAt(mesh: HalfEdgeMesh, c: Vector3, tol: number): Face {
    const hit = [...mesh.faces.values()].find((f) => centroidOf(mesh, f).distanceTo(c) < tol);
    if (!hit) throw new Error('fixture: no face at the given centroid');
    return hit;
}

const STRICT = { expectClosed: true, checkRotationClosure: true } as const;

function outgoingCount(v: Vertex): number {
    let n = 0;
    let h = v.halfEdge!;
    do {
        n++;
        h = h.twin!.next!;
    } while (h !== v.halfEdge && n < 64);
    return n;
}

describe('apex collapse on the top of a closed box', () => {
    for (const frame of FRAMES) {
        const tol = 1e-9 * Math.max(1, frame.s);

        it(`${frame.name}: the top becomes a pyramid roof on one closed shell`, () => {
            const { mesh, at } = prism(frame, BOX);
            expect(validateMesh(mesh, '+1', STRICT)).toEqual([]);
            const top = faceAt(mesh, at(W / 2, D / 2, H), 1e-6 * frame.s);
            const walls = [...mesh.faces.values()].filter((f) => f !== top);
            const rise = 1 * frame.s;

            const out: { topFace?: Face; apexVertex?: Vertex } = {};
            const returned = mesh.extrudeFace(top, rise, out, 0);

            expect(validateMesh(mesh)).toEqual([]);
            expect(validateMesh(mesh, '+1', STRICT)).toEqual([]);
            expect(computeEulerPoincareCounts(mesh)).toEqual({ V: 9, E: 16, F: 9, H: 0, C: 1, G: 0 });

            // The fan replaces the top; nothing else is touched.
            expect(mesh.faces.has(top.id)).toBe(false);
            expect(out.topFace).toBeUndefined();
            expect(returned).toEqual([out.apexVertex]);
            for (const w of walls) {
                expect(mesh.faces.get(w.id)).toBe(w);
                expect(mesh.getFaceVertices(w, 'outer')).toHaveLength(4);
            }
            const apex = out.apexVertex!;
            expect(apex.position.distanceTo(at(W / 2, D / 2, H + 1))).toBeLessThan(tol);
            expect(outgoingCount(apex)).toBe(4);
            const roof = [...mesh.faces.values()].filter((f) => !walls.includes(f));
            expect(roof).toHaveLength(4);
            for (const f of roof) {
                const vs = mesh.getFaceVertices(f, 'outer');
                expect(vs).toHaveLength(3);
                expect(vs).toContain(apex);
            }

            // Box plus pyramid, wound outward.
            const expected = (W * D * H + (W * D * 1) / 3) * frame.s ** 3;
            expect(computeSignedVolume(mesh) / expected).toBeCloseTo(1, 9);
        });

        it(`${frame.name}: a negative distance sinks a pyramid into the box`, () => {
            const { mesh, at } = prism(frame, BOX);
            const top = faceAt(mesh, at(W / 2, D / 2, H), 1e-6 * frame.s);
            const out: { apexVertex?: Vertex } = {};
            mesh.extrudeFace(top, -0.5 * frame.s, out, 0);

            expect(validateMesh(mesh, '+1', STRICT)).toEqual([]);
            expect(computeEulerPoincareCounts(mesh)).toEqual({ V: 9, E: 16, F: 9, H: 0, C: 1, G: 0 });
            expect(out.apexVertex!.position.distanceTo(at(W / 2, D / 2, H - 0.5))).toBeLessThan(tol);
            const expected = (W * D * H - (W * D * 0.5) / 3) * frame.s ** 3;
            expect(computeSignedVolume(mesh) / expected).toBeCloseTo(1, 9);
        });

        it(`${frame.name}: every face of the box collapses outward to a clean solid`, () => {
            const centers: Array<[number, number, number, number]> = [
                [W / 2, D / 2, H, W * D],
                [W / 2, D / 2, 0, W * D],
                [0, D / 2, H / 2, D * H],
                [W, D / 2, H / 2, D * H],
                [W / 2, 0, H / 2, W * H],
                [W / 2, D, H / 2, W * H],
            ];
            for (const [x, y, z, area] of centers) {
                const { mesh, at } = prism(frame, BOX);
                const face = faceAt(mesh, at(x, y, z), 1e-6 * frame.s);
                mesh.extrudeFace(face, 0.75 * frame.s, undefined, 0);
                expect(validateMesh(mesh, '+1', STRICT)).toEqual([]);
                expect(computeEulerPoincareCounts(mesh)).toEqual({ V: 9, E: 16, F: 9, H: 0, C: 1, G: 0 });
                const expected = (W * D * H + (area * 0.75) / 3) * frame.s ** 3;
                expect(computeSignedVolume(mesh) / expected).toBeCloseTo(1, 9);
            }
        });

        it(`${frame.name}: an irregular pentagonal prism top collapses to five triangles`, () => {
            const P: ReadonlyArray<readonly [number, number]> = [
                [0, 0], [3, 0], [4, 2], [1.5, 3.5], [-1, 2],
            ];
            let area = 0;
            for (let i = 0; i < P.length; i++) {
                const [x0, y0] = P[i];
                const [x1, y1] = P[(i + 1) % P.length];
                area += (x0 * y1 - x1 * y0) / 2;
            }
            const { mesh, at } = prism(frame, P);
            const top = faceAt(mesh, at(1.5, 1.5, H), 1e-6 * frame.s);
            expect(mesh.getFaceVertices(top, 'outer')).toHaveLength(5);
            const out: { apexVertex?: Vertex } = {};
            mesh.extrudeFace(top, 1 * frame.s, out, 0);

            expect(validateMesh(mesh, '+1', STRICT)).toEqual([]);
            // 10 + 1 vertices, 15 + 5 edges, 7 − 1 + 5 faces.
            expect(computeEulerPoincareCounts(mesh)).toEqual({ V: 11, E: 20, F: 11, H: 0, C: 1, G: 0 });
            expect(outgoingCount(out.apexVertex!)).toBe(5);
            // A pyramid over any apex above the polygon is area · h / 3.
            const expected = (area * H + area / 3) * frame.s ** 3;
            expect(computeSignedVolume(mesh) / expected).toBeCloseTo(1, 9);
        });
    }

    it('distance 0 (the drag-start idiom) leaves valid topology with the apex in the top plane', () => {
        const { mesh, at } = prism(FRAMES[1], BOX);
        const top = faceAt(mesh, at(W / 2, D / 2, H), 1e-6);
        const out: { apexVertex?: Vertex } = {};
        mesh.extrudeFace(top, 0, out, 0);
        expect(validateMesh(mesh, '+1', STRICT)).toEqual([]);
        expect(computeEulerPoincareCounts(mesh)).toEqual({ V: 9, E: 16, F: 9, H: 0, C: 1, G: 0 });
        expect(out.apexVertex!.position.distanceTo(at(W / 2, D / 2, H))).toBeLessThan(1e-9);
        expect(computeSignedVolume(mesh) / (W * D * H)).toBeCloseTo(1, 9);
    });
});

describe('apex collapse on one region of a split sheet', () => {
    for (const frame of FRAMES.slice(0, 2)) {
        it(`${frame.name}: the neighbor keeps its loop; the collapsed region becomes an open fan`, () => {
            const mesh = new HalfEdgeMesh();
            const p = (x: number, y: number) => frame.map(new Vector3(x, y, 0));
            const v0 = mesh.addVertex(p(0, 0));
            const { vertex: v1 } = mesh.makeEdgeVertex(v0, p(2, 0));
            const { vertex: v2 } = mesh.makeEdgeVertex(v1, p(2, 2));
            const { vertex: v3 } = mesh.makeEdgeVertex(v2, p(0, 2));
            mesh.makeFaceEdge(v3, v0);
            mesh.makeFaceEdge(v0, v2);
            expect(mesh.faces.size).toBe(2);
            expect(validateMesh(mesh)).toEqual([]);

            const [target, neighbor] = [...mesh.faces.values()];
            const neighborLoop = mesh.getFaceEdges(neighbor, 'outer');
            mesh.extrudeFace(target, 1, undefined, 0);

            expect(validateMesh(mesh, undefined, { checkRotationClosure: true })).toEqual([]);
            expect(mesh.faces.has(target.id)).toBe(false);
            expect(mesh.faces.get(neighbor.id)).toBe(neighbor);
            expect(mesh.getFaceEdges(neighbor, 'outer')).toEqual(neighborLoop);
            for (const h of neighborLoop) expect(h.face).toBe(neighbor);
            // A disk: the neighbor triangle plus three fan triangles,
            // open along the two sheet-boundary edges of the old region.
            const { V, E, F } = computeEulerPoincareCounts(mesh);
            expect({ V, E, F }).toEqual({ V: 5, E: 8, F: 4 });
            expect([...mesh.halfEdges.values()].filter((h) => !h.face)).toHaveLength(4);
        });
    }
});

describe('apex collapse on a free face (control)', () => {
    it('still reuses the face as the bottom cap of a closed pyramid', () => {
        const mesh = new HalfEdgeMesh();
        const map = FRAMES[1].map;
        const v0 = mesh.addVertex(map(new Vector3(0, 0, 0)));
        const { vertex: v1 } = mesh.makeEdgeVertex(v0, map(new Vector3(2, 0, 0)));
        const { vertex: v2 } = mesh.makeEdgeVertex(v1, map(new Vector3(2, 2, 0)));
        const { vertex: v3 } = mesh.makeEdgeVertex(v2, map(new Vector3(0, 2, 0)));
        mesh.makeFaceEdge(v3, v0);
        const face = [...mesh.faces.values()][0];
        mesh.extrudeFace(face, 1.5, undefined, 0);

        expect(validateMesh(mesh, '+1', STRICT)).toEqual([]);
        expect(mesh.faces.get(face.id)).toBe(face);
        expect(computeEulerPoincareCounts(mesh)).toEqual({ V: 5, E: 8, F: 5, H: 0, C: 1, G: 0 });
        expect(computeSignedVolume(mesh)).toBeCloseTo((4 * 1.5) / 3, 9);
    });
});

describe('apex collapse on a box top through the W13 postcondition gate', () => {
    afterEach(() => _resetMeshPostconditionGate());

    it('the command is accepted and survives undo / redo', () => {
        const { mesh, at } = prism(FRAMES[1], BOX);
        const top = faceAt(mesh, at(W / 2, D / 2, H), 1e-6);
        _resetMeshPostconditionGate();
        setMeshPostconditionGate(true);
        const refusals: MeshPostconditionRefusal[] = [];
        setMeshPostconditionRefusalHandler((r) => refusals.push(r));

        const cm = new MeshHistory();
        cm.execute(new SnapshotCommand(mesh, () => {
            mesh.extrudeFace(top, 1, undefined, 0);
        }, 'apex collapse'));

        expect(refusals).toEqual([]);
        expect(mesh.faces.size).toBe(9);
        cm.undo();
        expect(mesh.faces.size).toBe(6);
        expect(validateMesh(mesh, '+1', STRICT)).toEqual([]);
        cm.redo();
        expect(mesh.faces.size).toBe(9);
        expect(validateMesh(mesh, '+1', STRICT)).toEqual([]);
    });
});
