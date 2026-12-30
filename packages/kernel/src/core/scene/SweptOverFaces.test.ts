/**
 * A slot's side pulled across the slot fills what it sweeps and no more, however
 * far past the other side it goes (ABC 00064770). Its walls cross no face there,
 * and the material past the slot was counted twice.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { exactBoolean } from '../bsp/ExactBoolean';
import { loadExactCarve } from '../bsp/TrimmedRailDrill';
import { meshVerbContext } from '../commands/MeshHistory';
import { addCurvedPolygonPrismShell } from '../half-edge/CuboidBuilder';
import { loadFacesMeet } from '../half-edge/FacesMeetCore';
import { flatFaceNormal } from '../half-edge/FaceRegion';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { loadKernel } from '../kernelLoad';
import { Vector3 } from '../math/linear';
import { pushFaceVerb } from '../verbs/offsetVerb';
import { arcJSON } from './RoundPart';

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
