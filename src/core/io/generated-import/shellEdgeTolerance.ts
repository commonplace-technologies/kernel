/**
 * ADR-126 D9 H0 and H3 for an assembled shell: each edge's tolerance, as
 * measured from what the reader gives (in the IR's units).
 *
 * An edge's tolerance is how far a face at it may stand from its 3D curve
 * (D2). The reader has measured that already on a trimmed face: a trim's
 * `tolerance` is its deviation from its edge, with room for the samples
 * between the ones measured (`brepShell.trimmedFace`). On a flat face it
 * is measured here, as the distance of the edge's curve from the face's
 * plane, bounded by its control points (a Bézier lies in their hull) or
 * sampled on an arc. The edge takes the largest over its faces.
 *
 * D3: a tolerance is given only to an edge whose every face is flat or a
 * `trimmed-patch`; an edge beside a ruled face, a cone tip or an untrimmed
 * patch keeps none (and its trims, if any, as they are). D2: a tolerance
 * over the cap ({@link TOLERANCE_CAP_REL} of the shell's diagonal) is not
 * a tolerance; the edge keeps none, and is the validator's to judge as
 * before. A flat face's deviation within the kernel's own band
 * ({@link FACE_PLANARITY_REL} of the diagonal, what `isLoopPlanar`
 * allows) is exact to the kernel and is not counted: straight edges
 * measure a rounding off their plane, and a tolerance is an exception
 * (D1). A trim's is always counted: the kernel judges a trimmed face's
 * boundary at a band far below that (rule 27), so a measured trim
 * deviation is the edge's tolerance whatever its size. An edge that has a
 * tolerance for either reason has its deviation from each flat face at it
 * counted too, however small: rule 35 measures a tolerant edge against
 * every flat face it bounds, in the band of that face's own extent, which
 * on a small face is far below the shell's (ABC 0007 77139: an edge
 * tolerant from its trim, on a face 7e-3 across in a part 0.08 across,
 * stood 1.2e-8 off the face's plane and had a tolerance of 2.2e-9).
 * @internal
 */
import type { ImportShell, Vec3 } from './ImportIR';
import { newellNormal } from './oracle';
import { TOLERANCE_CAP_REL } from '../../math/tolerances/halfEdge';
import { FACE_PLANARITY_REL } from '../../math/ScaleRelativeTolerance';
import { hypot3 } from '../../math/hypot';

/** Points along an arc or ellipse, its ends and between. */
const ARC_SAMPLES = 8;

/** The points an edge's curve lies within the hull of, or passes through. */
function curveProbes(shell: ImportShell, e: ImportShell['edges'][number]): Vec3[] {
    const V = shell.vertices;
    if (e.bezier) return e.bezier.controls;
    if (e.arc) {
        const { center: c, normal: n, refAxis: r, radius, startAngle, sweepAngle, minor } = e.arc;
        const s: Vec3 = [n[1] * r[2] - n[2] * r[1], n[2] * r[0] - n[0] * r[2], n[0] * r[1] - n[1] * r[0]];
        const b = minor ?? radius;
        const out: Vec3[] = [];
        for (let i = 0; i <= ARC_SAMPLES; i++) {
            const t = startAngle + (i / ARC_SAMPLES) * sweepAngle;
            const cu = radius * Math.cos(t), sv = b * Math.sin(t);
            out.push([c[0] + cu * r[0] + sv * s[0], c[1] + cu * r[1] + sv * s[1], c[2] + cu * r[2] + sv * s[2]]);
        }
        return out;
    }
    return [V[e.from], V[e.to]];
}

/** Whether a face of the shell is flat (built `planar`): no surface, not ruled, not a cone tip. */
const isFlat = (f: ImportShell['faces'][number]) => !f.surface && !f.ruled && !f.tip;

/** Whether a face may border a tolerant edge (D3): flat, or built as a `trimmed-patch`. */
const mayBeTolerant = (f: ImportShell['faces'][number]) => isFlat(f) || (!!f.surface && !!f.trims);

/**
 * Each edge's tolerance, in the IR's units, or `undefined` where it has
 * none (exact, out of D3's scope, or over the cap).
 * @internal
 */
