/**
 * A slot's side pulled across the slot fills what it sweeps and no more, however
 * far past the other side it goes (ABC 00064770). Its walls cross no face there,
 * and the material past the slot was counted twice.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { buildBrepShell, isBrepShellRefusal } from '../half-edge/BrepShellBuilder';
import { exactBoolean } from '../bsp/ExactBoolean';
import { loadExactCarve } from '../bsp/TrimmedRailDrill';
import { meshVerbContext } from '../commands/MeshHistory';
import { addCuboidShell, addCurvedPolygonPrismShell } from '../half-edge/CuboidBuilder';
import { facesMeetImplOrNull, loadFacesMeet } from '../half-edge/FacesMeetCore';
import { flatFaceNormal } from '../half-edge/FaceRegion';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { lineTrim } from '../half-edge/TrimmedNurbsFace.testutil';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { loadKernel } from '../kernelLoad';
import { Vector3 } from '../math/linear';
import { pushFaceVerb } from '../verbs/offsetVerb';
import { shellBox } from '../half-edge/PushJoinsSolids';
import { arcJSON } from './RoundPart';
import { sweptOverFace } from './SweptOverFaces';

beforeAll(async () => { await loadKernel(); await loadExactCarve(); await loadFacesMeet(); });

type Corner = readonly [x: number, y: number, arc?: readonly [x: number, y: number, turn: 1 | -1]];

function prism(outline: readonly Corner[], high: number, from = 0): HalfEdgeMesh {
    const at = outline.map(([x, y]) => new Vector3(x, y, from)), mesh = new HalfEdgeMesh();
    addCurvedPolygonPrismShell(mesh, at, outline.map(([, , arc], i) => (arc
        ? arcJSON(new Vector3(arc[0], arc[1], from), new Vector3(0, 0, 1), at[i], at[(i + 1) % at.length], arc[2]) : { type: 'line' })), high);
    return mesh;
}

/** A slot along x from -3 to 3, 2 wide, its ends round; and one whose far side runs on to x = 5. */
const SLOT: readonly Corner[] = [[-3, -1], [3, -1, [3, 0, 1]], [3, 1], [-3, 1, [-3, 0, 1]]];
const LONGER: readonly Corner[] = [[-3, -1], [3, -1, [4, 0, 1]], [5, 1], [-3, 1, [-3, 0, 1]]];

/** A plate 12 × 12 × 1 with that slot through it. */
function plate(slot: readonly Corner[]): HalfEdgeMesh {
    const cut = exactBoolean(prism([[-6, -6], [6, -6], [6, 6], [-6, 6]], 1), prism(slot, 3, -1), 'difference');
    if (cut.kind !== 'exact') throw new Error(`subtract: ${cut.stage} ${cut.reason}`);
    return cut.mesh;
}

describe('a side of a slot pulled across it', () => {
    it.each([
        ['the slot', SLOT, 0.5], ['the slot', SLOT, 1.5], ['the slot', SLOT, 2], ['the slot', SLOT, 2.1], ['the slot', SLOT, 4], ['the slot', SLOT, 6.5],
        ['one with a longer far side', LONGER, 1.5], ['one with a longer far side', LONGER, 2], ['one with a longer far side', LONGER, 4],
    ] as const)('of %s (%#)', async (_name, slot, distance) => {
        const mesh = plate(slot), empty = 144 - computeSignedVolume(mesh);
        const side = [...mesh.faces.values()].find((f) => (flatFaceNormal(mesh, f)?.normalize().y ?? 0) > 0.9 && mesh.getFaceVertices(f, 'outer').every((v) => Math.abs(v.position.y + 1) < 1e-9))!;
        const r = await pushFaceVerb(meshVerbContext(mesh), { faceId: side.id, distance });
        expect(r.ok ? null : r.error).toBeNull();
        expect(validateMesh(mesh, '+1', { expectClosed: true, checkFacesMeet: true })).toEqual([]);
        // The side is 6 long and the slot 2 wide; what lies past the side's ends stays empty.
        expect(empty - (144 - computeSignedVolume(mesh))).toBeCloseTo(6 * Math.min(distance, 2), 9);
    });
});

type Point = readonly [number, number];

/**
 * An open sheet on z = `deep` (u² - u + `across` (v² - v)), its outline straight in (u, v): along a straight line
 * that height is a parabola, so each edge is exactly a cubic Bézier.
 */
