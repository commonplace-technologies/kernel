/**
 * A curved Rhino face whose trim follows its surface's own edges, held exactly: its surface as a clamped NURBS, checked against Rhino's own on a grid.
 * @internal
 */
import { nurbsDomain, nurbsSurfacePoint, nurbsSurfaceProblem, MAX_IMPORT_DEGREE, toClampedExact, transposeNurbsSurface } from '@commonplace-technologies/kernel/step-support';
import { type OnBrepTrimTable } from './openNurbsBrepTrims';
import { axisMapOf, isoTrimChain, trimChain, type AxisMap, type TrimChain } from './rhino3dmTrimTable';
import type { ImportNurbsSurface, ImportSurfaceFace, Vec3 } from '@commonplace-technologies/kernel/step-support';
import { deleteQuietly, dist, listOf, v3 } from './rhino3dmTypes';
import type { List, RBrep, RFace, RNurbsSurface, RSurface } from './rhino3dmTypes';
import type { ExactRefusal } from './rhino3dmReader';

// ── an untrimmed face, exactly ─────────────────────────────────────────

/**
 * Grid of surface points the exactness check and the oracle's samples are taken on.
 * @internal
 */
export const EXACT_GRID = 4;

/**
 * A curved face that can be held exactly: its surface as a clamped bicubic, in its NURBS form's parameters.
 * @internal
 */
export interface ExactFace {
    nurbs: ImportNurbsSurface;
    closedU: boolean;
    closedV: boolean;
    at: (u: number, v: number) => Vec3 | null;
    /** A trimmed face: its trims' curves in the NURBS form's `(u, v)`, per outer or inner loop (in Rhino's order), per trim. */
    trimChains?: TrimChain[][];
}

/**
 * A curved Brep face as an exact NURBS surface, or why it cannot be one.
 * `single`: the face is its Brep's only face. The surface is clamped, and
 * raised to degree 3 × 3 when both its degrees are 3 or less; above that
 * (up to 11) it keeps its degrees and the face comes in by its trims
 * (ADR-127; all exact: `toClampedExact`), in file units, not yet turned over for a reversed face. A trimmed face carries
 * its trims' curves ("Sew and trim", part 2), read from the Brep's
 * archive (`trims()`, once per Brep) and mapped into the NURBS form's
 * parameters; `faceIndex` is its index in the Brep.
  * @internal
 */