export function shellEdgeTolerances(shell: ImportShell): (number | undefined)[] {
    const ne = shell.edges.length;
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const p of shell.vertices) for (let a = 0; a < 3; a++) { lo[a] = Math.min(lo[a], p[a]); hi[a] = Math.max(hi[a], p[a]); }
    const diag = shell.vertices.length ? hypot3(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) : 0;
    const cap = TOLERANCE_CAP_REL * diag, flat = FACE_PLANARITY_REL * diag;
    const tol = new Float64Array(ne);
    /** Each edge's largest deviation from a flat face at it, within the band or not. */
    const offFlat = new Float64Array(ne);
    const eligible = new Uint8Array(ne).fill(1);
    const used = new Uint8Array(ne);
    const edgeOf = (x: number) => (x >= 0 ? x : -x - 1);
    for (const f of shell.faces) {
        const ok = mayBeTolerant(f);
        // A flat face's plane: its outer loop's Newell normal through the
        // loop's centroid, from its vertices and the probes of its curves.
        let plane: { n: Vec3; c: Vec3 } | null = null;
        if (isFlat(f) && f.loops.length) {
            const pts: Vec3[] = f.loops[0].map((x) => shell.vertices[x >= 0 ? shell.edges[x].from : shell.edges[-x - 1].to]);
            const n = newellNormal(pts);
            const len = hypot3(n[0], n[1], n[2]);
            if (len > 0) {
                const c: Vec3 = [0, 0, 0];
                for (const p of pts) for (let a = 0; a < 3; a++) c[a] += p[a] / pts.length;
                plane = { n: [n[0] / len, n[1] / len, n[2] / len], c };
            }
        }
        f.loops.forEach((loop, li) => loop.forEach((x, k) => {
            const e = edgeOf(x);
            used[e] = 1;
            if (!ok) { eligible[e] = 0; return; }
            const trim = f.trims?.[li]?.[k];
            if (trim) tol[e] = Math.max(tol[e], trim.tolerance);
            if (plane) {
                const { n, c } = plane;
                for (const p of curveProbes(shell, shell.edges[e])) {
                    const d = Math.abs((p[0] - c[0]) * n[0] + (p[1] - c[1]) * n[1] + (p[2] - c[2]) * n[2]);
                    if (d > offFlat[e]) offFlat[e] = d;
                    if (d > flat && d > tol[e]) tol[e] = d;
                }
            }
        }));
    }
    for (let e = 0; e < ne; e++) if (tol[e] > 0 && offFlat[e] > tol[e]) tol[e] = offFlat[e];
    return Array.from(tol, (t, e) => (used[e] && eligible[e] && t > 0 && t <= cap ? t : undefined));
}

/** Each shell's tolerant edges as {@link withEdgeTolerances} last gave them, by scale and side. */
const KEPT = new WeakMap<ImportShell, Map<string, unknown[]>>();

/**
 * A shell's kernel spec with each edge's measured tolerance on it, in
 * meters (`scale` takes the IR's units to meters). A tolerant edge is the
 * same object every time the same shell is specified at the same scale on
 * the same `side` (turned over or not): the shell builder solves a
 * tightened edge's chart once per edge object (`tightenEdges`), and an
 * import builds a shell several times (its rails tried, then the faces
 * off them as patches, then the one kept). A tolerant edge lies between
 * two patches on every try, so its chart holds on each.
 * @internal
 */
export function withEdgeTolerances<E extends { tol?: number }, S extends { edges: readonly E[] }>(spec: S, shell: ImportShell, scale: number, side = false): S {
    const tols = shellEdgeTolerances(shell);
    const byKey = KEPT.get(shell) ?? new Map<string, unknown[]>();
    KEPT.set(shell, byKey);
    const key = `${scale}:${side}`;
    const kept = (byKey.get(key) ?? []) as (E | undefined)[];
    byKey.set(key, kept);
    return { ...spec, edges: spec.edges.map((e, i): E => (tols[i] === undefined ? e : (kept[i] ??= { ...e, tol: tols[i]! * scale }))) };
}