function dish(corners: readonly Point[], deep: number, across: number): HalfEdgeMesh {
    /** The height's blossom at `p` and `q`. */
    const height = (p: Point, q: Point): number => deep * (p[0] * q[0] - (p[0] + q[0]) / 2 + across * (p[1] * q[1] - (p[1] + q[1]) / 2));
    const row = [0, -1 / 3, -1 / 3, 0], knots = [0, 0, 0, 0, 1, 1, 1, 1], controls = [0, 1, 2, 3].flatMap((i) => [0, 1, 2, 3].map((j) => new Vector3(i / 3, j / 3, deep * (row[i] + across * row[j]))));
    const patch = { kind: 'nurbs-surface-bicubic' as const, surface: { degreeU: 3 as const, degreeV: 3 as const, uCount: 4, vCount: 4, controls, weights: controls.map(() => 1), knotsU: knots, knotsV: knots } };
    const mesh = new HalfEdgeMesh(), next = (k: number): Point => corners[(k + 1) % corners.length];
    const built = buildBrepShell(mesh, {
        vertices: corners.map((p) => new Vector3(p[0], p[1], height(p, p))),
        edges: corners.map((p, k) => {
            const q = next(k), z = [height(p, p), (height(p, p) + 2 * height(p, q)) / 3, (height(q, q) + 2 * height(p, q)) / 3, height(q, q)];
            const at = (i: number): Vector3 => new Vector3(p[0] + ((q[0] - p[0]) * i) / 3, p[1] + ((q[1] - p[1]) * i) / 3, z[i]);
            return { from: k, to: (k + 1) % corners.length, curve: { type: 'bezier-cubic', controls: [at(0), at(1), at(2), at(3)] } };
        }),
        faces: [{ surface: { kind: 'trimmed-patch', patch, reversed: false }, loops: [corners.map((p, k) => ({ edge: k, reversed: false, paramTrim: lineTrim(p, next(k)) }))] }],
    });
    if (isBrepShellRefusal(built)) throw new Error(JSON.stringify(built));
    return mesh;
}

describe('a steep curved sheet given thickness', () => {
    // The side of it that stays where the sheet was is no part the push ran over (ABC 00066187, 00067440).
    const THREE: readonly Point[] = [[0.1, 0.1], [0.9, 0.2], [0.3, 0.85]];
    const SIX: readonly Point[] = [[0.1, 0.1], [0.9, 0.1], [0.9, 0.4], [0.45, 0.5], [0.4, 0.9], [0.1, 0.9]];
    it.each([
        ['three', THREE, 2, 1, 0.003], ['three', THREE, 2, 1, 0.1], ['three', THREE, 2, 1, -0.1],
        ['six', SIX, 2, 0.1, 0.01], ['six', SIX, 2, 0.1, 0.1], ['six', SIX, 2, 0.1, -0.1],
        ['four and very steep', [[0, 0], [1, 0], [1, 1], [0, 1]], 40, 0, -0.1],
    ] as const)('of %s sides (%#)', async (_name, corners, deep, across, distance) => {
        const mesh = dish(corners, deep, across);
        const r = await pushFaceVerb(meshVerbContext(mesh), { faceId: [...mesh.faces.keys()][0], distance });
        expect(r.ok ? null : r.error).toBeNull();
        expect(mesh.faces.size).toBe(corners.length + 2);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
    });
});

it('reads no face that the pushed one cannot have reached', () => {
    const mesh = prism([[0, 0], [1, 0], [1, 1], [0, 1]], 2);
    addCuboidShell(mesh, { min: new Vector3(0, 0, 20), max: new Vector3(1, 1, 21) });
    const flatAt = (z: number) => [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f, 'outer').every((v) => Math.abs(v.position.z - z) < 1e-9))!;
    const top = flatAt(2), asked: string[] = [];
    const fills = { get: (id: string) => { asked.push(id); return undefined; } } as unknown as Map<string, number[]>;
    const start = shellBox(mesh, new Set([top.id])).translate(new Vector3(0, 0, -0.5));
    expect(sweptOverFace(mesh, facesMeetImplOrNull()!, top.id, 0.5, start, new Set(mesh.faces.keys()), [], fills)).not.toBe(flatAt(20).id);
    expect(asked).toContain(top.id);
    expect(asked).not.toContain(flatAt(20).id);
    expect(asked).not.toContain(flatAt(0).id);
});
