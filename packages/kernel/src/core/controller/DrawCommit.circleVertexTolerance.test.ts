/**
 * Kernel issue 897: a circle on the ground whose arc division points fall
 * 1.2e-4 from the floor's far edge. The arc's division point is welded
 * onto the crossing, and that vertex keeps the gap as its own tolerance
 * (ADR-126 D8). The plane's arrangement welded only within its own
 * tolerance, so it refused the ground and the disc outside the floor
 * was left without a face.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { SnapshotCommand } from '../commands/MeshCommands';
import { computeFaceSurfaceArea } from '../half-edge/FaceArea';
import { flatFaceNormal } from '../half-edge/FaceRegion';
import { commitCircle } from './DrawCommit';
import { commitAndCheck, loadSoakFindChecks } from './soakFindChecks.testutil';
import { FLOOR_ALONE } from './DrawCommit.circleAcrossWallFoot.testutil';

function groundAreas(mesh: HalfEdgeMesh): number[] {
    const onGround = (f: Face): boolean => {
        const n = flatFaceNormal(mesh, f);
        return n !== null && Math.abs(n.z) > 0.99 && mesh.getFaceVertices(f).every((v) => Math.abs(v.position.z) < 1e-9);
    };
    return [...mesh.faces.values()].filter(onGround).map((f) => computeFaceSurfaceArea(mesh, f)).sort((a, b) => a - b);
}

function draw(x: number, y: number, r: number): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    mesh.fromJSON(FLOOR_ALONE);
    commitAndCheck(mesh, [() => new SnapshotCommand(mesh, () => {
        commitCircle(mesh, null, new Vector3(x, y, 0), r, new Vector3(0, 0, 1));
    }, 'Create circle')]);
    return mesh;
}

beforeAll(loadSoakFindChecks, 60_000);

describe('a circle whose arc ends fall within a vertex tolerance of a floor edge', () => {
    it('fills the disc outside the floor, and keeps both floor pieces', () => {
        const mesh = draw(-4.603413701057434, 1.4730219841003418, 2.8211937189102176);
        const areas = groundAreas(mesh);
        expect(areas).toHaveLength(3);
        expect(areas[0]).toBeCloseTo(3.5360, 3);
        expect(areas[1]).toBeCloseTo(5.8821, 3);
        expect(areas[2]).toBeCloseTo(19.1222, 3);
    }, 60_000);
});
