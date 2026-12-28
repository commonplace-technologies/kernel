/**
 * The push of a freeform face that folds back over itself along the push
 * (ABC 00067659 and five more imported parts): the part that faces along it
 * is pushed, the parts that lean back stay with the solid. The part here is
 * an arch whose sides lean out past upright: its outline is one cubic
 * Bézier over a flat bottom, so where it turns, and the volume a push adds
 * or removes, are known in closed form.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { meshVerbContext, type MeshHostContext } from '../commands/MeshHistory';
import { _resetMeshPostconditionGate, setMeshPostconditionGate, setMeshPostconditionRefusalHandler } from '../commands/MeshPostconditionGate';
import { loadKernel } from '../kernelLoad';
import { computeMassProperties } from '../kernelApi';
import { pushFaceVerb } from '../verbs/offsetVerb';
import { buildBrepShell, isBrepShellRefusal } from './BrepShellBuilder';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { lineTrim } from './TrimmedNurbsFace.testutil';

/** The arch's outline in `(x, z)`: its sides run out to `x = -0.0708…` and back in to 0 and 1. */
const OUTLINE: ReadonlyArray<readonly [number, number]> = [[0, 0], [-0.6, 1.6], [1.6, 1.6], [1, 0]];
const bezier = (k: 0 | 1, t: number): number => {
    const s = 1 - t, c = OUTLINE.map((p) => p[k]);
    return s * s * s * c[0] + 3 * s * s * t * c[1] + 3 * s * t * t * c[2] + t * t * t * c[3];
};
/** Where the outline is upright: `5.6 t² − 5.6 t + 0.6 = 0`. */
const TURN = (5.6 - Math.sqrt(5.6 * 5.6 - 4 * 5.6 * 0.6)) / 11.2;
/** The width between its two upright points, which a push up or down sweeps, one deep. */
const WIDTH = bezier(0, 1 - TURN) - bezier(0, TURN);

function arch(scale: number): { ctx: MeshHostContext; mesh: HalfEdgeMesh; face: Face } {
    const mesh = new HalfEdgeMesh();
    const at = (x: number, y: number, z: number) => new Vector3(x, y, z).multiplyScalar(scale);
    const row = (y: number) => OUTLINE.map(([x, z]) => at(x, y, z));
    // The patch's u runs along the outline, v along y.
    const controls = OUTLINE.flatMap(([x, z]) => [0, 1, 2, 3].map((j) => at(x, j / 3, z)));
    const surface = { kind: 'trimmed-patch' as const, patch: { kind: 'rational-bezier-bicubic-patch' as const, controls, weights: controls.map(() => 1) }, reversed: false };
    const r = buildBrepShell(mesh, {
        vertices: [at(0, 0, 0), at(1, 0, 0), at(1, 1, 0), at(0, 1, 0)],
        edges: [
            { from: 0, to: 1, curve: { type: 'bezier-cubic', controls: row(0) as [Vector3, Vector3, Vector3, Vector3] } },
            { from: 1, to: 2 },
            { from: 3, to: 2, curve: { type: 'bezier-cubic', controls: row(1) as [Vector3, Vector3, Vector3, Vector3] } },
            { from: 0, to: 3 },
            { from: 0, to: 1 },
            { from: 3, to: 2 },
        ],
        faces: [
            { surface, loops: [[
                { edge: 0, reversed: false, paramTrim: lineTrim([0, 0], [1, 0]) },
                { edge: 1, reversed: false, paramTrim: lineTrim([1, 0], [1, 1]) },
                { edge: 2, reversed: true, paramTrim: lineTrim([1, 1], [0, 1]) },
                { edge: 3, reversed: true, paramTrim: lineTrim([0, 1], [0, 0]) },
            ]] },
            { surface: { kind: 'planar' }, loops: [[{ edge: 4, reversed: false }, { edge: 0, reversed: true }]] },
            { surface: { kind: 'planar' }, loops: [[{ edge: 2, reversed: false }, { edge: 5, reversed: true }]] },
            { surface: { kind: 'planar' }, loops: [[{ edge: 3, reversed: false }, { edge: 5, reversed: false }, { edge: 1, reversed: true }, { edge: 4, reversed: true }]] },
        ],
    });
    if (isBrepShellRefusal(r)) throw new Error(r.detail);
    return { ctx: meshVerbContext(mesh), mesh, face: [...mesh.faces.values()].find((f) => f.surface.kind === 'trimmed-patch')! };
}

beforeAll(async () => { await loadKernel(); }, 60_000);
beforeEach(() => {
    setMeshPostconditionGate(true);
    setMeshPostconditionRefusalHandler(() => {});
});
afterEach(() => { _resetMeshPostconditionGate(); });

describe.each([1, 0.01, 250])('a push along which a freeform face folds back, scale %s', (scale) => {
    it.each([0.3, 0.05, -0.05, -0.3])('pushed %s, the part between its upright lines moves', async (d) => {
        const { ctx, mesh, face } = arch(scale);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        const before = computeMassProperties(mesh).volume;
        const r = await pushFaceVerb(ctx, { faceId: face.id, distance: d * scale });
        expect(r.ok ? null : r.error).toBeNull();
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        const change = (computeMassProperties(mesh).volume - before) / scale ** 3;
        // Out: the whole band is new. In: the wall at the upright lines stands outside the solid, by what the lean leaves open under it.
        if (d > 0) expect(change).toBeCloseTo(WIDTH * d, 5);
        else expect(change).toBeCloseTo(-removed(-d), 5);
        // No facets: the arch in at most three pieces, its walls, and the flat faces.
        expect(mesh.faces.size).toBeLessThanOrEqual(12);
    }, 60_000);
});

/**
 * The area under the outline less that under the part between its upright
 * points lowered by `d`, one deep: per column `x`, what lies above the
 * lowered top and inside the arch.
 */
function removed(d: number): number {
    const n = 20_000;
    const heights = (x: number): number[] => {
        const out: number[] = [];
        for (const [a, b] of [[0, TURN], [TURN, 1 - TURN], [1 - TURN, 1]]) {
            let lo = a, hi = b;
            const rising = bezier(0, b) > bezier(0, a);
            if ((bezier(0, a) - x) * (bezier(0, b) - x) > 0) continue;
            for (let i = 0; i < 60; i++) { const m = (lo + hi) / 2; if (bezier(0, m) < x === rising) lo = m; else hi = m; }
            out.push(bezier(1, (lo + hi) / 2));
        }
        return out.sort((p, q) => p - q);
    };
    const x0 = bezier(0, TURN);
    let sum = 0;
    for (let i = 0; i < n; i++) {
        const z = heights(x0 + ((i + 0.5) / n) * WIDTH), top = z[z.length - 1], low = z.length > 1 ? z[0] : 0;
        sum += Math.min(d, top - low);
    }
    return (sum / n) * WIDTH;
}
