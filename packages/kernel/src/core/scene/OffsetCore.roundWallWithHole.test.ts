/**
 * A cylinder's wall with something in it, pushed out and in. A hole whose
 * section is a closed Bézier loop (a lens) stays cut through it, and past
 * where the rod is thinner than the hole the rod comes apart in two. A circle
 * drawn on the wall rides it. Both were refused either way.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { exactBoolean } from '../bsp/ExactBoolean';
import { meshVerbContext } from '../commands/MeshHistory';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { findDisjointFaceShells } from '../half-edge/DisjointShells';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { loadKernel } from '../kernelLoad';
import { Vector3 } from '../math/linear';
import { draw, offset } from '../../kernel';

beforeAll(async () => { await loadKernel(); }, 60_000);

const RADIUS = 5, HEIGHT = 8;
type P = [number, number, number];
/** The lens's two sides, on x = -8. */
const TOP: [P, P, P, P] = [[-8, -1, 4.2], [-8, -0.5, 5.8], [-8, 1, 5.5], [-8, 1.4, 4.2]];
const BOTTOM: [P, P, P, P] = [[-8, 1.4, 4.2], [-8, 1, 3], [-8, -0.5, 2.6], [-8, -1, 4.2]];

const built = <T extends { ok: boolean; error?: unknown }>(r: T): T => { expect(r.ok, JSON.stringify(r.error ?? null)).toBe(true); return r; };

async function rod(): Promise<HalfEdgeMesh> {
    const mesh = new HalfEdgeMesh(), ctx = meshVerbContext(mesh);
    built(await draw.circle(ctx, { center: [0, 0, 0], radius: RADIUS, normal: [0, 0, 1] }));
    built(await offset(ctx, { mode: 'push', faceIds: [[...mesh.faces.keys()][0]], distance: HEIGHT }));
    if (computeSignedVolume(mesh) < 0) throw new Error('the rod is inside out');
    return mesh;
}

/** The rod with the lens cut through it along x. */
async function lensRod(): Promise<HalfEdgeMesh> {
    const bar = new HalfEdgeMesh(), ctx = meshVerbContext(bar);
    addCuboidShell(bar, { min: new Vector3(-9, -4, 0), max: new Vector3(-8, 4, 8) });
    built(await draw.curve(ctx, { controls: TOP }));
    built(await draw.curve(ctx, { controls: BOTTOM }));
    const lens = [...bar.faces.values()].find((f) => bar.getFaceVertices(f, 'outer').length === 2)!;
    built(await offset(ctx, { mode: 'push', faceIds: [lens.id], distance: 16 }));
    const cut = exactBoolean(await rod(), bar, 'difference');
    if (cut.kind !== 'exact') throw new Error(`subtract: ${cut.stage} ${cut.reason}`);
    return cut.mesh;
}

/** What the lens takes out of a rod of radius `r`: its height times the rod's chord, across it (Simpson's rule along each side). */
function lensVolume(r: number): number {
    const along = (c: readonly P[]): number => {
        const at = (i: 1 | 2, t: number) => (1 - t) ** 3 * c[0][i] + 3 * (1 - t) ** 2 * t * c[1][i] + 3 * (1 - t) * t * t * c[2][i] + t ** 3 * c[3][i];
        const slope = (t: number) => 3 * ((1 - t) ** 2 * (c[1][1] - c[0][1]) + 2 * (1 - t) * t * (c[2][1] - c[1][1]) + t * t * (c[3][1] - c[2][1]));
        const n = 20_000;
        let sum = 0;
        for (let k = 0; k <= n; k++) {
            const t = k / n, y = at(1, t);
            sum += (k === 0 || k === n ? 1 : k % 2 ? 4 : 2) * at(2, t) * slope(t) * 2 * Math.sqrt(Math.max(0, r * r - y * y));
        }
        return sum / (3 * n);
    };
    return along(TOP) + along(BOTTOM);
}

const wallOf = (mesh: HalfEdgeMesh) => [...mesh.faces.values()].find((f) => f.surface.kind === 'ruled')!.id;

describe('a cylinder wall with a lens-shaped hole through it', () => {
    it.each([[0.3, 1], [4, 1], [-0.3, 1], [-3.5, 1], [-3.7, 1], [-4, 2], [-4.5, 2]])('pushed by %f: %i piece(s), the hole still through', async (distance, pieces) => {
        const mesh = await lensRod();
        const r = await offset(meshVerbContext(mesh), { mode: 'push', faceIds: [wallOf(mesh)], distance });
        built(r);
        expect(validateMesh(mesh, '+1', { expectClosed: true, checkFacesMeet: true })).toEqual([]);
        expect(findDisjointFaceShells(mesh)).toHaveLength(pieces);
        const now = RADIUS + distance;
        expect(computeSignedVolume(mesh)).toBeCloseTo(Math.PI * now * now * HEIGHT - lensVolume(now), 4);
    }, 60_000);

    it('pushed past its axis, says the wall curves too tightly for it', async () => {
        const mesh = await lensRod(), before = JSON.stringify(mesh.toJSON());
        const r = await offset(meshVerbContext(mesh), { mode: 'push', faceIds: [wallOf(mesh)], distance: -5.5 });
        expect(r.ok).toBe(false);
        expect(r.error?.message).toMatch(/deeper than the curve of this wall allows/);
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
    }, 60_000);
});

describe('a cylinder wall with a circle drawn on it', () => {
    it.each([0.3, 4, -0.3, -2])('pushed by %f: the circle rides the wall', async (distance) => {
        const mesh = await rod(), ctx = meshVerbContext(mesh), wall = wallOf(mesh);
        built(await draw.circle(ctx, { center: [0, RADIUS, 4], radius: 1, hostFaceId: wall }));
        built(await offset(ctx, { mode: 'push', faceIds: [wall], distance }));
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(mesh.faces.size).toBe(4);
        expect(computeSignedVolume(mesh)).toBeCloseTo(Math.PI * (RADIUS + distance) ** 2 * HEIGHT, 6);
    });
});
