/**
 * Two solids that overlap by a skin no thicker than a few welds, read as
 * touching (decided 2026-12-21, kernel issue "a solid pushed a few
 * millionths into another"). At that depth the overlap is the size of the
 * weld itself: "touching" and "cut by a thin skin" are both fair readings
 * of the input, and the exact engine, which must resolve the skin's ends
 * on both solids alike, can refuse it (a skin 3e-6 thick along a
 * cylinder's wall, at a weld of 7.5e-7: `classify:on-sense-unresolved`).
 * Read as a touch, the answer is the one for touching solids (decided
 * 2026-12-19: they stay apart): a difference leaves the first solid as it
 * is, a union keeps both, apart, and an intersection keeps nothing. A
 * skin lying wholly within the other solid is a union's other solid.
 *
 * The overlap is thin when no point of either solid's surface (its
 * vertices and its render triangles' corners) lies
 * inside the other deeper than the band, and the BSP engine's intersection
 * of the two holds no more than the band times the smaller surface. The
 * second test stands for the points the first does not sample: two bars
 * crossed hold none of each other's corners, and their intersection is a
 * block.
 *
 * Asked only after the exact engine has refused (`MeshBoolean.ts`).
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { meshUnionOfParts } from '../half-edge/DisjointShells';
import { shellBoundaryTest, shellClassifier } from '../half-edge/ExactSolidClassify';
import { emitCoreSoup } from '../half-edge/MeshGLEmit';
import { computeMassProperties } from '../half-edge/MassProperties';
import { computeSignedVolume } from '../half-edge/MeshValidator';
import { toleranceContext } from '../ToleranceContext';
import type { BooleanOp } from './Recombine';
import type { BooleanEngineReport, BooleanResult } from './MeshBoolean';
import { emptyResultDetail, exactPolicyRefusal } from './ExactBooleanPolicy';
import { subToleranceEdgeOn } from './OperandRepair';

/**
 * How deep an overlap is read as a touch, in welds: the imprint resolves a
 * cut three to four welds deep differently on the two solids (kernel issue
 * "a solid pushed a few millionths into another": slivers 1.3e-6 to 3e-6
 * thick at welds of 3.75e-7 to 1e-6).
 */
const TOUCH_DEPTH_WELDS = 4;

/** Render chords of the surfaces sampled, relative to the render sag. */
const SAMPLE_DEVIATION = { cap: Infinity, fraction: 0.01 } as const;

/**
 * Points on `mesh`'s surface: its vertices and its render triangles'
 * corners, which lie on the exact faces. (A face's centroid does not: on a
 * curved face it sits off the surface by the face's bulge.)
 */
function surfacePoints(mesh: HalfEdgeMesh): Vector3[] {
    const out = [...mesh.vertices.values()].map((v) => v.position.clone());
    const soup = emitCoreSoup(mesh, SAMPLE_DEVIATION);
    for (let i = 0; i < soup.positions.length; i += 3) out.push(new Vector3(soup.positions[i], soup.positions[i + 1], soup.positions[i + 2]));
    return out;
}

/**
 * Where `pts` stand against `other`: `'deep'` when one is inside it
 * deeper than `band`, else whether every one is inside it or on its
 * boundary (`within`); `null` when a point cannot be classified.
 */
function against(pts: readonly Vector3[], other: HalfEdgeMesh, band: number): 'deep' | { within: boolean } | null {
    const classify = shellClassifier(other);
    const on = shellBoundaryTest(other, { tol: band });
    if (typeof on === 'string') return null;
    let within = true;
    for (const p of pts) {
        if (on.on(p)) continue;
        const c = classify(p);
        if (c.kind !== 'classified') return null;
        if (c.side === 'in') return 'deep';
        within = false;
    }
    return { within };
}

/**
 * The answer of `op` on `a` and `b` read as touching, when they overlap by
 * no more than {@link TOUCH_DEPTH_WELDS} welds: a mesh, or `'empty'` for
 * nothing kept; `null` when the overlap is deeper, or cannot be read.
 * `intersect` is the BSP engine's intersection, for the volume test.
 * @internal
 */
export function thinOverlapTouch(
    a: HalfEdgeMesh, b: HalfEdgeMesh, op: BooleanOp,
    intersect: (a: HalfEdgeMesh, b: HalfEdgeMesh) => HalfEdgeMesh | 'empty' | null,
): HalfEdgeMesh | 'empty' | null {
    if (!(computeSignedVolume(a) > 0) || !(computeSignedVolume(b) > 0)) return null;
    const band = TOUCH_DEPTH_WELDS * toleranceContext.linear;
    const aInB = against(surfacePoints(a), b, band);
    if (aInB === null || aInB === 'deep') return null;
    const bInA = against(surfacePoints(b), a, band);
    if (bInA === null || bInA === 'deep') return null;
    const common = intersect(a, b);
    if (common === null) return null;
    if (common !== 'empty') {
        const areas = [a, b].map((m) => computeMassProperties(m).shells.reduce((s, r) => s + r.area, 0));
        if (!(computeSignedVolume(common) <= band * Math.min(...areas))) return null;
    }
    if (op === 'intersection') return 'empty';
    if (op === 'difference') return aInB.within ? 'empty' : copyOf(a);
    if (bInA.within) return copyOf(a);
    if (aInB.within) return copyOf(b);
    return meshUnionOfParts(copyOf(a), [copyOf(b)]);
}

/**
 * {@link thinOverlapTouch} as the Boolean's answer after the exact engine
 * refused (`engine`); `null` where the refusal is a policy's or an
 * input's, or the solids overlap deeper. `intersect` is the BSP engine's.
 * @internal
 */
export function thinOverlapAnswer(
    a: HalfEdgeMesh, b: HalfEdgeMesh, op: BooleanOp, engine: BooleanEngineReport,
    intersect: (a: HalfEdgeMesh, b: HalfEdgeMesh) => BooleanResult,
): BooleanResult | null {
    const code = engine.exactRefusal;
    if (code?.startsWith('skip:') || exactPolicyRefusal(code) || subToleranceEdgeOn(a, b) || subToleranceEdgeOn(b, a)) return null;
    const touch = thinOverlapTouch(a, b, op, (p, q) => {
        const r = intersect(p, q);
        return r.ok ? r.mesh : r.reason === 'empty-result' ? 'empty' : null;
    });
    if (touch === 'empty') return { ok: false, reason: 'empty-result', detail: emptyResultDetail(op) };
    return touch && { ok: true, mesh: touch, engine: { used: 'exact', exactMs: engine.exactMs } };
}

function copyOf(mesh: HalfEdgeMesh): HalfEdgeMesh {
    return mesh.clone();
}
