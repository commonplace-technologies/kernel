/**
 * A cutter whose flat end is an ellipse lying in a slanted flat face of the
 * host. The cut without that contact (the same cylinder run on past the
 * face) always built.
 *
 * 1. A ring on the axis of a shaft: its elliptical end holds a hole, and the
 *    host's face is a ring of another radius, so each end is divided by an
 *    ellipse drawn round a hole it already has. The disc inside the new
 *    ellipse takes the hole (`adoptHolesInside`), as it does a circle's.
 * 2. A cylinder ending in the slanted floor beside a step's wall (DeepCAD
 *    0069-00696927). The end's plane meets the wall along the floor's edge
 *    and a little past the edge's end. That line was read as the edge
 *    (`flatCrossingBand`), or, where it was cut, the segment of the end
 *    left past the wall was merged into the wall (`outlineNormal`).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { addPolygonPrismShell } from '../half-edge/CuboidBuilder';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { meshVerbContext } from '../commands/MeshHistory';
import { loadKernel } from '../kernelLoad';
import { draw } from '../kernelApi';
import { exactBoolean } from './ExactBoolean';
import { unifyFlatFaces } from './FlatFaceHeal';
import { loadExactBooleanEngine, type BooleanOp } from './MeshBoolean';

beforeAll(async () => {
    await Promise.all([loadKernel(), loadExactBooleanEngine()]);
}, 60_000);

/** The exact Boolean's result, a valid closed solid. */
function exact(a: HalfEdgeMesh, b: HalfEdgeMesh, op: BooleanOp): HalfEdgeMesh {
    const r = exactBoolean(a, b, op);
    if (r.kind !== 'exact') throw new Error(`refused at ${r.stage}: ${r.reason} — ${r.message}`);
    expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
    return r.mesh;
}

/** The outline `[x, z]` drawn at `y`, extruded by `depth` along +y. */
function prism(outline: ReadonlyArray<readonly [number, number]>, y: number, depth: number): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    addPolygonPrismShell(mesh, outline.map(([x, z]) => new Vector3(x, y, z)), -depth);
    expect(computeSignedVolume(mesh)).toBeGreaterThan(0);
    return mesh;
}

async function cylinder(center: readonly [number, number, number], axis: 'x' | 'z', r: number, height: number): Promise<HalfEdgeMesh> {
    const mesh = new HalfEdgeMesh();
    const [x, y, z] = center;
    await draw.cuboid(meshVerbContext(mesh), {
        base: { kind: 'sector', center: [x, y, z], rim: [x, y - r, z], normal: axis === 'x' ? [1, 0, 0] : [0, 0, 1], sweepDegrees: 360 }, height,
    });
    return mesh;
}

describe('exact Boolean: a ring whose slanted end lies in a slanted shoulder', () => {
    /** What lies above the plane z = 4 − x/5, whose height over the axis (x 5) is 3. */
    const above = () => prism([[0, 4], [10, 2], [10, 9], [0, 9]], 0, 10);
    const onAxis = (r: number, z: number, h: number) => cylinder([5, 5, z], 'z', r, h);

    for (const [inner, outer] of [[0.5, 2], [0.5, 1.5], [1, 2], [1.2, 2], [0.5, 2.5], [1.2, 1.8]] as const) {
        it(`radius ${inner} to ${outer}, off a shaft of radius 2 with one of radius 1 on it`, async () => {
            const shaft = exact(exact(await onAxis(2, 0, 6), above(), 'difference'), await onAxis(1, 1, 5), 'union');
            expect(computeSignedVolume(shaft)).toBeCloseTo(Math.PI * (4 * 3 + 3), 6);
            const ring = exact(exact(await onAxis(outer, 0, 6), above(), 'difference'), await onAxis(inner, -1, 8), 'difference');
            const cut = exact(shaft, ring, 'difference');
            const out = Math.min(outer, 2);
            expect(computeSignedVolume(cut)).toBeCloseTo(Math.PI * (15 - 3 * (out * out - inner * inner)), 6);
        }, 30_000);
    }
});

describe('exact Boolean: a cylinder ending in the slanted floor beside a step', () => {
    // A bar along x: a low part whose end slopes from x 0.08 at its top to
    // x 0.14 at z 0, and a higher part beside it whose end slopes the same
    // way further out. The two ends' planes are parallel.
    const LOW = 0.045, HIGH = 0.055, STEP = -0.025, SLOPE = 0.06 / 0.045;
    const low = () => prism([[0, 0], [0.14, 0], [0.08, LOW], [0, LOW]], -0.11, 0.11 + STEP);
    /** The higher part, its end sloping up from `foot` on z 0. */
    const high = (foot: number) => prism([[0, 0], [foot, 0], [foot - SLOPE * HIGH, HIGH], [0, HIGH]], STEP, -STEP);
    const bar = () => exact(low(), high(0.08 + SLOPE * HIGH), 'union');
    /** Past the low part's end plane. */
    const beyond = () => prism([[0.14 + SLOPE * 0.1, -0.1], [0.4, -0.1], [0.4, 0.1], [0.14 - SLOPE * 0.1, 0.1]], -0.2, 0.4);

    // The step's corner is 0.0320 from the axis; the cylinder reaches z 0 on the step's wall at 0.0354, the top there at 0.0391.
    for (const r of [0.03, 0.0325, 0.034, 0.0355, 0.036, 0.038, 0.042]) {
        it(`radius ${r}`, async () => {
            const wall = await cylinder([-0.01, -0.05, 0.025], 'x', r, 0.3);
            const cut = exact(bar(), exact(wall, beyond(), 'difference'), 'difference');
            // What goes is what the long cylinder takes of the bar with both parts ending in the low part's plane.
            const short = exact(low(), high(0.14), 'union');
            const gone = computeSignedVolume(short) - computeSignedVolume(exact(short, wall, 'difference'));
            const want = computeSignedVolume(bar()) - gone;
            expect(Math.abs(computeSignedVolume(cut) - want) / want).toBeLessThan(1e-6);
        });
    }

    it('the segment of the end left past the wall is not merged into the wall, whichever way rounding turns its corners', async () => {
        const cut = exact(bar(), exact(await cylinder([-0.01, -0.05, 0.025], 'x', 0.034, 0.3), beyond(), 'difference'), 'difference');
        // The floor's corner on the step, between two straight edges of the segment: its corners lie on one line.
        const corner = [...cut.vertices.values()].find((v) => v.position.distanceTo(new Vector3(0.08, STEP, LOW)) < 1e-9)!;
        expect(corner).toBeDefined();
        for (const off of [1e-8, -1e-8]) {
            const mesh = cut.clone();
            mesh.vertices.get(corner.id)!.position.z += off;
            unifyFlatFaces(mesh);
            expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
            const segments = [...mesh.faces.values()].filter((f) => {
                const sides = mesh.getFaceHalfEdges(f).map((h) => h.curve.type).sort().join();
                return sides === 'ellipse,line,line';
            });
            // The one past the wall, and the one left of the floor at its foot.
            expect(segments).toHaveLength(2);
        }
    });
});
