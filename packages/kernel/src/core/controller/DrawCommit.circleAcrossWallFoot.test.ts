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
 * without the wall.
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

/** The floor rectangle's area, before the circle. */
function floorArea(): number {
    return groundAreas(fixture(FLOOR_ALONE))[0];
}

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
        it(`center (${circle[0]}, ${circle[1]}), radius ${circle[2]}: valid, and the floor divided as without the wall`, () => {
            const withWall = draw(WALL_ON_FLOOR, circle);
            const alone = groundAreas(draw(FLOOR_ALONE, circle));
            const got = groundAreas(withWall);
            // Every piece is one the floor alone has.
            const left = [...alone];
            for (const a of got) {
                const i = left.findIndex((b) => Math.abs(a - b) <= 1e-6 * Math.max(1, b));
                expect(i, `a ground face of area ${a} that the floor alone does not have (${alone.join(', ')})`).toBeGreaterThanOrEqual(0);
                left.splice(i, 1);
            }
            // The floor's own pieces are all there.
            const floor = floorArea();
            const inside = got.filter((a) => a < floor - 1e-6);
            expect(inside.reduce((s, a) => s + a, 0)).toBeCloseTo(floor, 6);
            // The wall keeps its area.
            expect(wallArea(withWall)).toBeCloseTo(wallArea(fixture(WALL_ON_FLOOR)), 6);
        }, 60_000);
    }
});
