/**
 * A curved face the command moved whole, keeping its id (a move of an
 * existing dome), is cut against every face its surface now crosses, not
 * only those near its edges: lowered through a small plate, the dome
 * crosses it in a circle inside both, far from the dome's rim (review of
 * kernel PR 893, https://github.com/commonplace-technologies/kernel/pull/893).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { buildBrepShell, isBrepShellRefusal } from './BrepShellBuilder';
import { commitImprintImplOrNull, loadCommitImprint } from './CommitImprintCore';
import type { NurbsSurfaceBicubic } from '../math/NurbsSurfaceMath';
import './TrimmedPatch';

const C = -1.5, A = 1, ZF = -1.45, S = 0.3;
const zq = (t: number) => A * t * t;
const zz = (x: number, y: number) => C + zq(x) + zq(y);
function cubicOfQuadratic(f: (t: number) => number, t0: number, t1: number): number[] {
    const q0 = f(t0), q2 = f(t1), q1 = 2 * f((t0 + t1) / 2) - (q0 + q2) / 2;
    return [q0, (q0 + 2 * q1) / 3, (2 * q1 + q2) / 3, q2];
}
function patch(): NurbsSurfaceBicubic {
    const Z = cubicOfQuadratic(zq, -1, 1);
    const controls: Vector3[] = [], weights: number[] = [];
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) { controls.push(new Vector3(-1 + (2 * i) / 3, -1 + (2 * j) / 3, C + Z[i] + Z[j])); weights.push(1); }
    return { degreeU: 3, degreeV: 3, uCount: 4, vCount: 4, controls, weights, knotsU: [0, 0, 0, 0, 1, 1, 1, 1], knotsV: [0, 0, 0, 0, 1, 1, 1, 1] };
}
function onPatch(p: [number, number], q: [number, number]) {
    const lerp = (k: 0 | 1, t: number) => p[k] + t * (q[k] - p[k]);
    const Z = cubicOfQuadratic((t) => zz(lerp(0, t), lerp(1, t)), 0, 1);
    const c = [0, 1, 2, 3].map((i) => new Vector3(lerp(0, i / 3), lerp(1, i / 3), Z[i]));
    return { type: 'rational-bezier-cubic' as const, controls: [c[0], c[1], c[2], c[3]] as const, weights: [1, 1, 1, 1] as const };
}
function build() {
    const mesh = new HalfEdgeMesh();
    const plate = buildBrepShell(mesh, {
        vertices: [[-S, -S], [S, -S], [S, S], [-S, S]].map(([x, y]) => new Vector3(x, y, ZF)),
        edges: [0, 1, 2, 3].map((i) => ({ from: i, to: (i + 1) % 4 })),
        faces: [{ surface: { kind: 'planar' }, loops: [[0, 1, 2, 3].map((edge) => ({ edge, reversed: false }))] }],
    } as never);
    if (isBrepShellRefusal(plate)) throw new Error(plate.detail);
    const before = new Set(mesh.vertices.keys());
    const XY: Array<[number, number]> = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
    const dome = buildBrepShell(mesh, {
        vertices: XY.map(([x, y]) => new Vector3(x, y, zz(x, y))),
        edges: [0, 1, 2, 3].map((i) => ({ from: i, to: (i + 1) % 4, curve: onPatch(XY[i], XY[(i + 1) % 4]) })),
        faces: [{ surface: { kind: 'trimmed-patch', patch: { kind: 'nurbs-surface-bicubic', surface: patch() }, reversed: false },
            loops: [[0, 1, 2, 3].map((edge) => ({ edge, reversed: false }))] }],
    } as never);
    if (isBrepShellRefusal(dome)) throw new Error(dome.detail);
    return { mesh, domeVerts: [...mesh.vertices.keys()].filter((id) => !before.has(id)) };
}
describe('a curved face moved in place', () => {
    beforeAll(async () => { await loadCommitImprint(); });
    it('cuts a plate its interior dips through', () => {
        const { mesh, domeVerts } = build();
        commitImprintImplOrNull()!.imprintCommitted(mesh, { vertexIds: domeVerts, faceIds: [] });
        expect(mesh.faces.size).toBe(4);
    });
});
