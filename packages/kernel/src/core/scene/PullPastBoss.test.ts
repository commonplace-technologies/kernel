/**
 * A plate's top pulled up past the top of a boss standing on it leaves a pit
 * over the boss, whatever shape the boss and the plate have (decision
 * 2026-12-28): the walls of the boss go on up through what is grown. The
 * plate is 1 thick; each boss stands about (0, 0), from z = 1. Volumes are
 * worked out by hand.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { meshVerbContext } from '../commands/MeshHistory';
import { exactBoolean } from '../bsp/ExactBoolean';
import { loadExactCarve } from '../bsp/TrimmedRailDrill';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { buildMonogonSolid } from '../half-edge/DevelopedArcTrim.testutil';
import { flatFaceNormal } from '../half-edge/FaceRegion';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { loadKernel } from '../kernelLoad';
import { Vector3 } from '../math/linear';
import { pushFaceVerb } from '../verbs/offsetVerb';

beforeAll(async () => {
    await loadKernel();
    await loadExactCarve();
}, 60_000);

/** A block `2 * half` square about the z axis, from z0 to z1, its top `top` half as wide. */
function block(half: number, z0: number, z1: number, top = half): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min: new Vector3(-half, -half, z0), max: new Vector3(half, half, z1) });
    for (const { position } of mesh.vertices.values()) if (position.z > (z0 + z1) / 2) position.set(Math.sign(position.x) * top, Math.sign(position.y) * top, z1);
    return mesh;
}

/** A round post about the z axis, from z0 to z1, or a cone `top` in radius at z1. */
const post = (radius: number, z0: number, z1: number, top = radius): HalfEdgeMesh =>
    buildMonogonSolid({ center: new Vector3(0, 0, z0), radius, height: z1 - z0, scale: top / radius }).mesh;

function union(a: HalfEdgeMesh, b: HalfEdgeMesh): HalfEdgeMesh {
    const joined = exactBoolean(a, b, 'union');
    if (joined.kind !== 'exact') throw new Error(`union: ${joined.stage} ${joined.reason}`);
    return joined.mesh;
}

/** The volume between two similar outlines of areas `a` and `b`, `h` apart. */
const frustum = (a: number, b: number, h: number): number => (h * (a + Math.sqrt(a * b) + b)) / 3;
const disc = (r: number): number => Math.PI * r * r;

describe('a plate with a boss on it, its top pulled up past the top of the boss', () => {
    /** Each boss, its top at z = 3; the pull is 3, to z = 4; what is missing of the plate grown to z = 4. */
    const bosses: [string, () => HalfEdgeMesh, number][] = [
        ['a square one', () => block(0.5, 0.5, 3), 1],
        ['a round one', () => post(0.5, 0.5, 3), disc(0.5)],
        ['a tapered one', () => block(0.6, 0.5, 3, 0.35), frustum(0.7 ** 2, 0.5 ** 2, 1)],
        ['a cone', () => post(0.7, 0.5, 3, 0.4), frustum(disc(0.4), disc(0.28), 1)],
        ['one with a step in it', () => union(block(0.8, 0.5, 1.5), block(0.5, 1.2, 3)), 1.6 ** 2 * 2.5 - 1.5],
        ['a round one with a step in it', () => union(post(0.8, 0.5, 1.5), post(0.5, 1.2, 3)), disc(0.8) * 2.5 - disc(0.5) * 1.5],
        ['one with a wider head', () => union(post(0.5, 0.5, 1.9), post(0.8, 1.7, 3)), disc(0.5)],
    ];
    const plates: [string, () => HalfEdgeMesh, number][] = [
        ['a square plate', () => block(2, 0, 1), 16],
        ['a round plate', () => post(1.9, 0, 1), disc(1.9)],
    ];

    const cases = plates.flatMap(([plate, base, area]) => bosses.map(([boss, stands, pit]) => ({ plate, base, area, boss, stands, pit })))
        .filter(({ plate, boss }) => plate === 'a square plate' || !['a tapered one', 'a cone'].includes(boss));

    it.each(cases)('$boss on $plate', async ({ base, area, stands, pit }) => {
        const mesh = union(base(), stands());
        const face = [...mesh.faces.values()].find((f) => f.innerLoops.length === 1 && (flatFaceNormal(mesh, f)?.z ?? 0) > 0
            && Math.abs(mesh.getFaceVertices(f, 'outer')[0].position.z - 1) < 1e-9)!;
        const r = await pushFaceVerb(meshVerbContext(mesh), { faceId: face.id, distance: 3 });

        expect(r.error).toBeUndefined();
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(computeSignedVolume(mesh)).toBeCloseTo(area * 4 - pit, 6);
    }, 60_000);
});
