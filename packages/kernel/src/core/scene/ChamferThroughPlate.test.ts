/**
 * The chamfer round a hole or round the rim of a thin plate, pushed in
 * farther than the plate is thick: it goes on as the cone it lies on, the
 * faces beside it cut back to it, as on a shorter push (ABC 00069769). It
 * was moved along the axis instead, and cut only a thin ring.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { exactBoolean } from '../bsp/ExactBoolean';
import { loadExactCarve } from '../bsp/TrimmedRailDrill';
import { meshVerbContext } from '../commands/MeshHistory';
import { buildMonogonSolid } from '../half-edge/DevelopedArcTrim.testutil';
import { flatFaceNormal } from '../half-edge/FaceRegion';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { loadKernel } from '../kernelLoad';
import { Vector3 } from '../math/linear';
import { pushFaceVerb } from '../verbs/offsetVerb';

beforeAll(async () => { await loadKernel(); await loadExactCarve(); });

type Rings = readonly (readonly [radius: number, height: number])[];

const highest = (mesh: HalfEdgeMesh, faces: readonly Face[]) => [...faces].sort((a, b) => top(mesh, b) - top(mesh, a))[0];
const top = (mesh: HalfEdgeMesh, face: Face) => Math.max(...mesh.getFaceVertices(face).map((v) => v.position.z));

/** A turned part about the z axis: `rings` from the bottom up, joined by straight walls. */
function turned(rings: Rings): HalfEdgeMesh {
    const [[r0, z0], [r1, z1], ...rest] = rings;
    const { mesh } = buildMonogonSolid({ center: new Vector3(0, 0, z0), radius: r0, height: z1 - z0, scale: r1 / r0 });
    let r = r1, z = z1;
    for (const [nextR, nextZ] of rest) {
        mesh.extrudeFace(highest(mesh, [...mesh.faces.values()].filter((f) => (flatFaceNormal(mesh, f)?.z ?? 0) > 0)), nextZ - z, undefined, nextR / r);
        [r, z] = [nextR, nextZ];
    }
    return mesh;
}

/** Both rims of the plate, and both ends of its hole, are chamfered by this: little beside their radii, so that the chamfer is close to flat. */
const CUT = 0.03;
/** A plate 1 thick and 10 in radius with a hole of radius 4. */
const RIM: Rings = [[10 - CUT, 0], [10, CUT], [10, 1 - CUT], [10 - CUT, 1]];
const HOLE: Rings = [[4 + 2 * CUT, -CUT], [4, CUT], [4, 1 - CUT], [4 + 2 * CUT, 1 + CUT]];
function plate(): HalfEdgeMesh {
    const cut = exactBoolean(turned(RIM), turned(HOLE), 'difference');
    if (cut.kind !== 'exact') throw new Error(`subtract: ${cut.stage} ${cut.reason}`);
    return cut.mesh;
}

/** The radius of `rings` at height `z`. */
function radiusAt(rings: Rings, z: number): number {
    const k = rings.findIndex(([, h], i) => i > 0 && z <= h);
    const [[r0, z0], [r1, z1]] = [rings[k - 1], rings[k]];
    return r0 + ((r1 - r0) * (z - z0)) / (z1 - z0);
}

/** The volume between `inner` and `outer`, radii by height, by the midpoint rule. */
function between(inner: (z: number) => number, outer: (z: number) => number): number {
    const n = 200_000;
    let sum = 0;
    for (let i = 0; i < n; i++) {
        const z = (i + 0.5) / n, a = inner(z), b = outer(z);
        if (b > a) sum += Math.PI * (b * b - a * a);
    }
    return sum / n;
}

const rim = (z: number) => radiusAt(RIM, z), hole = (z: number) => radiusAt(HOLE, z);

/** The chamfer at the top of the plate whose rims stand between radii `from` and `to`. */
const chamfer = (mesh: HalfEdgeMesh, from: number, to: number) => highest(mesh, [...mesh.faces.values()].filter((f) => {
    const rs = mesh.getFaceVertices(f).map((v) => Math.hypot(v.position.x, v.position.y));
    return !flatFaceNormal(mesh, f) && rs.every((r) => r > from && r < to) && Math.max(...rs) - Math.min(...rs) > CUT / 2;
}));

describe('a chamfer pushed in farther than its plate is thick', () => {
    // At 45 degrees its cone moves √2 times the push outward (or inward) at every height.
    it.each([[-0.5], [-1.1], [-2], [-3.8]])('round a hole, by %s', async (distance) => {
        const mesh = plate();
        expect(computeSignedVolume(mesh)).toBeCloseTo(between(hole, rim), 6);
        const r = await pushFaceVerb(meshVerbContext(mesh), { faceId: chamfer(mesh, 3, 5).id, distance });
        expect(r.ok ? null : r.error).toBeNull();
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(computeSignedVolume(mesh)).toBeCloseTo(between((z) => Math.max(hole(z), 3 + CUT + z - distance * Math.SQRT2), rim), 6);
    });

    it.each([[-0.5], [-1.1], [-2], [-3.8]])('round the plate, by %s', async (distance) => {
        const mesh = plate();
        const r = await pushFaceVerb(meshVerbContext(mesh), { faceId: chamfer(mesh, 9, 11).id, distance });
        expect(r.ok ? null : r.error).toBeNull();
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(computeSignedVolume(mesh)).toBeCloseTo(between(hole, (z) => Math.min(rim(z), 11 - CUT - z + distance * Math.SQRT2)), 6);
    });
});

describe('the sloping top of a dished plate, whose underside slopes alike', () => {
    // Its rim, 1 high and 6 in radius, is gone at 0.98; past that the slope goes on into the flat middle (ABC 00060961).
    const SLOPE = 0.2;
    const under = (r: number) => (r < 4 ? 2 * SLOPE : (6 - r) * SLOPE);
    const left = (down: number) => {
        const n = 200_000;
        let sum = 0;
        for (let i = 0; i < n; i++) {
            const r = (6 * (i + 0.5)) / n;
            sum += 2 * Math.PI * r * Math.max(0, Math.min(1 + 2 * SLOPE, 1 + (6 - r) * SLOPE - down) - under(r));
        }
        return (6 * sum) / n;
    };
    it.each([[-0.5], [-0.9], [-1.1], [-1.4]])('by %s', async (distance) => {
        const mesh = turned([[6, 0], [6, 1], [4, 1 + 2 * SLOPE]]);
        // Its bottom, moved up and drawn together, leaves the hollow under it.
        mesh.extrudeFace([...mesh.faces.values()].find((f) => (flatFaceNormal(mesh, f)?.z ?? 0) < 0)!, -2 * SLOPE, undefined, 4 / 6);
        expect(computeSignedVolume(mesh)).toBeCloseTo(left(0), 6);
        const slope = highest(mesh, [...mesh.faces.values()].filter((f) => !flatFaceNormal(mesh, f)));
        const r = await pushFaceVerb(meshVerbContext(mesh), { faceId: slope.id, distance });
        expect(r.ok ? null : r.error).toBeNull();
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(computeSignedVolume(mesh)).toBeCloseTo(left(-distance * Math.hypot(1, SLOPE)), 6);
    });
});
