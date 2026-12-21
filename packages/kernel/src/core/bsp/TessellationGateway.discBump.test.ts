/**
 * ADR-026 Phase 4c, slice 4c-7 — an Offset bump of a developed-circle disc
 * through the BSP gateway.
 *
 * 4c-4 refused a `host-patch` lifted off its wall (`host-patch-unsupported`)
 * and had no emitter for a `ruled` face whose rails are trims. 4c-7 lifts
 * the cap along the host's front normal on the host's own trimmed-strip
 * frame, and emits the bump wall as a strip between the two rims, split
 * at the same `u` columns the host's hole and the cap are clipped at.
 *
 * On a monogon cylinder, a digon band and a frustum, axis-aligned, rotated
 * + off-origin and at building scale, bumped out and in:
 *
 *  - W: the operand's soup is closed and T-junction-free, and assembles
 *    into a validator-clean closed solid, C = 1, G = 0.
 *  - Every cap vertex is on the offset surface (to 1e-9 relative, against
 *    the host's closed form); every wall vertex lies between the host and
 *    it; every wall vertex on the host is a vertex the host emitted.
 *  - A (cylinders): the cap is `πr²(1 + d/R)` less its 64-chord ring sag.
 *  - S: a seam-straddling disc; a Boolean against a clear cuboid.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { loadHostPatchImpl } from '../half-edge/HostPatchCore';
import { tessellateMeshForBsp } from './TessellationGateway';
import { assembleBrep } from './AssembleBrep';
import {
    BOOLEAN_TIMEOUT,
    TILT_AXIS,
    area,
    cuboidAround,
    cylinderWall,
    exactKey,
    expectClosedSolid,
    openEdges,
    quantKey,
    runDifference,
    surfaceAt,
    tJunctions,
} from './TessellationGateway.hostPatch.testutil';
import { HOSTS, bump, imprint, signedOffset, type Host } from '../half-edge/DevelopedDiscBump.testutil';

beforeAll(async () => { await loadHostPatchImpl(); });

describe('ADR-026 4c-7 — a bumped disc goes through the BSP gateway', () => {
    for (const c of HOSTS) {
        for (const sign of [1, -1] as const) {
            const d = sign * c.d;
            it(`${c.make().name}, bump ${sign > 0 ? 'out' : 'in'}: W, on-surface, rim shared, area`, () => {
                const w = c.make();
                const { disc } = imprint(w, c.center, c.r);
                const { cap, wall } = bump(w.mesh, disc, d);
                const polys = tessellateMeshForBsp(w.mesh, 'A');
                const of = (id: string) => polys.filter((p) => p.sourceFace?.faceId === id);
                const capPolys = of(cap.id);
                const wallPolys = of(wall.id);
                const hostPolys = of(w.host.id);
                expect(capPolys.length).toBeGreaterThan(16);
                expect(wallPolys.length).toBeGreaterThan(64);

                const tol = 1e-9 * w.scale;
                for (const p of capPolys) for (const v of p.vertices) expect(Math.abs(signedOffset(w, v) - d)).toBeLessThan(tol);
                const key = quantKey(w.scale);
                const hostVerts = new Set<string>();
                for (const p of hostPolys) for (const v of p.vertices) hostVerts.add(key(v));
                const capVerts = new Set<string>();
                for (const p of capPolys) for (const v of p.vertices) capVerts.add(key(v));
                let onHost = 0, onCap = 0;
                for (const p of wallPolys) {
                    for (const v of p.vertices) {
                        const o = signedOffset(w, v);
                        expect(o).toBeGreaterThan(Math.min(0, d) - tol);
                        expect(o).toBeLessThan(Math.max(0, d) + tol);
                        if (Math.abs(o) < tol) { onHost++; expect(hostVerts.has(key(v))).toBe(true); }
                        if (Math.abs(o - d) < tol) { onCap++; expect(capVerts.has(key(v))).toBe(true); }
                    }
                }
                expect(onHost).toBeGreaterThan(64);
                expect(onCap).toBeGreaterThan(64);

                expect(openEdges(polys, key)).toBe(0);
                expect(tJunctions(polys, tol)).toBe(0);
                expectClosedSolid(assembleBrep(polys), 0);

                if (w.slope === 0) {
                    const exact = Math.PI * c.r * c.r * (1 + d / w.rAt(0));
                    const a = area(capPolys);
                    expect(a).toBeLessThan(exact * (1 + 1e-6));
                    expect(a).toBeGreaterThan(exact * (1 - 2e-3));
                }
            }, BOOLEAN_TIMEOUT);
        }
    }

    it('S: a bumped disc centered on the monogon seam is closed', () => {
        for (const d of [1, -1]) {
            const w = HOSTS[0].make();
            const { disc } = imprint(w, [0, 0.45], 1.5);
            bump(w.mesh, disc, d);
            const polys = tessellateMeshForBsp(w.mesh, 'A');
            expect(openEdges(polys, quantKey(w.scale))).toBe(0);
            expectClosedSolid(assembleBrep(polys), 0);
        }
    }, BOOLEAN_TIMEOUT);

    it('a Boolean against a cuboid clear of the bump succeeds, clean, C = 1', () => {
        const w = HOSTS[0].make();
        const { disc } = imprint(w, [0.3, 0.45], 1.5);
        bump(w.mesh, disc, 1);
        const cutter = cuboidAround(surfaceAt(w.host, 0.8, 0.5), 0.5);
        const result = runDifference(w.mesh, cutter);
        expect(result.ok).toBe(true);
        if (result.ok) expectClosedSolid(result.mesh, 0);
    }, BOOLEAN_TIMEOUT);
});

/**
 * The raised cap's rim is shared BITWISE with the bump wall beside it.
 *
 * The wall's top row is its rail A `(u, v)` list lifted along the host
 * normal; the cap used to read its boundary off the top rim's OWN
 * descriptor, which walks the circle the other way (`1 − t` for `t`) and
 * landed a few rim points a last bit off the wall's (~1e-16 relative, so
 * the quantized checks above cannot see it). Both now take the one list.
 * Keys here are the exact coordinates — no quantization.
 */
