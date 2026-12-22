/**
 * The verb fuzzer's soup measure: the volume a closed mesh's render
 * triangles bound, the measure `VerbFuzzer.ts` checks the kernel's
 * volume and each verb's volume bounds against.
 * @internal
 */
import type { HalfEdgeMesh } from '../../../../../packages/kernel/src/core/half-edge/HalfEdgeMesh';
import { halfEdgeToMeshGL, type MeshGLGridReport } from '../../../../../packages/kernel/src/core/half-edge/MeshGLConverter';
import type { DeviationRule } from '../../../../../packages/kernel/src/core/half-edge/RenderDeviation';

/**
 * Chords at a hundredth of each surface's render sag: the soup's volume within about 1e-4 of the surface's (a solid about as thick as its curves are big).
 * @internal
 */
export const FINE_SOUP = { cap: Infinity, fraction: 0.01 } as const;

/**
 * The volume a closed mesh bounds, summed over its surface's triangles
 * (the composer's soup, which follows every curve to the render sag): a
 * measure independent of the kernel's own (`computeSignedVolume`, which
 * reads a polyhedral shell's corners and a curved one's face moments).
 * Summed on the soup's float64 positions (the converter's report), about
 * the center of their box: the soup's own float32 copy rounds a corner
 * by up to 2⁻²⁴ of its distance from the origin, which on a wall a few
 * millionths thick is a few percent of its volume (a soak find, November 2026).
 * @internal
 */
export function soupVolume(mesh: HalfEdgeMesh, deviation: DeviationRule = FINE_SOUP): number {
    // A step reads the same shells' soup several times: the pull check's
    // volume and shells, the measure check, the next step's "before". Each
    // soup of a curved model takes seconds, so a run keeps the last few,
    // keyed by the saved mesh and the sag (cleared per run: `clearSoupMemo`).
    const key = JSON.stringify(mesh.toJSON()) + JSON.stringify(deviation);
    const known = SOUP_MEMO.get(key);
    if (known !== undefined) return known;
    const v = soupVolumeOnce(mesh, deviation);
    SOUP_MEMO.set(key, v);
    if (SOUP_MEMO.size > SOUP_MEMO_SIZE) SOUP_MEMO.delete(SOUP_MEMO.keys().next().value!);
    return v;
}

/** The soups `soupVolume` read last in this run, by saved mesh and sag. */
const SOUP_MEMO = new Map<string, number>();
const SOUP_MEMO_SIZE = 8;

function soupVolumeOnce(mesh: HalfEdgeMesh, deviation: DeviationRule): number {
    const report: MeshGLGridReport = { gridFaceIds: new Set() };
    const g = halfEdgeToMeshGL(mesh, 0, undefined, undefined, report, deviation);
    const P = report.positions ?? Array.from(g.vertProperties);
    const T = g.triVerts;
    const n = report.positions ? 3 : g.numProp;
    const lo = [Infinity, Infinity, Infinity];
    const hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i + 2 < P.length; i += n) {
        for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], P[i + k]); hi[k] = Math.max(hi[k], P[i + k]); }
    }
    const [ox, oy, oz] = lo.map((l, k) => (l + hi[k]) / 2);
    let v6 = 0;
    for (let i = 0; i < T.length; i += 3) {
        const a = T[i] * n, b = T[i + 1] * n, c = T[i + 2] * n;
        const ax = P[a] - ox, ay = P[a + 1] - oy, az = P[a + 2] - oz;
        const bx = P[b] - ox, by = P[b + 1] - oy, bz = P[b + 2] - oz;
        const cx = P[c] - ox, cy = P[c + 1] - oy, cz = P[c + 2] - oz;
        v6 += ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
    }
    return v6 / 6;
}

/**
 * Forget the soups read so far: a run starts from a fresh document, and
 * another test in the worker may have changed what a soup reads.
 * @internal
 */
export function clearSoupMemo(): void {
    SOUP_MEMO.clear();
}
