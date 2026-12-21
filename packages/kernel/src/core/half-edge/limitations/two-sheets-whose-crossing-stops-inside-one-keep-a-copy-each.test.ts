// Regression for docs/limitations/retired/two-sheets-whose-crossing-stops-inside-one-keep-a-copy-each.md
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../../math/linear';
import { HalfEdgeMesh, type Face } from '../HalfEdgeMesh';
import { validateMesh } from '../MeshValidator';
import { loadCommitImprint, type CommitImprintImpl } from '../CommitImprintCore';
import { handFace } from '../../math/CurveSurfaceIntersection.testutil';

// Decision 2026-10-20 ("Join them"): two crossing sheets share the
// line they cross along; built where both are divided (an X). Ruling
// 2026-11-28 ("share one line, re-split later"): where the crossing stops
// inside each sheet it is one wire lying in both (`SharedLines.ts`); where
// it divides one sheet and stops inside the other, that line is already an
// edge between two faces of the one sheet, so the copies stay apart (the
// ruling's re-split). Retired 2026-11-29.
let impl: CommitImprintImpl;
beforeAll(async () => { impl = (await loadCommitImprint()).COMMIT_IMPRINT_IMPL; }, 60_000);

const v3 = (x: number, y: number, z: number) => new Vector3(x, y, z);
const sheet = (mesh: HalfEdgeMesh, pts: Vector3[]): Face => handFace(mesh, pts, () => ({ kind: 'planar' }));

/** The edges (half-edge pairs) whose ends are at `p` and `q`. */
function edgesBetween(mesh: HalfEdgeMesh, p: Vector3, q: Vector3): number {
    let n = 0;
    for (const h of mesh.halfEdges.values()) {
        if (h.vertex.position.distanceTo(q) < 1e-9 && h.twin!.vertex.position.distanceTo(p) < 1e-9) n++;
    }
    return n;
}

function crossed(a: Vector3[], b: Vector3[]): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    sheet(mesh, a);
    const s = sheet(mesh, b);
    mesh.fromJSON(mesh.toJSON());
    impl.imprintCommitted(mesh, { faceIds: [s.id], vertexIds: mesh.getFaceVertices(mesh.faces.get(s.id)!).map((v) => v.id) });
    expect(validateMesh(mesh, undefined, { checkLoopMembership: true, checkFaceLiveness: true, checkRadialRing: true })).toEqual([]);
    return mesh;
}

describe('two sheets whose crossing stops inside one of them keep a copy of it each', () => {
    it('the crossing stopping inside each sheet is one wire, lying in both', () => {
        const mesh = crossed(
            [v3(0, -1, 0), v3(2, -1, 0), v3(2, 1, 0), v3(0, 1, 0)],
            [v3(-2, 0, -1), v3(1, 0, -1), v3(1, 0, 1), v3(-2, 0, 1)],
        );
        expect(edgesBetween(mesh, v3(0, 0, 0), v3(1, 0, 0))).toBe(1);
    }, 60_000);

    it('one divided, the other not: the edge between the divided sheet\'s faces and the other\'s wire stay two copies (re-split)', () => {
        const mesh = crossed(
            [v3(-2, -1, 0), v3(2, -1, 0), v3(2, 1, 0), v3(-2, 1, 0)],
            [v3(-1, 0, -1), v3(1, 0, -1), v3(1, 0, 1), v3(-1, 0, 1)],
        );
        expect(edgesBetween(mesh, v3(-1, 0, 0), v3(1, 0, 0))).toBe(2);
    }, 60_000);

    it('built: each divided by the other, the crossing is one edge with two uses', () => {
        const mesh = crossed(
            [v3(-1, -1, 0), v3(1, -1, 0), v3(1, 1, 0), v3(-1, 1, 0)],
            [v3(-1, 0, -1), v3(1, 0, -1), v3(1, 0, 1), v3(-1, 0, 1)],
        );
        expect(edgesBetween(mesh, v3(-1, 0, 0), v3(1, 0, 0))).toBe(2);
        expect(mesh.vertices.size).toBe(10);
    }, 60_000);
});
