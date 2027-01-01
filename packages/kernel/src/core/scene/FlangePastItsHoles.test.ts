/**
 * The flat end of a flange pulled out past where its rim, drawn in by a
 * chamfer, or its bore, opened by one, runs into its bolt holes (ABC
 * 00069769): the ring between the two cones goes on, each hole with it, to
 * the circle the ring narrows to.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { exactBoolean } from '../bsp/ExactBoolean';
import { loadExactCarve } from '../bsp/TrimmedRailDrill';
import { meshVerbContext } from '../commands/MeshHistory';
import { buildMonogonSolid } from '../half-edge/DevelopedArcTrim.testutil';
import type { Face, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { loadKernel } from '../kernelLoad';
import { Vector3 } from '../math/linear';
import { pushFaceVerb } from '../verbs/offsetVerb';

beforeAll(async () => { await loadKernel(); await loadExactCarve(); });


/** A frustum about the z axis or an axis beside it, `r0` at `z0` and `r1` at `z1`. */
const cone = (r0: number, z0: number, r1: number, z1: number, x = 0) => buildMonogonSolid({ center: new Vector3(x, 0, z0), radius: r0, height: z1 - z0, scale: r1 / r0 }).mesh;

function less(part: HalfEdgeMesh, cutter: HalfEdgeMesh): HalfEdgeMesh {
    const cut = exactBoolean(part, cutter, 'difference');
    if (cut.kind !== 'exact') throw new Error(`subtract: ${cut.stage} ${cut.reason}`);
    return cut.mesh;
}

/** Radii of the rim and the bore at the end, the bolt circle and a bolt hole. */
const RIM = 9, BORE = 5, BOLTS = 7, BOLT = 1;

/** A flange whose rim and bore lean toward one another at 45 degrees up to its end at z = 1, with two bolt holes. */
function flange(): { mesh: HalfEdgeMesh; end: Face } {
    let mesh = less(cone(RIM + 1, 0, RIM, 1), cone(BORE - 2, -1, BORE + 1, 2));
    for (const x of [BOLTS, -BOLTS]) mesh = less(mesh, cone(BOLT, -1, BOLT, 2, x));
    return { mesh, end: [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f).every((v) => Math.abs(v.position.z - 1) < 1e-9))! };
}

/** The area a bolt hole shares with the circle of radius `c` about the axis. */
function shared(c: number): number {
    if (c >= BOLTS + BOLT) return Math.PI * BOLT * BOLT;
    if (c <= BOLTS - BOLT) return 0;
    const x = (BOLTS * BOLTS + c * c - BOLT * BOLT) / (2 * BOLTS), y = BOLTS - x;
    return c * c * Math.acos(x / c) - x * Math.sqrt(c * c - x * x) + BOLT * BOLT * Math.acos(y / BOLT) - y * Math.sqrt(BOLT * BOLT - y * y);
}

/** What a pull by `d` adds, by the midpoint rule over its height. */
function added(d: number): number {
    const n = 200_000;
    let sum = 0;
    for (let i = 0; i < n; i++) {
        const t = ((i + 0.5) * d) / n, a = BORE + t, b = RIM - t;
        sum += Math.PI * (b * b - a * a) - 2 * (shared(b) - shared(a));
    }
    return (sum * d) / n;
}

describe('the end of a flange pulled out past its bolt holes', () => {
    it.each([['short of them', 0.5], ['into them', 1.4], ['nearly to where the ring ends', 1.9]])('%s (%s)', async (_name, distance) => {
        const { mesh, end } = flange(), before = computeSignedVolume(mesh);
        const r = await pushFaceVerb(meshVerbContext(mesh), { faceId: end.id, distance });
        expect(r.ok ? null : r.error).toBeNull();
        expect(validateMesh(mesh, '+1', { expectClosed: true, checkFacesMeet: true })).toEqual([]);
        expect(computeSignedVolume(mesh) - before).toBeCloseTo(added(distance), 6);
        // Four exact subtractions and a push past two bolt holes: 5 to 7 s on a desktop, past a host's 5 s default.
    }, 60_000);

    it('past the circle the ring narrows to it is refused, that its stop', async () => {
        const { mesh, end } = flange(), before = JSON.stringify(mesh.toJSON());
        const r = await pushFaceVerb(meshVerbContext(mesh), { faceId: end.id, distance: 2.5 });
        expect(r.error?.code).toBe('too-far');
        expect(r.error!.stops!.map((x) => +x.toFixed(9))).toEqual([2]);
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
    });
});
