/**
 * Tool soak seed 23 (2026-12-20): a circle drawn on the ground across a
 * floor rectangle and the foot of a wall that stands on the ground with
 * its foot lying on the floor (from a point inside the floor to its far
 * edge). The ground plane has an edge leaving it, so the circle's three
 * arcs go to the legacy cutter (`makeArcEdgeWithCrossings`). It split the
 * foot where the arc crosses it and chained the arc through that point,
 * so the floor's pieces met the wall there, and the face the arc divided
 * was threaded round the wall's far side: a "planar" face 9 units off its
 * plane, or, for other circles, valid floor pieces of the wrong area. The
 * foot is still split, and the arc now passes it, as a straight line
 * drawn across the foot does: the floor is divided as it would be
 * without the wall. The disc outside the floor then had no face: the
 * plane's arrangement refused the arc running through a point of the
 * foot, and where the foot ran on across the part outside the floor, no
 * ring order at the floor's edge could thread the floor, that part and
 * the wall. A fill now leaves those foot edges out of its arrangement,
 * and parts the wall from the floor's edge at the point where it only
 * touches it (`FootOnEdge.ts`; ADR-034 property 5). The ground's
 * faces are then the floor alone's, except that where the wall, apart
 * now, lies across a new piece of the floor from edge to edge, the
 * commit's imprint draws its foot there as a line (two copies, as for any
 * sheet crossing a face), dividing that piece in two.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { SnapshotCommand } from '../commands/MeshCommands';
import { computeFaceSurfaceArea } from '../half-edge/FaceArea';
import { flatFaceNormal } from '../half-edge/FaceRegion';
import { commitCircle } from './DrawCommit';
import { commitAndCheck, loadSoakFindChecks } from './soakFindChecks.testutil';
import { FLOOR_ALONE, WALL_ON_FLOOR } from './DrawCommit.circleAcrossWallFoot.testutil';


/** Center x, center y, radius: the soak's circle, then others across the foot. */
const CIRCLES: ReadonlyArray<[number, number, number]> = [
    [-5.5, -5.5, 8.398517480366062], // through the floor's corner, as the soak drew it
    [-5.5, -5.5, 8.2],
    [-4, -5, 7.5],
    [-6, 2, 2.4],
    [-3, 0, 1.6],
    [-2, 2, 2.2],
    [-3.7, 2.2, 1],
];

/** The areas of the faces lying on the ground, after the circle. */
function groundAreas(mesh: HalfEdgeMesh): number[] {
    const onGround = (f: Face): boolean => {
        const n = flatFaceNormal(mesh, f);
        return n !== null && Math.abs(n.z) > 0.99 && mesh.getFaceVertices(f).every((v) => Math.abs(v.position.z) < 1e-9);
    };
    return [...mesh.faces.values()].filter(onGround).map((f) => computeFaceSurfaceArea(mesh, f)).sort((a, b) => a - b);
}

/** Whether `pieces` fall into groups whose areas sum to `wholes`, one group each. */
function groupInto(pieces: readonly number[], wholes: readonly number[]): boolean {
    if (wholes.length === 0) return pieces.length === 0;
    const [w, ...rest] = wholes;
    const n = pieces.length;
    for (let mask = 1; mask < 1 << n; mask++) {
        let sum = 0;
        for (let i = 0; i < n; i++) if (mask & (1 << i)) sum += pieces[i];
        if (Math.abs(sum - w) > 1e-6 * Math.max(1, w)) continue;
        if (groupInto(pieces.filter((_, i) => !(mask & (1 << i))), rest)) return true;
    }
    return false;
}

function fixture(json: unknown): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    mesh.fromJSON(json);
    return mesh;
}

/** The area of the one face standing up (the wall). */
function wallArea(mesh: HalfEdgeMesh): number {
    const walls = [...mesh.faces.values()].filter((f) => Math.abs(flatFaceNormal(mesh, f)?.z ?? 1) < 0.01);
    expect(walls).toHaveLength(1);
    return computeFaceSurfaceArea(mesh, walls[0]);
}

function draw(json: unknown, [x, y, r]: readonly [number, number, number]): HalfEdgeMesh {
    const mesh = fixture(json);
    commitAndCheck(mesh, [() => new SnapshotCommand(mesh, () => {
        commitCircle(mesh, null, new Vector3(x, y, 0), r, new Vector3(0, 0, 1));
    }, 'Create circle')]);
    return mesh;
}

beforeAll(loadSoakFindChecks, 60_000);

describe('a circle drawn across the foot of a wall standing on a floor', () => {
    for (const circle of CIRCLES) {
        it(`center (${circle[0]}, ${circle[1]}), radius ${circle[2]}: valid, and the ground covered as without the wall`, () => {
            const withWall = draw(WALL_ON_FLOOR, circle);
            const alone = groundAreas(draw(FLOOR_ALONE, circle));
            const got = groundAreas(withWall);
            // The pieces are the floor alone's, the disc outside the floor
            // included; one may be divided along the foot.
            expect(got.length).toBeGreaterThanOrEqual(alone.length);
            expect(groupInto(got, alone), `${got.join(', ')} as ${alone.join(', ')}`).toBe(true);
            // The wall keeps its area.
            expect(wallArea(withWall)).toBeCloseTo(wallArea(fixture(WALL_ON_FLOOR)), 6);
        }, 60_000);
    }
});