export function exactFace(
    brep: RBrep, face: RFace, faceIndex: number, srf: RSurface, single: boolean, tol: number,
    trims: () => OnBrepTrimTable | null, loopKinds: { outer: number; inner: number },
): ExactFace | ExactRefusal {
    let ns: RNurbsSurface | null | undefined;
    try { ns = srf.toNurbsSurface(); } catch { ns = null; }
    if (!ns) return 'degree';
    try {
        if (ns.degree(0) > MAX_IMPORT_DEGREE || ns.degree(1) > MAX_IMPORT_DEGREE) return 'degree';
        // Above 3 × 3 the surface is held at its own degrees, always by its trims (a `trimmed-patch`; ADR-127).
        const general = ns.degree(0) > 3 || ns.degree(1) > 3;
        // Untrimmed: one loop, the surface's own boundary (openNURBS' `IsSurface`, on a copy of the face when it has neighbors).
        let natural = false;
        if (face.loops.count === 1) {
            if (single) natural = brep.isSurface;
            else {
                const dup = face.duplicateFace(false);
                try { natural = !!dup?.isSurface; } finally { deleteQuietly(dup); }
            }
        }
        // A pole (a side that is one point) on a `v`-side is held: the face
        // comes in by its trims, the collapsed side between two of them
        // (ADR-028 R4 slice 3's pole, on a NURBS face). On a `u`-side: not yet.
        const poles: (0 | 2)[] = [];
        for (let side = 0; side < 4; side++) {
            if (!srf.isSingular(side)) continue;
            if (side === 1 || side === 3) return 'pole';
            poles.push(side as 0 | 2);
        }

        const pts = ns.points();
        const countU = pts.countU, countV = pts.countV;
        const controls: Vec3[] = [], weights: number[] = [];
        for (let i = 0; i < countU; i++) for (let j = 0; j < countV; j++) {
            const [x, y, z, w] = pts.get(i, j);
            // Homogeneous (w·x, w·y, w·z, w); a non-rational surface has w = 1.
            controls.push([x / w, y / w, z / w]);
            weights.push(w);
        }
        // openNURBS leaves out the two end knots; the kernel's vectors carry them.
        const knots = (l: List<number>) => { const k = listOf(l); return [k[0], ...k, k[k.length - 1]]; };
        const raw: ImportNurbsSurface = { degreeU: ns.degree(0), degreeV: ns.degree(1), countU, countV, controls, weights, knotsU: knots(ns.knotsU()), knotsV: knots(ns.knotsV()) };
        const nurbs = toClampedExact(raw);
        if (!nurbs || nurbsSurfaceProblem(nurbs)) return 'periodic';
        // The pole's row of controls one point exactly (raising the degree leaves it so only within rounding), as the kernel reads a pole.
        for (const side of poles) {
            const j = side === 0 ? 0 : nurbs.countV - 1, c = nurbs.controls[j];
            for (let i = 1; i < nurbs.countU; i++) {
                if (dist(nurbs.controls[i * nurbs.countV + j], c) > tol) return 'pole';
                nurbs.controls[i * nurbs.countV + j] = [c[0], c[1], c[2]];
            }
        }

        // The NURBS form against the surface itself, where the surface puts each point.
        const at = (u: number, v: number): Vec3 | null => {
            try {
                const [ok, su, sv] = srf.getSurfaceParameterFromNurbsFormParameter(u, v);
                return ok ? v3(srf.pointAt(su, sv)) : null;
            } catch { return null; }
        };
        const [u0, u1, v0, v1] = nurbsDomain(nurbs);
        for (let a = 0; a <= EXACT_GRID; a++) for (let b = 0; b <= EXACT_GRID; b++) {
            const u = u0 + ((u1 - u0) * a) / EXACT_GRID, v = v0 + ((v1 - v0) * b) / EXACT_GRID;
            const p = at(u, v);
            if (!p || dist(p, nurbsSurfacePoint(nurbs, u, v)) > tol) return 'inexact';
        }
        const closed = (d: number) => srf.isClosed(d) || srf.isPeriodic(d);
        const closedU = closed(0), closedV = closed(1);
        if (natural && poles.length === 0 && !general) return { nurbs, closedU, closedV, at };

        // Trimmed. On a surface closed in one direction the shell cuts the
        // face, its trims with it, across that direction
        // (`rhino3dmSeamCut.ts`); closed in both: not yet.
        if (closedU && closedV) return 'trimmed';
        const table = trims();
        const tf = table?.faces[faceIndex];
        if (!table || !tf) return 'trim-curve';
        // Rhino's parameters → the NURBS form's: affine in each direction, or refused.
        const back = axisMapOf((u, v) => {
            try { const [ok, su, sv] = srf.getSurfaceParameterFromNurbsFormParameter(u, v); return ok ? [su, sv] : null; } catch { return null; }
        }, ns.domain(0), ns.domain(1));
        // Not affine (a revolved surface's NURBS form re-spaces its angle): only straight trims along a parameter line are read (`isoTrimChain`).
        const map: AxisMap | null = back ? [1 / back[0], -back[1] / back[0], 1 / back[2], -back[3] / back[2]] : null;
        const toNurbs = (u: number, v: number): [number, number] | null => {
            try { const [ok, nu, nv] = srf.getNurbsFormParameterFromSurfaceParameter(u, v); return ok ? [nu, nv] : null; } catch { return null; }
        };
        const loops = listOf(face.loops);
        if (tf.loops.length !== loops.length) return 'trim-curve';
        const trimChains: TrimChain[][] = [];
        for (let li = 0; li < loops.length; li++) {
            const kind = loops[li].loopType.value;
            if (kind !== loopKinds.outer && kind !== loopKinds.inner) return 'trim-curve';
            const tl = table.loops[tf.loops[li]], rt = listOf(loops[li].trims);
            if (!tl || tl.trims.length !== rt.length) return 'trim-curve';
            const chains: TrimChain[] = [];
            for (let k = 0; k < rt.length; k++) {
                const t = table.trims[tl.trims[k]];
                // Boundary or mated trims, each on its edge, on a closed surface its seam's, and at a pole a singular trim (no edge).
                const singular = t?.type === 4 && poles.length > 0 && t.edge < 0 && rt[k].edgeIndex < 0;
                if (!t || !(t.type === 1 || t.type === 2 || (t.type === 3 && (closedU || closedV)) || singular) || t.edge !== rt[k].edgeIndex || (t.edge < 0 && !singular)) return 'trim-curve';
                const c = map ? trimChain(table, tl.trims[k], map) : isoTrimChain(table, tl.trims[k], toNurbs);
                if (!c) return 'trim-curve';
                chains.push(c);
            }
            trimChains.push(chains);
        }
        return { nurbs, closedU, closedV, at, trimChains };
    } catch {
        return 'degree';
    } finally {
        deleteQuietly(ns);
    }
}

/**
 * An exact face standing free (open, the Brep's only face), turned over when the face is reversed.
 * @internal
 */
export function freeSurface(e: ExactFace, reversed: boolean): ImportSurfaceFace {
    const [u0, u1, v0, v1] = nurbsDomain(e.nurbs);
    const samples: ImportSurfaceFace['samples'] = [];
    for (let a = 0; a <= EXACT_GRID; a++) for (let b = 0; b <= EXACT_GRID; b++) {
        const u = u0 + ((u1 - u0) * a) / EXACT_GRID, v = v0 + ((v1 - v0) * b) / EXACT_GRID;
        samples.push({ uv: [u, v], p: e.at(u, v)! });
    }
    if (!reversed) return { nurbs: e.nurbs, samples };
    return { nurbs: transposeNurbsSurface(e.nurbs), samples: samples.map((q) => ({ uv: [q.uv[1], q.uv[0]], p: q.p })) };
}

