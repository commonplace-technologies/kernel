/**
 * Two blocks with an open sheet skinned from an edge of one to an edge of
 * the other, where it runs into a face or along part of an edge. Each push
 * builds as it does without the sheet, and the sheet stays where it was:
 * on its own surface, joined to the edges it still runs along.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadKernel, offset, skin } from '../../kernel/index';
import { _resetMeshPostconditionGate, setMeshPostconditionGate, setMeshPostconditionRefusalHandler } from '../commands/MeshPostconditionGate';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { findSolidShells, solidPartOf } from '../half-edge/DisjointShells';
import { HalfEdgeMesh, type Face, type HalfEdge } from '../half-edge/HalfEdgeMesh';
import { computeMassProperties } from '../half-edge/MassProperties';
import { validateMesh } from '../half-edge/MeshValidator';
import { meshVerbContext } from '../kernelApi';
import { Vector3 } from '../math/linear';

beforeAll(async () => { await loadKernel(); }, 60_000);
// As a host runs it: a cut of the sheet after the push that is no answer is taken back.
beforeEach(() => { setMeshPostconditionGate(true); setMeshPostconditionRefusalHandler(() => {}); });
afterEach(() => { _resetMeshPostconditionGate(); });

type Point = [number, number, number];
const at = (h: HalfEdge, p: Point): boolean => h.vertex.position.distanceTo(new Vector3(...p)) < 1e-9;
const edge = (mesh: HalfEdgeMesh, [a, b]: [Point, Point]): string => [...mesh.halfEdges.values()].find((h) => at(h, b) && at(h.twin!, a))!.id;
const solids = (mesh: HalfEdgeMesh): HalfEdgeMesh => solidPartOf(mesh, findSolidShells(mesh).solids);
const volume = (mesh: HalfEdgeMesh): number => computeMassProperties(solids(mesh)).volume!;

/** Blocks 2 x 2 x 2 at the origin and 2 x 2.5 x 3 at x = 5, with a sheet from `from` on the first to `to` on the second. */
async function blocks(from: [Point, Point], to: [Point, Point]): Promise<HalfEdgeMesh> {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(2, 2, 2) });
    addCuboidShell(mesh, { min: new Vector3(5, 0.5, 0), max: new Vector3(7, 3, 3) });
    expect((await skin(meshVerbContext(mesh), { firstRailEdgeId: edge(mesh, from), secondRailEdgeId: edge(mesh, to) })).ok).toBe(true);
    expect(validateMesh(mesh, '+1')).toEqual([]);
    return mesh;
}

/** The solid's face with exactly these many corners, `p` and `q` among them. */
function faceAt(mesh: HalfEdgeMesh, corners: number, p: Point, q: Point): Face {
    const own = new Set(solids(mesh).faces.keys());
    const has = (f: Face, x: Point): boolean => mesh.getFaceHalfEdges(f, 'outer').some((h) => at(h, x));
    return [...mesh.faces.values()].find((f) => own.has(f.id) && mesh.getFaceVertices(f).length === corners && has(f, p) && has(f, q))!;
}

/** How long the edges are that a sheet and a solid share. */
function joined(mesh: HalfEdgeMesh): number {
    const own = new Set(solids(mesh).faces.keys());
    let sum = 0;
    for (const h of mesh.halfEdges.values()) if (h.face && !own.has(h.face.id) && (h.radialNext || h.twin?.radialNext)) sum += h.vertex.position.distanceTo(h.twin!.vertex.position);
    return sum;
}

const CASES: { name: string; from: [Point, Point]; to: [Point, Point]; face: [number, Point, Point]; distance: number; change: number; joined: number; notCut: boolean }[] = [
    // A corner of the sheet lies inside the pushed side.
    { name: 'a side pulled out, a corner of the sheet in it', from: [[0, 2, 0], [0, 0, 0]], to: [[7, 3, 0], [7, 3, 3]], face: [5, [2, 2, 0], [2, 0, 2]], distance: 0.5, change: 2, joined: 7.020305, notCut: false },
    // The sheet divides the pushed side.
    { name: 'the part of a side below the sheet pushed in', from: [[0, 2, 0], [0, 0, 0]], to: [[7, 0.5, 3], [7, 3, 3]], face: [3, [0, 2, 0], [2, 2, 0]], distance: -0.5, change: -0.5 * 6 / 7, joined: 6.675935, notCut: true },
    { name: 'the part of a side above the sheet pushed in', from: [[0, 2, 0], [0, 0, 0]], to: [[7, 0.5, 3], [7, 3, 3]], face: [4, [0, 2, 2], [2, 2, 2]], distance: -0.5, change: -0.5 * (4 - 6 / 7), joined: 6.675935, notCut: true },
    // One of the sheet's joins is no answer here; the others stay.
    { name: 'a corner of the bottom pushed in, cutting the sheet', from: [[2, 2, 0], [0, 2, 0]], to: [[7, 0.5, 0], [7, 0.5, 3]], face: [3, [7, 0.5, 0], [5, 0.5, 0]], distance: -0.5, change: -0.3, joined: 6.588061, notCut: true },
];

describe('a push of a solid with an open sheet joined to it', () => {
    for (const c of CASES) {
        it(c.name, async () => {
            const mesh = await blocks(c.from, c.to), before = volume(mesh);
            const face = faceAt(mesh, ...c.face), alone = solids(mesh);
            const r = await offset(meshVerbContext(mesh), { mode: 'push', faceIds: [face.id], distance: c.distance });
            expect(r.ok ? 'ok' : r.error.code).toBe('ok');
            // Where the sheet could not be cut, the push says so.
            expect(r.notices.some((n) => n.level === 'warning' && n.code === 'imprint.not-cut')).toBe(c.notCut);
            expect(validateMesh(mesh, '+1', { checkFacesMeet: true })).toEqual([]);
            expect(volume(mesh) - before).toBeCloseTo(c.change, 9);
            // As the push of the solids alone.
            expect((await offset(meshVerbContext(alone), { mode: 'push', faceIds: [face.id], distance: c.distance })).ok).toBe(true);
            expect(volume(mesh)).toBeCloseTo(volume(alone), 9);
            expect(joined(mesh)).toBeCloseTo(c.joined, 5);
        }, 60_000); // Two pushes of a joined part: past a host's 5 s default.
    }
});
