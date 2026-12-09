/**
 * ADR-127 — a hand-built trimmed patch on a NURBS surface of degree
 * (3, 5): a bump trimmed to a square of its domain, optionally with a
 * square hole, as `TrimmedNurbsFace.testutil.ts` builds for a bicubic.
 * Its edges are the surface's own iso-curves, of degree 3 along u and 5
 * along v (`bezier-general`), cut by de Casteljau: exact.
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdgeMesh } from './HalfEdgeMesh';
import { buildBrepShell, isBrepShellRefusal, type BrepEdgeUse, type BrepShellSpec } from './BrepShellBuilder';
import type { EdgeCurve } from './EdgeCurve';
import type { FaceSurface, NurbsSurfaceFaceSurface } from './FaceSurface';
import type { NurbsSurface } from '../math/NurbsSurfaceMath';
import { splitBezierKindAt } from '../math/BezierKindSplit';
import { lineTrim } from './TrimmedNurbsFace.testutil';
import type { ParametricTrimCurve } from './ParametricTrim';

const P = 3, Q = 5;
/** The bump's side.
 * @internal */
export const SIZE = 10;
/** The hole the fixture cuts, in `(u, v)`.
 * @internal */
export const HOLE: [number, number] = [0.4, 0.6];

/** A single-span (3, 5) bump over `[0, SIZE]²`: no bicubic holds it (its v-rows are quintics).
 * @internal */
export function generalBump(): NurbsSurface {
    const controls: Vector3[] = [];
    for (let i = 0; i <= P; i++) for (let j = 0; j <= Q; j++) {
        const hu = i === 0 || i === P ? 0 : 1, hv = [0, 1, -1, 2, 1, 0][j];
        controls.push(new Vector3((SIZE * i) / P, (SIZE * j) / Q, 2 * hu * hv + 0.3 * i * (1 - j / Q)));
    }
    const k = (d: number) => [...Array(d + 1).fill(0), ...Array(d + 1).fill(1)];
    return { degreeU: P, degreeV: Q, countU: P + 1, countV: Q + 1, controls, weights: controls.map(() => 1), knotsU: k(P), knotsV: k(Q) };
}

function casteljau(pts: readonly Vector3[], t: number): Vector3 {
    const a = pts.map((q) => q.clone());
    for (let r = 1; r < a.length; r++) for (let i = 0; i < a.length - r; i++) a[i].lerp(a[i + 1], t);
    return a[0];
}

/** The bump's point at `(u, v)`, by de Casteljau.
 * @internal */
export function generalBumpPoint(s: NurbsSurface, u: number, v: number): Vector3 {
    const rows = Array.from({ length: P + 1 }, (_, i) => casteljau(s.controls.slice(i * (Q + 1), (i + 1) * (Q + 1)), v));
    return casteljau(rows, u);
}

/** The iso-curve `v = c` (along u, degree 3) or `u = c` (along v, degree 5) over `[a, b]`. */
function iso(s: NurbsSurface, dir: 'u' | 'v', c: number, a: number, b: number): EdgeCurve {
    const ctrl = dir === 'u'
        ? Array.from({ length: P + 1 }, (_, i) => casteljau(s.controls.slice(i * (Q + 1), (i + 1) * (Q + 1)), c))
        : Array.from({ length: Q + 1 }, (_, j) => casteljau(Array.from({ length: P + 1 }, (__, i) => s.controls[i * (Q + 1) + j]), c));
    let curve: EdgeCurve = { type: 'bezier-general', controls: ctrl };
    curve = splitBezierKindAt(curve, b)[0];
    curve = splitBezierKindAt(curve, a / b)[1];
    return curve;
}

function reversedCurve(c: EdgeCurve): EdgeCurve {
    if (c.type !== 'bezier-general') throw new Error('fixture');
    return { type: 'bezier-general', controls: [...c.controls].reverse() };
}

function reverseTrim(t: ParametricTrimCurve): ParametricTrimCurve {
    const p = t.pieces[0];
    return { ...t, pieces: [{ controls: [...p.controls].reverse() as unknown as typeof p.controls, weights: [...p.weights].reverse() as unknown as typeof p.weights }] };
}

/** Build the trimmed bump into `mesh`; throws on a refusal.
 * @internal */
export function buildGeneralBump(mesh: HalfEdgeMesh, hole: boolean): { nurbs: NurbsSurface; face: Face } {
    const nurbs = generalBump();
    const patch: NurbsSurfaceFaceSurface = { kind: 'nurbs-surface', surface: nurbs };
    const surface: FaceSurface = { kind: 'trimmed-patch', patch, reversed: false };
    const vertices: Vector3[] = [];
    const edges: BrepShellSpec['edges'][number][] = [];
    const rect = (a: number, b: number, cw: boolean): BrepEdgeUse[] => {
        const corners: [number, number][] = [[a, a], [b, a], [b, b], [a, b]];
        const base = vertices.length;
        for (const [u, v] of corners) vertices.push(generalBumpPoint(nurbs, u, v));
        const sides = [iso(nurbs, 'u', a, a, b), iso(nurbs, 'v', b, a, b), reversedCurve(iso(nurbs, 'u', b, a, b)), reversedCurve(iso(nurbs, 'v', a, a, b))];
        const ids = sides.map((curve, k) => edges.push({ from: base + k, to: base + ((k + 1) % 4), curve }) - 1);
        const uses: BrepEdgeUse[] = ids.map((edge, k) => ({ edge, reversed: false, paramTrim: lineTrim(corners[k], corners[(k + 1) % 4]) }));
        if (!cw) return uses;
        return uses.reverse().map((x) => ({ edge: x.edge, reversed: true, paramTrim: reverseTrim(x.paramTrim!) }));
    };
    const loops = [rect(0.2, 0.8, false)];
    if (hole) loops.push(rect(HOLE[0], HOLE[1], true));
    const r = buildBrepShell(mesh, { vertices, edges, faces: [{ surface, loops }] });
    if (isBrepShellRefusal(r)) throw new Error(r.detail);
    const face = [...mesh.faces.values()].find((f) => f.surface.kind === 'trimmed-patch')!;
    return { nurbs, face };
}

