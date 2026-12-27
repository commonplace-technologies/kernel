/**
 * A round or conical wall that is part of a turn, between two flat faces
 * through its axis, pushed past the face at its end as a whole turn is
 * (`endedSweep`, cut to its sector); and a whole turn grown over its own
 * inside where something stands there (a tube's bore, a pin in a hole), which
 * stays. Volumes against closed forms.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { loadKernel, offset } from '../../kernel/index';
import { exactBoolean } from '../bsp/ExactBoolean';
import { addCuboidShell, addPolygonPrismShell } from '../half-edge/CuboidBuilder';
import { buildMonogonSolid } from '../half-edge/DevelopedArcTrim.testutil';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { computeMassProperties } from '../half-edge/MassProperties';
import { validateMesh } from '../half-edge/MeshValidator';
import { meshVerbContext } from '../kernelApi';
import { Vector3 } from '../math/linear';

beforeAll(async () => { await loadKernel(); }, 60_000);

/** A cone frustum (or, with one radius, a cylinder) from `z` up `h`. */
const frustum = (z: number, r0: number, r1: number, h: number): HalfEdgeMesh => buildMonogonSolid({ center: new Vector3(0, 0, z), radius: r0, height: h, scale: r1 / r0 }).mesh;
const frustumVolume = (r0: number, r1: number, h: number): number => Math.PI * h * (r0 * r0 + r0 * r1 + r1 * r1) / 3;
function block(half: number, z0: number, z1: number): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min: new Vector3(-half, -half, z0), max: new Vector3(half, half, z1) });
    return mesh;
}
function combined(a: HalfEdgeMesh, b: HalfEdgeMesh, op: 'union' | 'difference'): HalfEdgeMesh {
    const r = exactBoolean(a, b, op);
    if (r.kind !== 'exact') throw new Error(r.reason);
    return r.mesh;
}
/** The curved face whose two arcs have the radii `r0` and `r1`. */
const wallOf = (mesh: HalfEdgeMesh, r0: number, r1: number): Face => [...mesh.faces.values()].find((f) => {
    const radii = f.surface.kind === 'planar' ? [] : mesh.getFaceHalfEdges(f, 'outer').flatMap((h) => (h.curve.type === 'arc' ? [h.curve.radius] : [])).sort((a, b) => a - b);
    return radii.length === 2 && Math.abs(radii[0] - Math.min(r0, r1)) < 1e-9 && Math.abs(radii[1] - Math.max(r0, r1)) < 1e-9;
})!;
async function pushed(mesh: HalfEdgeMesh, wall: readonly [number, number], distance: number): Promise<number> {
    const done = await offset(meshVerbContext(mesh), { mode: 'push', faceIds: [wallOf(mesh, ...wall).id], distance });
    expect(done.ok ? null : `${done.error.code}: ${done.error.message}`).toBeNull();
    expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
    return computeMassProperties(mesh).volume;
}

/** `solid` less all but `turns` of a turn round the z axis, from the x axis on. */
function partOf(solid: HalfEdgeMesh, turns: number): HalfEdgeMesh {
    const quarters = Math.round((1 - turns) * 4), corner = [[0, -20], [-20, -20], [-20, 0], [-20, 20], [0, 20]];
    // The rest of the turn, clockwise from the x axis: a quarter, two or three.
    const outline = [[0, 0], [20, 0], [20, -20], ...corner.slice(0, 2 * quarters - 1)].filter((_, i) => quarters !== 2 || i > 0);
    const rest = new HalfEdgeMesh();
    addPolygonPrismShell(rest, outline.map(([x, y]) => new Vector3(x, y, -20)).reverse(), 40);
    return combined(solid, rest, 'difference');
}

