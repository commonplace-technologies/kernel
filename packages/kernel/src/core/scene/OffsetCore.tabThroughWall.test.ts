/**
 * A push that would slide a wall's edge through the wall's far side does
 * not leave a figure-eight wall (the verb fuzzer, 2026-11-17;
 * `test-models/kernel/verb-fuzz-tab-wall.json`).
 *
 * Box B stands on box A's side, its bottom above A's bottom, and its
 * bottom face meets A's wall along one edge. Pushing that bottom face
 * down slides the edge down inside A's wall. Once the edge passes A's
 * bottom edge, A's wall is a figure eight: two of its edges cross its
 * bottom edge, the tab below winds against the wall above, and the
 * composer's soup of the solid is no surface (the fuzzer's soup enclosed
 * 6.84 where the solid holds 4.03). Every validator rule passed it, so the
 * slide committed it. Rule 8g now reports it, the slide's check fails, and
 * the push takes its rigid fallback (the face extruded on new walls).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { halfEdgeToMeshGL } from '../half-edge/MeshGLConverter';
import { selfCrossingOuterLoops } from '../half-edge/SelfCrossingLoop';
import { composeAssemblySyncIfReady, loadBooleanComposer } from '../bsp/BooleanComposer.testutil';
import { loadRailSweep } from './railSweepLoader';
import { applyFaceOffset, type OffsetNotice } from './OffsetCore';

beforeAll(async () => {
    await loadBooleanComposer();
    await loadRailSweep(); // the kernel's Boolean composes a committed push
}, 30_000);

type V3 = [number, number, number];
function box(min: V3, max: V3): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    addCuboidShell(m, { min: new Vector3(...min), max: new Vector3(...max) });
    return m;
}

/** A's wall x = 2 spans z 0.5 to 1.5; B stands beside it from z = 1 to 2. Volume 4.5. */
function steppedSolid(): HalfEdgeMesh {
    return composeAssemblySyncIfReady(
        [box([0, 0, 0.5], [2, 2, 1.5]), box([2, 0.5, 1], [3, 1, 2])],
        [],
        { analyticRetag: false },
    )!.mesh;
}

function bottomOfB(mesh: HalfEdgeMesh): Face {
    for (const face of mesh.faces.values()) {
        const vs = mesh.getFaceVertices(face).map((v) => v.position);
        if (vs.every((p) => Math.abs(p.z - 1) < 1e-9 && p.x > 2 - 1e-9)) return face;
    }
    throw new Error('no bottom face on B');
}

/** The signed volume the composer's triangle soup of `mesh` encloses. */
function soupVolume(mesh: HalfEdgeMesh): number {
    const { vertProperties: P, triVerts: T } = halfEdgeToMeshGL(mesh, 0);
    let v = 0;
    for (let k = 0; k < T.length; k += 3) {
        const a = 3 * T[k], b = 3 * T[k + 1], c = 3 * T[k + 2];
        v += (P[a] * (P[b + 1] * P[c + 2] - P[b + 2] * P[c + 1])
            - P[a + 1] * (P[b] * P[c + 2] - P[b + 2] * P[c])
            + P[a + 2] * (P[b] * P[c + 1] - P[b + 1] * P[c])) / 6;
    }
    return v;
}

function push(distance: number): { mesh: HalfEdgeMesh; applied: boolean; codes: string[] } {
    const mesh = steppedSolid();
    const face = bottomOfB(mesh);
    const codes: string[] = [];
    const r = applyFaceOffset(mesh, {
        faceId: face.id, distance, shear: new Vector3(), startState: mesh.toJSON(), operandSign: () => '+1',
    }, { notify: (n: OffsetNotice) => { codes.push(n.code); }, formatDistance: (d) => String(d) });
    return { mesh, applied: r.applied, codes };
}

describe('Offset push — a wall edge does not slide through the wall\'s far side', () => {
    it('the stepped solid is valid before the push', () => {
        const mesh = steppedSolid();
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(computeSignedVolume(mesh)).toBeCloseTo(4.5, 9);
    });

    it.each([0.4, 1.5])('pushed down %s, the solid is valid and its soup holds its volume', (d) => {
        const { mesh, applied, codes } = push(d);
        expect(codes).toEqual([]);
        expect(applied).toBe(true);
        expect(selfCrossingOuterLoops(mesh)).toEqual([]);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(computeSignedVolume(mesh)).toBeCloseTo(4.5 + 0.5 * d, 9);
        expect(soupVolume(mesh)).toBeCloseTo(4.5 + 0.5 * d, 5);
    });
});