describe('ADR-026 4c-7 — a raised cap shares its rim with the bump wall bitwise', () => {
    const TILTED_BUILDING: { make: () => Host; center: [number, number]; r: number; d: number } = {
        make: () => {
            const center = new Vector3(250, -130, 12).add(new Vector3(13.7, -4.2, 6.9));
            return {
                ...cylinderWall('monogon cylinder, tilted + off-origin, building scale', 20, 40, center, TILT_AXIS),
                center, axis: TILT_AXIS.clone(), rAt: () => 20, slope: 0, outward: true,
            };
        },
        center: [0.3, 0.5], r: 6, d: 4,
    };
    // Before the fix the monogon, digon and rotated cylinders each left
    // one rim point a last bit apart (both bump directions).
    const cases = [...HOSTS, TILTED_BUILDING];
    for (const c of cases) {
        for (const sign of [1, -1] as const) {
            it(`${c.make().name}, bump ${sign > 0 ? 'out' : 'in'}: exact-key watertight, cap rim ⊂ wall`, () => {
                const w = c.make();
                const { disc } = imprint(w, c.center, c.r);
                const { cap, wall } = bump(w.mesh, disc, sign * c.d);
                const polys = tessellateMeshForBsp(w.mesh, 'A');
                expect(openEdges(polys, exactKey)).toBe(0);
                const wallVerts = new Set<string>();
                for (const p of polys) {
                    if (p.sourceFace?.faceId === wall.id) for (const v of p.vertices) wallVerts.add(exactKey(v));
                }
                const tol = 1e-9 * w.scale;
                let rim = 0;
                for (const p of polys) {
                    if (p.sourceFace?.faceId !== cap.id) continue;
                    for (const v of p.vertices) {
                        // A cap vertex within `tol` of a wall vertex is on the
                        // shared rim; it must BE that wall vertex, bitwise.
                        if (wallVertsNear(wallVerts, v, tol)) { rim++; expect(wallVerts.has(exactKey(v))).toBe(true); }
                    }
                }
                expect(rim).toBeGreaterThan(64);
            }, BOOLEAN_TIMEOUT);
        }
    }
});

/** Some wall vertex lies within `tol` of `v` (so `v` is on the shared rim). */
function wallVertsNear(wallVerts: ReadonlySet<string>, v: Vector3, tol: number): boolean {
    for (const k of wallVerts) {
        const [x, y, z] = k.split(',').map(Number);
        if (Math.abs(x - v.x) < tol && Math.abs(y - v.y) < tol && Math.abs(z - v.z) < tol) return true;
    }
    return false;
}