describe.each([0.25, 0.5, 0.75])('%s of a turn', (turns) => {
    /** A rod of radius 2 and height 3 with a chamfer 0.5 by 0.5 at its top. */
    const rod = (): HalfEdgeMesh => combined(frustum(0, 2, 2, 3), frustum(3, 2, 1.5, 0.5), 'union');
    const rodAt = (r: number): number => Math.PI * r * r * (r >= 1.5 ? 5 - r : 3.5) + (r >= 1.5 ? frustumVolume(r, 1.5, r - 1.5) : 0);

    it.each([['past its chamfer: the end is square', -0.8], ['far past it', -1.5], ['out: the chamfer goes on down', 0.7]])('a chamfered rod %s', async (_, d) => {
        expect(await pushed(partOf(rod(), turns), [2, 2], d)).toBeCloseTo(turns * rodAt(2 + d), 6);
    });

    it('a chamfered rod out past where the chamfer meets its other end is refused, that distance the stop', async () => {
        const mesh = partOf(rod(), turns), before = computeMassProperties(mesh).volume;
        const done = await offset(meshVerbContext(mesh), { mode: 'push', faceIds: [wallOf(mesh, 2, 2).id], distance: 3.2 });
        expect(done.ok ? null : done.error.code).toBe('too-far');
        expect(done.ok ? null : done.error.stops?.[0]).toBeCloseTo(3, 9);
        expect(computeMassProperties(mesh).volume).toBe(before);
    });

    it.each([-1, 1])('a cone between two cylinders goes on over them, by %s', async (d) => {
        // Radius 3 up to z = 2, down to 1.5 at z = 4 (r = 4.5 - 0.75 z), and 1.5 up to z = 9; the cone moved square to itself.
        const funnel = combined(combined(frustum(0, 3, 3, 2), frustum(2, 3, 1.5, 2), 'union'), frustum(4, 1.5, 1.5, 5), 'union');
        const lift = d * 1.25 / 0.75, z3 = 2 + lift, z1 = 4 + lift;
        const left = Math.PI * (9 * z3 + 2.25 * (9 - z1)) + frustumVolume(3, 1.5, 2);
        expect(await pushed(partOf(funnel, turns), [3, 1.5], d)).toBeCloseTo(turns * left, 6);
    });
});

describe('what stands inside a band stays when the band grows past its foot', () => {
    it('a tube on a square foot keeps its bore', async () => {
        const tube = combined(frustum(0, 2, 2, 3), frustum(0, 1, 1, 3), 'difference');
        expect(await pushed(combined(block(3, -1, 0), tube, 'union'), [2, 2], 1.5)).toBeCloseTo(36 + 3 * Math.PI * (3.5 ** 2 - 1), 6);
    });

    it('a hole widened past the sides of its block keeps the pin in it', async () => {
        const make = (pin: boolean): HalfEdgeMesh => {
            const cup = combined(block(3, 0, 4), frustum(1, 2, 2, 3), 'difference');
            return pin ? combined(cup, frustum(1, 1, 1, 3), 'union') : cup;
        };
        expect(await pushed(make(true), [2, 2], -1.5)).toBeCloseTo(await pushed(make(false), [2, 2], -1.5) + 3 * Math.PI, 6);
    });

    it('half a chamfered tube on half a foot keeps its bore', async () => {
        const tube = combined(combined(frustum(0, 2, 2, 3), frustum(3, 2, 1.5, 0.5), 'union'), frustum(0, 1, 1, 3.5), 'difference');
        // Out to radius 3.5, past the foot's sides; the chamfer goes on down to z = 1.5.
        const whole = 36 + Math.PI * (3.5 ** 2 * 1.5 - 3.5) + frustumVolume(3.5, 1.5, 2);
        expect(await pushed(partOf(combined(block(3, -1, 0), tube, 'union'), 0.5), [2, 2], 1.5)).toBeCloseTo(whole / 2, 6);
    });
});

describe('the floor of a hole pushed on past the floor of the hole across from it', () => {
    const floorAt = (mesh: HalfEdgeMesh, z: number): string => [...mesh.faces.values()].find((f) => f.surface.kind === 'planar' && mesh.getFaceVertices(f, 'outer').every((v) => Math.abs(v.position.z - z) < 1e-9))!.id;

    it.each([['straight', 1], ['drafted', 0.9]])('%s: one hole through the block', async (_, end) => {
        // From below, radius 1 at z = 0 and `end` at z = 1; from above, radius 0.5 down to z = 2. The floor at 1 goes to 3.
        const mesh = combined(combined(block(2, 0, 4), frustum(0, 1, end, 1), 'difference'), frustum(2, 0.5, 0.5, 2), 'difference');
        const done = await offset(meshVerbContext(mesh), { mode: 'push', faceIds: [floorAt(mesh, 1)], distance: -2 });
        expect(done.ok ? null : done.error.message).toBeNull();
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(computeMassProperties(mesh).volume).toBeCloseTo(64 - frustumVolume(1, 1 - 3 * (1 - end), 3) - Math.PI / 4, 6);
    });
});
