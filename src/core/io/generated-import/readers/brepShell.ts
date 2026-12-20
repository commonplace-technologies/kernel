/**
 * A B-rep as one exact shell (decision 2026-10-18, "Sew and trim"):
 * the shell assembly of the `.3dm` import's joined NURBS faces, shared by
 * the STEP reader (ADR-131 D2), which hands it the same `ShellInput`.
 * The words below are Rhino's; a STEP face is a Brep face, its loops' oriented edges are trims.
 *
 * The topology is the Brep's own: its vertices, its edges, and which
 * edges each face's loop uses (openNURBS' trims). Nothing is found by
 * distance except where a face's surface meets its own boundary, so
 * nothing is sewn by guess. What this adds:
 *
 * - A NURBS face whose surface closes on itself (a cylinder's wall, a
 *   torus) is cut along the middle of each closed direction into faces
 *   that do not (OpenCascade's `ShapeUpgrade_ShapeDivideClosed` does the
 *   same for kernels without seamed faces): each cut is a new edge, and
 *   the Rhino edges it crosses get a vertex there.
 * - Each NURBS face's loop is read off its surface's boundary: the
 *   vertices on it, in order, and between each two the edge along it.
 * - An edge beside a NURBS face takes that face's boundary as its curve,
 *   one rational cubic Bézier per knot span (the shape
 *   `makeNurbsSurfaceBicubicFace` gives a free face's edges), so the
 *   faces on both sides share one exact curve. An edge between flat
 *   faces only is straight, or a run of segments where Rhino's is curved
 *   (as the flat faces of a faceted Brep have).
 *
 * Returns `null` whenever the Brep does not read as an oriented shell of
 * untrimmed faces: the caller then brings the whole Brep in as facets.
 * @internal
 */

import {
    bezierPoint, nurbsCurvePieces, nurbsDomain, nurbsSurfacePoint, sidePieces, splitNurbsSurface, transposeNurbsSurface,
    type ImportBezierN, type ImportNurbsCurve,
} from '../importNurbs';
import type { ImportNurbsSurface, ImportShell, ImportShellArc, ImportShellTrim, ImportSurfaceFace, Vec3 } from '../ImportIR';
import { chainDeviation, cutChain, toShellTrim, turnShellTrim, type TrimChain } from './rhino3dmTrims';
import { chooseSeamCut, type SeamCutFace, type SeamDir, type SeamPart } from './rhino3dmSeamCut';
import { isPoleRow, keepPoles, poleToV, reverseU, sideCollapsedAt } from './brepShellPoles';
import { chainRun, closeTrimGaps, hasVPole, joinTrims, loopsCloseIn, putVerticesOnPoles, seamCrossed, trimProbes } from './brepShellTrims';
import { PARAM_RESOLUTION, UNIT_ZERO } from '../../../math/tolerances/basis';
import { SEAM_COMPLEMENT_REL, SHELL_CURVE_REFINE, SHELL_CURVE_SEEDS, SHELL_SIDE_PARAM_INSET, SHELL_SLIVER_PIECE_REL, SHELL_TRIM_EDGE_GAP_REL, SHELL_TRIM_TOLERANCE_FLOOR_REL } from '../../../math/tolerances/io';
import { hypot3 } from '../../../math/hypot';

/**
 * A Brep edge's curve, as rhino3dm gives it.
 * @internal
 */
export interface ShellEdgeCurve {
    domain: number[];
    pointAt(t: number): number[];
    isLinear(): boolean;
    /** Its NURBS form over `domain`, in its direction, for an edge of a trimmed face (read by the reader). */
    nurbs?: ImportNurbsCurve | null;
    /**
     * The edge as a circle exactly, over its whole domain in its direction
     * (ADR-131 D4). Kept as one arc edge where only flat, ruled and cone-tip faces
     * use the edge and nothing splits it.
     */
    arc?: ImportShellArc;
}

/**
 * One trim of a face loop: its edge (−1 for a singular trim), direction and ends.
 * @internal
 */
export interface ShellTrim { edge: number; rev: boolean; sv: number; ev: number }

/**
 * One Brep face, as the reader has it.
 * @internal
 */
export interface ShellFaceInput {
    reversed: boolean;
    /** Its surface's `u` and `v` were swapped to put a pole on a `v`-side (the STEP reader's `poleOnV`): its loops, read in the swapped `(u, v)`, have the face to their left where it is turned over. */
    swapped?: boolean;
    loops: { outer: boolean; trims: ShellTrim[] }[];
    /** The face's surface as a clamped bicubic NURBS (its NURBS form's parameters), when it is curved. */
    nurbs?: ImportNurbsSurface;
    closedU?: boolean;
    closedV?: boolean;
    /** The surface itself at a NURBS-form parameter (Rhino's evaluator), for the exactness samples. */
    at?: (u: number, v: number) => Vec3 | null;
    /**
     * A trimmed NURBS face ("Sew and trim", part 2): each trim's curve in
     * the NURBS form's `(u, v)`, per loop per trim, in Rhino's orientation
     * (before a reversed face is turned over). Its loops are then its trims,
     * as a flat face's are. A surface that closes on itself (in one
     * direction) is cut along a parameter line across it, the trims with
     * it, into faces on its open halves (`rhino3dmSeamCut.ts`).
     */
    trimChains?: TrimChain[][];
    /**
     * ADR-131 D4: the face is the kernel's own ruled face (a cylinder's
     * or a cone's wall): no `nurbs`, its one loop as the face runs it
     * (counter-clockwise about its normal, as a flat face's), two arc
     * rails apart and two straight edges, which may be one seam run both
     * ways. Never cut, its seam kept.
     */
    ruled?: boolean;
    /** ADR-134 D1: the rails of the cut ruled face it is as well (`ImportShell` faces' `rails`), carried through. */
    rails?: ImportShell['faces'][number]['rails'];
    /** ADR-134 D5: the cylinder or cone the source names (`ImportShell` faces' `analytic`), carried through to every piece. */
    analytic?: ImportShell['faces'][number]['analytic'];
    /** Where the face's surface came from (`ImportShell` faces' `source`), carried to every piece. */ source?: ImportShell['faces'][number]['source'];
    /**
     * ADR-131 D4: the face is a cone's point (the kernel's cone tip): no
     * `nurbs`, its one loop as the face runs it, an arc rim and two
     * straight edges to the apex, which may be one seam run both ways.
     * Never cut, its seam kept.
     */
    tip?: boolean;
}

/**
 * What the assembly needs of the Brep.
 * @internal
 */
export interface ShellInput {
    faces: ShellFaceInput[];
    edges: ShellEdgeCurve[];
    /** Each edge's start and end vertex. */
    edgeEnds: ([number, number] | null)[];
    vertices: Vec3[];
    /** The file's absolute tolerance. */
    tol: number;
    /** How far a vertex may lie from a surface's boundary and still be on it. */
    fitTol: number;
    /** A curved edge between flat faces only takes its exact curve (`nurbs`) too, not segments: the STEP reader asks; `.3dm` does not (yet). */
    exactFlatEdges?: boolean;
    /** Where the assembly stops at one face, that face's index here: a reader may read the rest without it. */
    stopped?: { face?: number };
}

const sub = (a: readonly number[], b: readonly number[]): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norm = (a: readonly number[]) => hypot3(a[0], a[1], a[2]);
const dist = (a: readonly number[], b: readonly number[]) => hypot3(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const v3 = (p: readonly number[]): Vec3 => [p[0], p[1], p[2]];

/** Golden-section search for the parameter in `[a, b]` nearest `q`. */
function nearestOn(f: (t: number) => readonly number[], q: readonly number[], a: number, b: number): number {
    for (let it = 0; it < 60; it++) {
        const m1 = a + (b - a) / 3, m2 = b - (b - a) / 3;
        if (dist(f(m1), q) < dist(f(m2), q)) b = m2; else a = m1;
    }
    return (a + b) / 2;
}

/**
 * The parameter of the nearest point of a curve on `[t0, t1]` to `q`, and
 * its distance: searched about each of the few nearest local minima of `n`
 * samples, and where that ends farther than `aim`, again at finer samples
 * (a B-spline whose parameter runs unevenly, its nearest point between two
 * samples that both lie far off: ABC 00062010, 1.4 mm where it passes
 * within 2.5 µm).
 */
function closestOnCurve(f: (t: number) => readonly number[], q: readonly number[], t0: number, t1: number, n = 32, aim = Infinity): { t: number; d: number } {
    let best = closestAt(f, q, t0, t1, n);
    for (let k = 0, m = n * SHELL_CURVE_REFINE; best.d > aim && k < 2; k++, m *= SHELL_CURVE_REFINE) {
        const r = closestAt(f, q, t0, t1, m);
        if (r.d < best.d) best = r;
    }
    return best;
}

function closestAt(f: (t: number) => readonly number[], q: readonly number[], t0: number, t1: number, n: number): { t: number; d: number } {
    const ds: number[] = [];
    for (let i = 0; i <= n; i++) ds.push(dist(f(t0 + ((t1 - t0) * i) / n), q));
    const near = (i: number) => { const t = nearestOn(f, q, t0 + ((t1 - t0) * Math.max(0, i - 1)) / n, t0 + ((t1 - t0) * Math.min(n, i + 1)) / n); return { t, d: dist(f(t), q) }; };
    // The samples nearer than both beside them, nearest first; an end among them (on a closed curve the point may
    // be beside its other end, the two samples there tie), with the other end too.
    const minima = ds.map((d, i) => ({ d, i })).filter(({ d, i }) => !(ds[i - 1] < d) && !(ds[i + 1] < d)).sort((a, b) => a.d - b.d).slice(0, SHELL_CURVE_SEEDS);
    let best: { t: number; d: number } | undefined;
    for (const { i } of minima) for (const j of i === 0 || i === n ? [i, n - i] : [i]) {
        const r = near(j);
        if (!best || r.d < best.d) best = r;
    }
    return best!;
}

/** A face of the shell cut from a NURBS face: an open clamped bicubic over its own domain. */
interface Piece {
    s: ImportNurbsSurface; dom: [number, number, number, number]; face: number;
    /** Set when the piece was turned to put a pole on a `v`-side ({@link poleToV}): its `(u, v)` is the cut piece's `(v, lo + hi − u)`. */
    turned?: [number, number];
}

/**
 * The boundary of a piece, counter-clockwise in (u, v): `s` in [0, 4),
 * side `floor(s)` (0 v = v0 along +u, 1 u = u1 along +v, 2 v = v1 along
 * −u, 3 u = u0 along −v), the fraction along it.
 */
function perimeterUV(p: Piece, s: number): [number, number] {
    const [u0, u1, v0, v1] = p.dom;
    const q = Math.floor(s) % 4, f = s - Math.floor(s);
    switch (q) {
        case 0: return [u0 + (u1 - u0) * f, v0];
        case 1: return [u1, v0 + (v1 - v0) * f];
        case 2: return [u1 - (u1 - u0) * f, v1];
        default: return [u0, v1 - (v1 - v0) * f];
    }
}
const perimeterPoint = (p: Piece, s: number): Vec3 => { const [u, v] = perimeterUV(p, s); return nurbsSurfacePoint(p.s, u, v); };

/** Where on a piece's boundary `q` is, and how far from it; a corner within `snap` of it is taken as its place. */
function onPerimeter(p: Piece, q: readonly number[], snap = 0): { s: number; d: number } {
    let best = { s: 0, d: Infinity };
    for (let side = 0; side < 4; side++) {
        const r = closestOnCurve((f) => perimeterPoint(p, side + Math.min(f, 1 - SHELL_SIDE_PARAM_INSET)), q, 0, 1);
        if (r.d < best.d) best = { s: side + r.t, d: r.d };
    }
    // At a corner (within the parameter's resolution or `snap`, or one the sides' inset stops short of): the
    // corner itself, else a sliver of a side runs to it.
    const k = Math.round(best.s), dk = dist(perimeterPoint(p, k % 4), q);
    if (Math.abs(best.s - k) <= PARAM_RESOLUTION || dk <= Math.max(best.d, snap)) best = { s: k % 4, d: dk };
    if (best.s >= 4 - UNIT_ZERO) best.s = 0;
    return best;
}

/** The Bézier pieces of a piece's boundary from `sa` to `sb` (counter-clockwise, `sb > sa`, at most once round), each oriented that way. */
function arcPieces(p: Piece, sa: number, sb: number): ImportBezierN[] {
    const [u0, u1, v0, v1] = p.dom;
    const out: ImportBezierN[] = [];
    for (let side = Math.floor(sa); side < sb - UNIT_ZERO; side++) {
        const f0 = Math.max(0, sa - side), f1 = Math.min(1, sb - side);
        if (f1 - f0 < UNIT_ZERO) continue;
        const q = (side % 4) as 0 | 1 | 2 | 3;
        const lerp = (a: number, b: number, f: number) => a + (b - a) * f;
        if (q === 0) out.push(...sidePieces(p.s, 0, lerp(u0, u1, f0), lerp(u0, u1, f1)));
        else if (q === 1) out.push(...sidePieces(p.s, 1, lerp(v0, v1, f0), lerp(v0, v1, f1)));
        else {
            const [a, b] = q === 2 ? [lerp(u1, u0, f1), lerp(u1, u0, f0)] : [lerp(v1, v0, f1), lerp(v1, v0, f0)];
            out.push(...sidePieces(p.s, q, a, b).reverse().map(reverseBezier));
        }
    }
    return out;
}

/**
 * Pieces of an edge from `a` to `b` without an end piece that stays within `tol` of its end's vertex, or within
 * `fitTol` of it and a hair of the arc's reach ({@link SHELL_SLIVER_PIECE_REL}); one piece kept at least.
 * @internal
 */
export function withoutSlivers(z: ImportBezierN[], a: Vec3, b: Vec3, tol: number, fitTol: number): ImportBezierN[] {
    const reach = Math.max(...z.flatMap((q) => q.controls.map((c) => dist(c, a))));
    const band = Math.max(tol, Math.min(fitTol, SHELL_SLIVER_PIECE_REL * reach));
    const near = (q: ImportBezierN, p: Vec3) => q.controls.every((c) => dist(c, p) <= band);
    let i = 0, j = z.length;
    while (j - i > 1 && near(z[i], a)) i++;
    while (j - i > 1 && near(z[j - 1], b)) j--;
    return z.slice(i, j);
}

const reverseBezier = (z: ImportBezierN): ImportBezierN => ({ controls: [...z.controls].reverse(), weights: [...z.weights].reverse() });

/** A cut parameter for a closed direction: the inner knot nearest the middle of the domain, or the middle. */
function cutAt(knots: readonly number[], lo: number, hi: number): number {
    const mid = (lo + hi) / 2;
    let best = mid, bd = (hi - lo) / 4;
    for (const k of knots) if (k > lo && k < hi && Math.abs(k - mid) < bd) { bd = Math.abs(k - mid); best = k; }
    return best;
}

/** An edge of the shell before its curve is chosen: a run of a Rhino edge, or a cut. */
interface GEdge {
    from: number;
    to: number;
    /** The Rhino edge and the run of its parameters, for a run of one. */
    rhino?: { edge: number; t0: number; t1: number };
    /** A point inside it, to tell it from another edge between the same vertices. */
    mid: Vec3;
    /** Its curve: Bézier pieces from `from` to `to`, or polyline points between them. */
    beziers?: ImportBezierN[];
    polyline?: Vec3[];
    /** A whole circle or arc exactly (ADR-131 D4). */
    arc?: ImportShellArc;
}

/** Uses: `[edge, reversed]`. */
type Use = [number, boolean];

/** What a face's every built piece carries of it: its rails (ADR-134 D1), the surface the source names (D5) and where it came from. */ const carried = (f: ShellFaceInput): Pick<ImportShell['faces'][number], 'rails' | 'analytic' | 'source'> => ({ ...(f.rails ? { rails: f.rails } : {}), ...(f.analytic ? { analytic: f.analytic } : {}), ...(f.source ? { source: f.source } : {}) });

/**
 * The ImportShell of a Brep whose faces are all flat or untrimmed NURBS
 * (file units), with the number of curved Rhino edges between flat faces
 * written as segments, or `null` when it does not assemble.
 * @internal
 */
export function assembleShell(input: ShellInput): { shell: Omit<ImportShell, 'fallback'>; segmentedCurvedEdges: number } | null {
    const { edges, edgeEnds, tol, fitTol } = input;
    const faces = [...input.faces];
    const stopAt = (fi: number): null => { if (input.stopped) input.stopped.face = fi; return null; };
    const V: Vec3[] = input.vertices.map(v3);

    // ── the NURBS faces, oriented and cut where they close on themselves
    const pieces: Piece[] = [];
    /** Per face: the vertices on it (its trims' and its cuts'), and its cut edges. */
    const faceVerts = faces.map((f) => new Set<number>(f.loops.flatMap((l) => l.trims.flatMap((t) => [t.sv, t.ev]).filter((x) => x >= 0))));
    /** Grid vertices at a side of a surface that collapses to a point. */
    const poleVerts = new Set<number>();
    const cutEdges = faces.map(() => [] as number[]);
    const G: GEdge[] = [];
    /** Rhino edge → the points it is split at. */
    const splits = new Map<number, { t: number; v: number }[]>();

    for (let fi = 0; fi < faces.length; fi++) {
        const f = faces[fi];
        if (!f.nurbs || f.trimChains) continue;
        const s = f.reversed ? transposeNurbsSurface(f.nurbs) : f.nurbs;
        const closedU = !!(f.reversed ? f.closedV : f.closedU), closedV = !!(f.reversed ? f.closedU : f.closedV);
        const [u0, u1, v0, v1] = nurbsDomain(s);
        const us = closedU ? [u0, cutAt(s.knotsU, u0, u1), u1] : [u0, u1];
        const vs = closedV ? [v0, cutAt(s.knotsV, v0, v1), v1] : [v0, v1];
        let strips: ImportNurbsSurface[] = [s];
        if (closedU) strips = splitNurbsSurface(s, 'u', us[1]);
        for (const strip of strips) {
            const parts = closedV ? splitNurbsSurface(strip, 'v', vs[1]) : [strip];
            for (const part of parts) {
                const q = poleToV(part, fitTol);
                const dom = nurbsDomain(q);
                pieces.push({ s: q, dom, face: fi, ...(q !== part ? { turned: [dom[0], dom[1]] as [number, number] } : {}) });
            }
        }
        if (!closedU && !closedV) continue;

        // The grid points on a cut, as vertices: an existing one where it is
        // one, else new, splitting the Rhino edge it lies on.
        const loopEdges = [...new Set(f.loops.flatMap((l) => l.trims.map((t) => t.edge)).filter((e) => e >= 0))];
        const vertexAt = (u: number, v: number): number | null => {
            const p = nurbsSurfacePoint(s, u, v);
            for (const w of faceVerts[fi]) if (dist(V[w], p) <= fitTol) return w;
            // A cut another face already made here (two bands on one rim, cut alike); on this face's side it splits
            // this face's edge too, if that face's cut did not (ABC 00064333: a thin band's rim cut by its neighbor's).
            let w = V.length;
            for (let x = input.vertices.length; x < V.length; x++) if (dist(V[x], p) <= fitTol) { w = x; break; }
            const reused = w < V.length;
            if (!reused) V.push(p);
            faceVerts[fi].add(w);
            const onSide = u === u0 || u === u1 || v === v0 || v === v1;
            if (!onSide) return w;
            // A side the surface collapses to a point (the pole of a revolved profile that starts on its axis, ABC
            // 00069756): no edge runs there, and none is needed.
            if (sideCollapsedAt(s, u, v, fitTol)) { poleVerts.add(w); return w; }
            let best: { e: number; t: number; d: number } | null = null;
            for (const e of loopEdges) {
                const c = edges[e];
                const r = closestOnCurve((t) => c.pointAt(t), p, c.domain[0], c.domain[1], 64, fitTol);
                if (!best || r.d < best.d) best = { e, ...r };
            }
            if (!best || best.d > fitTol) return reused ? w : null;
            const list = splits.get(best.e) ?? [];
            if (reused && (list.some((x) => dist(V[x.v], p) <= fitTol) || edgeEnds[best.e]?.some((x) => dist(V[x], p) <= fitTol))) return w;
            list.push({ t: best.t, v: w });
            splits.set(best.e, list);
            // Every face on the edge has the vertex (an untrimmed neighbor finds it along its side, ABC 00079447).
            const e = best.e;
            faces.forEach((g, gi) => { if (g.loops.some((l) => l.trims.some((t) => t.edge === e))) faceVerts[gi].add(w); });
            return w;
        };
        // A closed direction with no seam edge in the face's loops (a band bounded by two whole curves, which
        // STEP allows on a periodic surface): cut along the seam too, as along the middle.
        const twice = new Set<number>(), once = new Set<number>();
        for (const l of f.loops) for (const t of l.trims) if (t.edge >= 0) (once.has(t.edge) ? twice : once).add(t.edge);
        const unseamed = twice.size === 0;
        const seamU = closedU && unseamed, seamV = closedV && unseamed;
        const grid: (number | null)[][] = us.map((u, i) => vs.map((v, j) => (closedU && i === 1) || (closedV && j === 1) || (seamU && i === 0) || (seamV && j === 0) ? vertexAt(u, v) : -1));
        if (grid.some((r) => r.some((x) => x === null))) return null;
        // The cut lines, one edge per grid step.
        const addCut = (a: number, b: number, mid: Vec3) => {
            // A run along a collapsed side is no edge (the pole is a vertex).
            if (a === b) return poleVerts.has(a);
            cutEdges[fi].push(G.length);
            G.push({ from: a, to: b, mid });
            return true;
        };
        if (closedU) for (let j = 0; j + 1 < vs.length; j++) {
            const a = grid[1][j] === -1 ? null : grid[1][j], b = grid[1][j + 1] === -1 ? null : grid[1][j + 1];
            if (a === null || b === null || !addCut(a, b, nurbsSurfacePoint(s, us[1], (vs[j] + vs[j + 1]) / 2))) return stopAt(fi);
        }
        if (closedV) for (let i = 0; i + 1 < us.length; i++) {
            const a = grid[i][1] === -1 ? null : grid[i][1], b = grid[i + 1][1] === -1 ? null : grid[i + 1][1];
            if (a === null || b === null || !addCut(a, b, nurbsSurfacePoint(s, (us[i] + us[i + 1]) / 2, vs[1]))) return stopAt(fi);
        }
        // The seam's runs, likewise (its grid points on `u0` or `v0`, the same points as on `u1` or `v1`).
        if (seamU) for (let j = 0; j + 1 < vs.length; j++) {
            const a = grid[0][j] === -1 ? null : grid[0][j], b = grid[0][j + 1] === -1 ? null : grid[0][j + 1];
            if (a === null || b === null || !addCut(a, b, nurbsSurfacePoint(s, us[0], (vs[j] + vs[j + 1]) / 2))) return null;
        }
        if (seamV) for (let i = 0; i + 1 < us.length; i++) {
            const a = grid[i][0] === -1 ? null : grid[i][0], b = grid[i + 1][0] === -1 ? null : grid[i + 1][0];
            if (a === null || b === null || !addCut(a, b, nurbsSurfacePoint(s, (us[i] + us[i + 1]) / 2, vs[0]))) return null;
        }
    }

    // ── a trimmed face whose surface closes on itself, cut along a parameter
    // line across the closed direction into faces on the two open halves
    // (`rhino3dmSeamCut.ts`). Where the line crosses a trim, its edge gets a
    // vertex; each run of the line inside the face is a new edge, the
    // surface's own parameter line, shared by the faces either side.
    /** A vertex on Rhino edge `e` at `p` (one already there, a neighbor's cut, is reused); every face on `e` has it. */
    const vertexOnEdge = (e: number, p: Vec3): number | null => {
        const c = edges[e], ends = edgeEnds[e];
        if (!ends) return null;
        // A crossing at one of the edge's ends is that end (the cut runs through a corner of the loop, ABC 0007 00072399).
        const near = ends.reduce((a, b) => (dist(V[a], p) <= dist(V[b], p) ? a : b));
        if (dist(V[near], p) <= fitTol) return near;
        const r = closestOnCurve((t) => c.pointAt(t), p, c.domain[0], c.domain[1], 64, fitTol);
        if (r.d > fitTol) return null;
        const list = splits.get(e) ?? [];
        const got = list.find((x) => dist(V[x.v], p) <= fitTol);
        if (got) return got.v;
        const w = V.push(p) - 1;
        list.push({ t: r.t, v: w });
        splits.set(e, list);
        faces.forEach((g, gi) => { if (g.loops.some((l) => l.trims.some((t) => t.edge === e))) faceVerts[gi].add(w); });
        return w;
    };
    /** Uses of each edge over all faces' loops, and the seam edges let go ({@link withoutOwnSeams}). */
    const edgeUses = new Map<number, number>();
    for (const f of faces) for (const l of f.loops) for (const t of l.trims) edgeUses.set(t.edge, (edgeUses.get(t.edge) ?? 0) + 1);
    const droppedSeams = new Set<number>();
    const seamCuts = new Map<number, { halves: [ImportNurbsSurface, ImportNurbsSurface]; faces: SeamCutFace[]; at: number[]; lines: Map<string, number>; inverted: boolean }>();
    for (let fi = 0; fi < faces.length; fi++) {
        let f = faces[fi];
        // Closed both ways, its loops closing in `v` as they run (a patch on a torus that winds round neither way, ABC 00069314): cut in `u` alone.
        if (f.nurbs && f.trimChains && f.closedU && f.closedV && loopsCloseIn(f.trimChains, 1, nurbsDomain(f.nurbs)[3] - nurbsDomain(f.nurbs)[2])) faces[fi] = f = { ...f, closedV: false };
        if (!f.nurbs || !f.trimChains || !(f.closedU || f.closedV)) continue;
        if (f.closedU && f.closedV) return null;
        const dir = f.closedU ? 'u' : 'v';
        const s = f.nurbs;
        const [u0, u1, v0, v1] = nurbsDomain(s);
        const [lo, hi] = dir === 'u' ? [u0, u1] : [v0, v1];
        const at0 = cutAt(dir === 'u' ? s.knotsU : s.knotsV, lo, hi);
        // Loops that run clockwise in `(u, v)` (a face turned over against its surface, read so) are cut in a mirrored frame.
        // The poles a loop winding round the closed direction may close on (a dome's rim round its pole): `v`-sides only.
        const poles = dir === 'u' ? [0, s.countV - 1].filter((j) => isPoleRow(s, j)).map((j) => (j === 0 ? v0 : v1)) : [];
        // With a pole at each end, a loop reads in either frame: as the patch it bounds, or as the surface less that
        // patch (a spindle less a patch across its seam, ABC 00070288). The face's own sense says which: its loops
        // run with the face to their left about its normal, so in `(u, v)` to their right where it is turned over
        // against its surface, unless its `u` and `v` were swapped to put its poles on `v`-sides (ABC 00069314's
        // spheres turned over; 00070288's spindle swapped).
        const mirrored = poles.length === 2 && f.reversed !== !!f.swapped;
        const frames: SeamDir[] = mirrored ? [`-${dir}`, dir] : [dir, `-${dir}`];
        // The cut in the first frame that makes one, and the other frame's reading of the same loops.
        const seamCut = (chains: TrimChain[][]) => {
            const first = chooseSeamCut(chains, frames[0], lo, hi, at0, poles);
            const second = chooseSeamCut(chains, frames[1], lo, hi, at0, poles);
            const read = first ? { ...first, frame: frames[0], other: second } : second ? { ...second, frame: frames[1], other: first } : null;
            // In the frame that reads the face, a trim lying on the seam with the face beyond it is seated on the
            // seam's other side, and the cut made again ({@link chooseSeamCut}'s `seat`, ABC 00066670); only there,
            // as in the other frame every such trim has the face beyond it.
            const seated = read && chooseSeamCut(chains, read.frame, lo, hi, at0, poles, true);
            return read && seated ? { ...read, ...seated } : read;
        };
        // A seam another trim crosses is let go first ({@link seamCrossed}).
        const crossed = f.loops.some((l, li) => seamCrossed(f.trimChains![li], (i) => { const t = l.trims[i]; return t.edge >= 0 && edgeUses.get(t.edge) === 2 && l.trims.some((x, k) => k !== i && x.edge === t.edge && x.rev !== t.rev); }));
        let cut = crossed ? null : seamCut(f.trimChains);
        if (!cut) {
            // A hole across the face's own seam edge (which then runs through the hole): the seam let go, the face
            // read as a band bounded by its loops alone, the cut made along the surface's seam as well.
            const parted = withoutOwnSeams(f, edgeUses);
            if (parted) cut = seamCut(parted.face.trimChains!);
            if (!cut || !parted) return null;
            faces[fi] = f = parted.face;
            for (const e of parted.seams) droppedSeams.add(e);
        }
        const halves = keepPoles(s, splitNurbsSurface(s, dir, cut.m));
        const at: number[] = [];
        for (const c of cut.crossings) {
            if (c.pole) {
                // Where the cut runs on to a pole: the pole's vertex, one of the face's if it has one there.
                const p = nurbsSurfacePoint(s, c.uv[0], c.uv[1]);
                let w = [...faceVerts[fi]].find((x) => dist(V[x], p) <= fitTol);
                if (w === undefined) faceVerts[fi].add(w = V.push(p) - 1);
                at.push(w);
                continue;
            }
            // A crossing of a pole's singular trim is the pole itself.
            const tr = f.loops[c.loop].trims[c.trim], e = tr.edge;
            // A seam crossing where a trim starts is that trim's start.
            const w = e < 0 || (c.seam && c.piece === 0) ? (tr.sv >= 0 ? tr.sv : null) : vertexOnEdge(e, nurbsSurfacePoint(s, c.uv[0], c.uv[1]));
            if (w === null) return null;
            at.push(w);
        }
        // The runs of the line: along the lower half's side on it (side 1 is `u = m`, side 2 `v = m`); a
        // run of the seam along its side on `lo` (side 3 is `u = lo`, side 0 `v = lo`).
        const lines = new Map<string, number>();
        const along = dir === 'u' ? 1 : 0;
        for (const sf of cut.faces) for (const l of sf.loops) for (const part of l) {
            if (part.kind !== 'cut') continue;
            const key = `${Math.min(part.from, part.to)}:${Math.max(part.from, part.to)}`;
            if (lines.has(key)) continue;
            const pa = cut.crossings[part.from].uv, pb = cut.crossings[part.to].uv;
            if (at[part.from] === at[part.to]) return null;
            const side = cut.crossings[part.from].seam ? (dir === 'u' ? 3 : 0) : dir === 'u' ? 1 : 2;
            const z = sidePieces(halves[0], side, Math.min(pa[along], pb[along]), Math.max(pa[along], pb[along]));
            const mid = nurbsSurfacePoint(s, (pa[0] + pb[0]) / 2, (pa[1] + pb[1]) / 2);
            lines.set(key, G.length);
            G.push({ from: at[part.from], to: at[part.to], mid, beziers: pa[along] < pb[along] ? z : z.reverse().map(reverseBezier) });
        }
        // A cut in the mirrored frame reads the region to the right of the loops: the face's, where the file marks
        // it against its surface but runs its loops as if with it (ABC 00069314: eight quarters of two spheres). Its
        // pieces then run clockwise in `(u, v)`, which the kernel refuses; the surface faces as the face does, so the
        // face is taken with its surface, its loops the other way in `(u, v)` and the same way along its edges. Only
        // where the other frame reads none or the rest of the surface: a clockwise reading in the plain frame, or
        // one that is not the other's complement, is not the face's (a trim on the seam read on its wrong side).
        const area = (c: { faces: SeamCutFace[] }) => c.faces.reduce((a, sf) => a + sf.loops.reduce((b, l) => b + partsArea(l), 0), 0);
        const whole = 2 * (u1 - u0) * (v1 - v0);
        const inverted = mirrored && cut.faces.every((sf) => sf.loops.reduce((a, l) => a + partsArea(l), 0) < 0)
            && (!cut.other || Math.abs(Math.abs(area(cut)) + Math.abs(area(cut.other)) - whole) <= SEAM_COMPLEMENT_REL * whole);
        if (inverted) faces[fi] = f = { ...f, reversed: !f.reversed };
        seamCuts.set(fi, { halves, faces: cut.faces, at, lines, inverted });
    }

    // ── a flat face's seam: an edge its one loop runs both ways, on no other
    // face (a revolved disc's). It is dropped, parting the loop in two along it.
    const trimCount = new Map<number, number>();
    for (const f of faces) for (const l of f.loops) for (const t of l.trims) trimCount.set(t.edge, (trimCount.get(t.edge) ?? 0) + 1);
    const seams = new Set<number>(droppedSeams);
    const flatLoops = faces.map((f) => (f.nurbs ? [] : f.ruled || f.tip ? f.loops : f.loops.flatMap((l) => partAtSeams(l, trimCount, seams, edges))));
    /** Edges a curved (NURBS) face uses: their curve must follow its surface, not an arc. */
    const besideNurbs = new Set<number>();
    for (const f of faces) if (f.nurbs) for (const l of f.loops) for (const t of l.trims) besideNurbs.add(t.edge);

    // ── the Rhino edges, each a run of shell edges between its splits
    const runs = new Map<number, number[]>();
    let segmentedCurvedEdges = 0;
    const usedEdges = [...new Set(faces.flatMap((f) => f.loops.flatMap((l) => l.trims.map((t) => t.edge))).filter((e) => e >= 0 && !seams.has(e)))];
    for (const e of usedEdges) {
        const ends = edgeEnds[e];
        if (!ends) return null;
        const c = edges[e];
        const [t0, t1] = c.domain;
        const split = splits.get(e) ?? [];
        // A circle between flat, ruled and cone-tip faces only, whole: one arc edge.
        if (c.arc && !split.length && !besideNurbs.has(e)) {
            runs.set(e, [G.push({ from: ends[0], to: ends[1], rhino: { edge: e, t0, t1 }, mid: v3(c.pointAt((t0 + t1) / 2)), arc: c.arc }) - 1]);
            continue;
        }
        const pts = [{ t: t0, v: ends[0] }, ...split.sort((a, b) => a.t - b.t), { t: t1, v: ends[1] }];
        const run: number[] = [];
        for (let k = 0; k + 1 < pts.length; k++) {
            const a = pts[k], b = pts[k + 1];
            if (b.t - a.t <= 0) return null;
            run.push(G.length);
            G.push({ from: a.v, to: b.v, rhino: { edge: e, t0: a.t, t1: b.t }, mid: v3(c.pointAt((a.t + b.t) / 2)) });
        }
        runs.set(e, run);
    }

    // ── each face's loops, as shell-edge uses
    const loops: Use[][][] = faces.map(() => []);
    // Flat faces: their trims, each trim its edge's run.
    /** A trimmed face's loops: each trim's curve and its uses, in Rhino's orientation, outer loop first; on its surface (a half of it, when cut). */
    const trimmedLoops: { fi: number; s: ImportNurbsSurface; tl: { chain: TrimChain; uses: Use[] }[][] }[] = [];
    const turned = (f: ShellFaceInput, uses: Use[]): Use[] => (f.reversed ? [...uses].reverse().map(([g, r]) => [g, !r] as Use) : uses);
    for (let fi = 0; fi < faces.length; fi++) {
        const f = faces[fi];
        const sc = seamCuts.get(fi);
        if (sc) {
            const startOf = ([g, r]: Use) => (r ? G[g].to : G[g].from), endOf = ([g, r]: Use) => (r ? G[g].from : G[g].to);
            const partUses = (part: SeamPart): Use[] | 'none' | null => {
                if (part.kind === 'pole') return [];
                if (part.kind === 'cut') {
                    const g = sc.lines.get(`${Math.min(part.from, part.to)}:${Math.max(part.from, part.to)}`)!;
                    return [[g, G[g].from !== sc.at[part.from]]];
                }
                const t = f.loops[part.loop].trims[part.trim];
                // A pole's singular trim: no edge, the loop passes through the pole.
                if (t.edge < 0) return [];
                if (seams.has(t.edge)) return null;
                const along: Use[] = runs.get(t.edge)!.map((g) => [g, false]);
                const uses = t.rev ? along.reverse().map(([g]) => [g, true] as Use) : along;
                const i0 = part.from === null ? 0 : uses.findIndex((u) => startOf(u) === sc.at[part.from!]);
                const i1 = part.to === null ? uses.length - 1 : uses.findIndex((u) => endOf(u) === sc.at[part.to!]);
                // A crossing at the trim's own end, not its start (the cut through a corner of the loop, ABC 0007
                // 00072399), leaves none of the trim on that side; likewise one at its start, not its end.
                if (i0 < 0 && uses.length && sc.at[part.from!] === endOf(uses[uses.length - 1])) return [];
                if (i1 < 0 && uses.length && sc.at[part.to!] === startOf(uses[0])) return [];
                // A closed trim (its start its end) crossed at that vertex: the part is all of it or none, as its run in `(u, v)` is
                // most of the trim's or a sliver (ABC 00069149: the seam crossed a hair past a hole's vertex).
                if (uses.length && startOf(uses[0]) === endOf(uses[uses.length - 1]) && (part.from === null) !== (part.to === null)
                    && sc.at[(part.from ?? part.to)!] === startOf(uses[0]) && 2 * chainRun(part.chain) < chainRun(f.trimChains![part.loop][part.trim])) return 'none';
                return i0 >= 0 && i1 === i0 - 1 ? 'none' : i0 < 0 || i1 < i0 ? null : uses.slice(i0, i1 + 1); // crossed twice at one vertex: none of it
            };
            for (const sf of sc.faces) {
                const tl: { chain: TrimChain; uses: Use[] }[][] = [];
                for (const l of sf.loops) {
                    const trims: { chain: TrimChain; uses: Use[] }[] = [];
                    for (const part of l) {
                        const uses = partUses(part);
                        if (!uses) return null;
                        // A sliver of a trim (its neighbors meet across it) is left out; an empty part on no edge is a pole's.
                        if (uses !== 'none') trims.push({ chain: part.chain, uses });
                    }
                    if (sc.inverted) trims.reverse().forEach((t, k) => { trims[k] = { chain: chainReversed(t.chain), uses: [...t.uses].reverse().map(([g, r]) => [g, !r] as Use) }; });
                    tl.push(trims);
                    loops[fi].push(turned(f, trims.flatMap((x) => x.uses)));
                }
                trimmedLoops.push({ fi, s: sc.halves[sf.side], tl });
            }
            continue;
        }
        if (f.trimChains) {
            const order = f.loops.map((_, li) => li).sort((a, b) => Number(f.loops[b].outer) - Number(f.loops[a].outer));
            const tl: { chain: TrimChain; uses: Use[] }[][] = [];
            for (const li of order) {
                const l = f.loops[li], trims: { chain: TrimChain; uses: Use[] }[] = [];
                for (let ti = 0; ti < l.trims.length; ti++) {
                    const t = l.trims[ti];
                    if (t.edge < 0) { trims.push({ chain: f.trimChains[li][ti], uses: [] }); continue; }
                    if (seams.has(t.edge)) return null;
                    const along: Use[] = runs.get(t.edge)!.map((g) => [g, false]);
                    trims.push({ chain: f.trimChains[li][ti], uses: t.rev ? along.reverse().map(([g]) => [g, true] as Use) : along });
                }
                tl.push(trims);
                loops[fi].push(turned(f, trims.flatMap((x) => x.uses)));
            }
            trimmedLoops.push({ fi, s: f.nurbs!, tl });
            continue;
        }
        if (f.nurbs) continue;
        const ordered = [...flatLoops[fi]].sort((a, b) => Number(b.outer) - Number(a.outer));
        for (const l of ordered) {
            const uses: Use[] = [];
            for (const t of l.trims) {
                if (t.edge < 0) return null;
                const run = runs.get(t.edge)!;
                const along: Use[] = run.map((g) => [g, false]);
                uses.push(...(t.rev ? along.reverse().map(([g]) => [g, true] as Use) : along));
            }
            loops[fi].push(f.reversed ? uses.reverse().map(([g, r]) => [g, !r] as Use) : uses);
        }
    }
    // NURBS pieces: the vertices on the boundary in order, and the edge along it between each two.
    const pieceLoops: { use: Use; sa: number; sb: number }[][] = [];
    for (const p of pieces) {
        const f = faces[p.face];
        const on: { w: number; s: number }[] = [];
        for (const w of faceVerts[p.face]) {
            // A vertex a thousandth of the file's tolerance from a corner is at it.
            const r = onPerimeter(p, V[w], tol * SHELL_TRIM_TOLERANCE_FLOOR_REL);
            if (r.d <= fitTol) on.push({ w, s: r.s });
        }
        on.sort((a, b) => a.s - b.s);
        if (on.length < 2) return stopAt(p.face);
        const candidates = [...f.loops.flatMap((l) => l.trims.flatMap((t) => (t.edge >= 0 ? runs.get(t.edge)! : []))), ...cutEdges[p.face]];
        const loop: { use: Use; sa: number; sb: number }[] = [];
        for (let k = 0; k < on.length; k++) {
            const a = on[k], b = on[(k + 1) % on.length];
            const sa = a.s, sb = k + 1 < on.length ? b.s : b.s + 4;
            if (sb - sa < UNIT_ZERO) return stopAt(p.face);
            const g = candidates.find((x) => {
                const e = G[x];
                if (!((e.from === a.w && e.to === b.w) || (e.from === b.w && e.to === a.w))) return false;
                const r = onPerimeter(p, e.mid);
                if (r.d > fitTol) return false;
                const s = r.s < sa - PARAM_RESOLUTION ? r.s + 4 : r.s;
                return s > sa && s < sb;
            });
            if (g === undefined) return stopAt(p.face);
            loop.push({ use: [g, G[g].from !== a.w], sa, sb });
        }
        pieceLoops.push(loop);
    }

    // ── each shell edge's curve
    // A straight edge of a ruled face or a cone tip stays straight beside a NURBS piece: it is one of
    // the face's rulings, which the kernel takes only as straight edges (NIST STC 07: a hole's
    // half-cylinder wall beside a fillet patch).
    const rulings = new Set<number>();
    faces.forEach((f) => {
        if (!f.ruled && !f.tip) return;
        for (const l of f.loops) for (const t of l.trims) if (t.edge >= 0 && edges[t.edge].isLinear()) for (const g of runs.get(t.edge) ?? []) rulings.add(g);
    });
    pieces.forEach((p, k) => {
        for (const { use: [g, rev], sa, sb } of pieceLoops[k]) {
            if (G[g].beziers || rulings.has(g)) continue;
            // A vertex a hair past a knot (the pole of a neighbor's surface, ABC 00072586) leaves a sliver of a
            // piece there: none, its neighbor run on to the vertex.
            const arc = withoutSlivers(arcPieces(p, sa, sb), V[rev ? G[g].to : G[g].from], V[rev ? G[g].from : G[g].to], tol, fitTol);
            G[g].beziers = rev ? arc.reverse().map(reverseBezier) : arc;
        }
    });
    // An edge of a trimmed face not along an untrimmed one: Rhino's own
    // curve, exactly (its NURBS form cut into Bézier pieces).
    const onTrimmed = new Set<number>();
    for (const { tl } of trimmedLoops) for (const l of tl) for (const t of l) for (const [g] of t.uses) onTrimmed.add(g);
    if (input.exactFlatEdges) G.forEach((e, g) => { if (e.rhino && edges[e.rhino.edge].nurbs) onTrimmed.add(g); });
    for (const g of onTrimmed) {
        const e = G[g];
        if (e.beziers || e.arc || !e.rhino) continue;
        const c = edges[e.rhino.edge];
        if (c.isLinear()) continue;
        if (!c.nurbs) return null;
        const [d0, d1] = c.domain, [n0, n1] = [c.nurbs.knots[c.nurbs.degree], c.nurbs.knots[c.nurbs.controls.length]];
        // A split a hair from a knot (a cut along the surface's own knot line) is at the knot: no sliver of a piece.
        const knots = c.nurbs.knots;
        const map = (t: number) => {
            const x = n0 + ((t - d0) / (d1 - d0)) * (n1 - n0);
            const k = knots.find((q) => Math.abs(q - x) <= PARAM_RESOLUTION * (n1 - n0));
            return k ?? x;
        };
        const z = nurbsCurvePieces(c.nurbs, map(e.rhino.t0), map(e.rhino.t1));
        if (!z || dist(z[0].controls[0], V[e.from]) > fitTol || dist(z[z.length - 1].controls.at(-1)!, V[e.to]) > fitTol) return null;
        e.beziers = z; // every piece: leaving out an end sliver here broke ABC 0007 00072680 and 00075507
    }
    for (const e of G) {
        if (e.beziers || e.arc || !e.rhino) continue;
        const c = edges[e.rhino.edge];
        if (c.isLinear()) continue;
        // Between flat faces only: one segment per 10 degrees the edge turns.
        const { t0, t1 } = e.rhino;
        const N = 64, dense: Vec3[] = [];
        for (let i = 0; i <= N; i++) dense.push(v3(c.pointAt(t0 + ((t1 - t0) * i) / N)));
        let turn = 0;
        for (let i = 1; i < N; i++) {
            const a = sub(dense[i], dense[i - 1]), b = sub(dense[i + 1], dense[i]);
            const la = norm(a), lb = norm(b);
            if (la > 0 && lb > 0) turn += Math.acos(Math.max(-1, Math.min(1, dot(a, b) / (la * lb))));
        }
        const n = Math.max(2, Math.min(256, Math.ceil(turn / (Math.PI / 18))));
        e.polyline = [];
        for (let i = 1; i < n; i++) e.polyline.push(v3(c.pointAt(t0 + ((t1 - t0) * i) / n)));
        segmentedCurvedEdges++;
    }

    // ── the shell: every Bézier piece or segment an edge, the joints vertices
    const out: Omit<ImportShell, 'fallback'> = { vertices: V, edges: [], faces: [] };
    const chains: number[][] = G.map((e) => {
        const ids: number[] = [];
        if (e.arc) {
            ids.push(out.edges.push({ from: e.from, to: e.to, arc: e.arc }) - 1);
        } else if (e.beziers?.length) {
            let at = e.from;
            e.beziers.forEach((z, i) => {
                const last = i === e.beziers!.length - 1;
                const to = last ? e.to : out.vertices.push(v3(z.controls.at(-1)!)) - 1;
                // Each piece ends exactly at its vertices.
                const controls = [out.vertices[at], ...z.controls.slice(1, -1), out.vertices[to]];
                ids.push(out.edges.push({ from: at, to, bezier: { controls, weights: z.weights } }) - 1);
                at = to;
            });
        } else {
            const pts = [e.from, ...(e.polyline ?? []).map((p) => out.vertices.push(p) - 1), e.to];
            for (let i = 0; i + 1 < pts.length; i++) ids.push(out.edges.push({ from: pts[i], to: pts[i + 1] }) - 1);
        }
        return ids;
    });
    if (out.edges.some((e) => e.from === e.to && !e.arc)) return null;
    const expand = (uses: Use[]): number[] => uses.flatMap(([g, rev]) => (rev ? [...chains[g]].reverse().map((e) => -(e + 1)) : chains[g]));

    // Oriented: each shell edge run at most once each way, and at least once.
    const runsOf = new Map<number, number>();
    const all: Use[] = [...loops.flat(2), ...pieceLoops.flat().map((x) => x.use)];
    for (const [g, rev] of all) {
        const bit = rev ? 2 : 1, had = runsOf.get(g) ?? 0;
        if (had & bit) return null;
        runsOf.set(g, had | bit);
    }
    if (G.some((_, g) => !runsOf.has(g))) return null;

    for (let fi = 0; fi < faces.length; fi++) {
        if (faces[fi].nurbs) continue;
        out.faces.push({ loops: loops[fi].map(expand), ...(faces[fi].ruled ? { ruled: true } : {}), ...(faces[fi].tip ? { tip: true } : {}), ...carried(faces[fi]) });
    }
    for (const { fi, s, tl } of trimmedLoops) {
        const t = trimmedFace(faces[fi], s, tl, chains, out, fitTol, tol);
        if (!t || !t.loops.every((l) => loopCloses(out, l))) return stopAt(fi);
        out.faces.push({ ...t, ...carried(faces[fi]) });
    }
    for (let k = 0; k < pieces.length; k++) {
        const p = pieces[k], f = faces[p.face];
        const samples = exactSamples(p, f, tol);
        if (!samples) return null;
        const loop = expand(pieceLoops[k].map((x) => x.use));
        if (!loopCloses(out, loop)) return stopAt(p.face);
        out.faces.push({ surface: { nurbs: p.s, samples }, loops: [loop], ...carried(f) });
    }
    return { shell: out, segmentedCurvedEdges };
}

/** Whether each use of a loop ends where the next starts (the shell builder refuses a loop that does not, the whole shell with it). */
function loopCloses(shell: Pick<ImportShell, 'edges'>, loop: readonly number[]): boolean {
    const ends = (x: number) => { const e = shell.edges[x >= 0 ? x : -x - 1]; return x >= 0 ? [e.from, e.to] : [e.to, e.from]; };
    return loop.every((x, k) => ends(x)[1] === ends(loop[(k + 1) % loop.length])[0]);
}

/**
 * A trimmed face with the seam edges it runs both ways in one loop, on no
 * other face, taken out: each such loop parted in two along its seam, the
 * trims' chains with it; `null` when it has none, or a part would be empty.
 * @internal
 */
export function withoutOwnSeams(f: ShellFaceInput, edgeUses: Map<number, number>): { face: ShellFaceInput; seams: number[] } | null {
    const seams: number[] = [];
    type Loop = { outer: boolean; trims: ShellTrim[]; chains: TrimChain[] };
    const part = (l: Loop): Loop[] | null => {
        const t = l.trims;
        for (let i = 0; i < t.length; i++) {
            if (t[i].edge < 0 || edgeUses.get(t[i].edge) !== 2) continue;
            const j = t.findIndex((x, k) => k > i && x.edge === t[i].edge && x.rev !== t[i].rev);
            if (j < 0) continue;
            seams.push(t[i].edge);
            const a = { trims: t.slice(i + 1, j), chains: l.chains.slice(i + 1, j) };
            const b = { trims: [...t.slice(j + 1), ...t.slice(0, i)], chains: [...l.chains.slice(j + 1), ...l.chains.slice(0, i)] };
            if (!a.trims.length || !b.trims.length) return null;
            const pa = part({ outer: false, ...a }), pb = part({ outer: l.outer, ...b });
            return pa && pb ? [...pb, ...pa] : null;
        }
        return [l];
    };
    const loops: Loop[] = [];
    for (let li = 0; li < f.loops.length; li++) {
        const p = part({ ...f.loops[li], chains: f.trimChains![li] });
        if (!p) return null;
        loops.push(...p);
    }
    if (!seams.length) return null;
    return { face: { ...f, loops: loops.map(({ outer, trims }) => ({ outer, trims })), trimChains: loops.map((l) => l.chains) }, seams };
}

/** Grid the exactness check and the oracle's samples are taken on. */
const EXACT_GRID = 4;

/**
 * Points of a piece by Rhino's own evaluator at the piece's (u, v), each
 * checked against the piece itself; `null` when one strays by more than
 * `tol`. A reversed face's piece is its surface transposed: its (u, v)
 * is the NURBS form's (v, u).
 */
/**
 * A flat face's loop with the seams it runs both ways taken out: the loop
 * parted in two along each, the one that encloses more area kept outer
 * when the loop was. A seam is an edge with no other trim than these two.
 */
function partAtSeams(
    l: { outer: boolean; trims: ShellTrim[] }, trimCount: Map<number, number>, seams: Set<number>, edges: ShellEdgeCurve[],
): { outer: boolean; trims: ShellTrim[] }[] {
    const t = l.trims;
    for (let i = 0; i < t.length; i++) {
        if (t[i].edge < 0 || trimCount.get(t[i].edge) !== 2) continue;
        const j = t.findIndex((x, k) => k > i && x.edge === t[i].edge && x.rev !== t[i].rev);
        if (j < 0) continue;
        seams.add(t[i].edge);
        const a = t.slice(i + 1, j), b = [...t.slice(j + 1), ...t.slice(0, i)];
        if (!a.length || !b.length) return [];
        const [big, small] = loopArea(a, edges) >= loopArea(b, edges) ? [a, b] : [b, a];
        return [
            ...partAtSeams({ outer: l.outer, trims: big }, trimCount, seams, edges),
            ...partAtSeams({ outer: false, trims: small }, trimCount, seams, edges),
        ];
    }
    return [l];
}

/** The area a chain of trims encloses (Newell), from points along each edge. */
function loopArea(trims: ShellTrim[], edges: ShellEdgeCurve[]): number {
    const pts: number[][] = [];
    for (const tr of trims) {
        const c = edges[tr.edge], [t0, t1] = c.domain;
        for (let k = 0; k < 8; k++) pts.push(c.pointAt(tr.rev ? t1 - ((t1 - t0) * k) / 8 : t0 + ((t1 - t0) * k) / 8));
    }
    const n = [0, 0, 0];
    for (let k = 0; k < pts.length; k++) {
        const p = pts[k], q = pts[(k + 1) % pts.length];
        n[0] += (p[1] - q[1]) * (p[2] + q[2]);
        n[1] += (p[2] - q[2]) * (p[0] + q[0]);
        n[2] += (p[0] - q[0]) * (p[1] + q[1]);
    }
    return norm(n) / 2;
}

function exactSamples(p: Piece, f: ShellFaceInput, tol: number): ImportSurfaceFace['samples'] | null {
    const [u0, u1, v0, v1] = p.dom;
    const samples: ImportSurfaceFace['samples'] = [];
    for (let a = 0; a <= EXACT_GRID; a++) for (let b = 0; b <= EXACT_GRID; b++) {
        const u = u0 + ((u1 - u0) * a) / EXACT_GRID, v = v0 + ((v1 - v0) * b) / EXACT_GRID;
        // The face's own `(u, v)` at this point of the piece.
        const [fu, fv] = p.turned ? [v, p.turned[0] + p.turned[1] - u] : [u, v];
        const q = f.reversed ? f.at?.(fv, fu) : f.at?.(fu, fv);
        if (!q || dist(q, nurbsSurfacePoint(p.s, u, v)) > tol) return null;
        samples.push({ uv: [u, v], p: q });
    }
    return samples;
}

/**
 * A trimmed face of the shell: its loops as kernel-edge uses, each use's
 * piece of its trim (cut where the use's edge ends, the deviation from
 * the edge measured), and probes beside its trims; turned over when the
 * face is reversed (the surface transposed, so `S_u × S_v` is the face's
 * normal, each loop and trim the other way). `null` when a trim does not
 * follow its edges within `fitTol` and the quarter of it a trim is fitted
 * to ({@link SHELL_TRIM_EDGE_GAP_REL}): an edge may itself lie `fitTol` off
 * the surface its trim is on.
 */
function trimmedFace(
    f: ShellFaceInput,
    s: ImportNurbsSurface,
    tl: { chain: TrimChain; uses: Use[] }[][],
    chains: number[][],
    out: Omit<ImportShell, 'fallback'>,
    fitTol: number,
    tol: number,
): ImportShell['faces'][number] | null {
    const ends = (x: number): [number, number] => (x >= 0 ? [out.edges[x].from, out.edges[x].to] : [out.edges[-x - 1].to, out.edges[-x - 1].from]);
    const curveOf = (x: number): ImportBezierN[] | [Vec3, Vec3] => {
        const e = out.edges[x >= 0 ? x : -x - 1];
        return e.bezier ? [e.bezier] : [out.vertices[e.from], out.vertices[e.to]];
    };
    const loops: number[][] = [], trims: ImportShellTrim[][] = [], held: TrimChain[] = [];
    for (const l of tl) {
        const ids: number[] = [], cut: TrimChain[] = [], afterPole: boolean[] = [];
        let pole = false;
        for (const t of l) {
            // A pole's singular trim runs along no edge.
            if (t.uses.length === 0) { pole = true; continue; }
            const kernel = t.uses.flatMap(([g, rev]) => (rev ? [...chains[g]].reverse().map((e) => -(e + 1)) : chains[g]));
            const inner = kernel.slice(0, -1).map((x) => out.vertices[ends(x)[1]]);
            const parts = cutChain(t.chain, s, inner, fitTol);
            if (!parts || parts.length !== kernel.length) return null;
            for (let k = 0; k < kernel.length; k++) {
                ids.push(kernel[k]);
                cut.push(parts[k]);
                afterPole.push(k === 0 && pole);
            }
            pole = false;
        }
        if (pole && afterPole.length) afterPole[0] = true;
        // The measured deviation, with room for rounding and for the samples
        // between the ones measured; the trims as the file has them where
        // closing a gap takes one off its edge.
        const fitted = (parts: TrimChain[]): ImportShellTrim[] | null => {
            const fit: ImportShellTrim[] = [];
            for (let k = 0; k < parts.length; k++) {
                const dev = chainDeviation(parts[k], s, curveOf(ids[k]));
                if (!(dev <= SHELL_TRIM_EDGE_GAP_REL * fitTol)) return null;
                fit.push(toShellTrim(parts[k], Math.max(1.5 * dev, tol * SHELL_TRIM_TOLERANCE_FLOOR_REL)));
            }
            return fit;
        };
        const joined = joinTrims(cut, afterPole, s, fitTol);
        let ts = fitted(joined), kept = joined;
        if (!ts) { ts = fitted(cut); kept = cut; }
        if (!ts) return null;
        held.push(kept.flat());
        closeTrimGaps(ts, s, fitTol);
        putVerticesOnPoles(s, ids.flatMap(ends), out, tol);
        loops.push(ids);
        trims.push(ts);
    }
    // Beside the trims as held, a pole's singular trim with them.
    const probes = trimProbes(tl.map((l, li) => (l.some((t) => t.uses.length === 0) ? l.flatMap((t) => t.chain) : held[li])), s);
    const [u0, u1, v0, v1] = nurbsDomain(s);
    const transpose = f.reversed && !hasVPole(s);
    const piece: Piece = { s: transpose ? transposeNurbsSurface(s) : s, dom: transpose ? [v0, v1, u0, u1] : [u0, u1, v0, v1], face: -1 };
    const samples = exactSamples(piece, { ...f, reversed: transpose }, tol);
    if (!samples) return null;
    if (!f.reversed) return { surface: { nurbs: s, samples }, loops, trims, probes };
    if (hasVPole(s)) {
        // Turned over across `u` (u ↦ u0 + u1 − u) rather than transposed,
        // so a pole stays on a `v`-side, where the kernel reads one.
        const flip = (q: readonly number[]): [number, number] => [u0 + u1 - q[0], q[1]];
        const r = reverseU(s);
        const turned: ImportSurfaceFace['samples'] = samples.map((q) => ({ uv: flip(q.uv), p: q.p }));
        if (turned.some((q) => dist(q.p, nurbsSurfacePoint(r, q.uv[0], q.uv[1])) > tol)) return null;
        return {
            surface: { nurbs: r, samples: turned },
            loops: loops.map((l) => [...l].reverse().map((x) => -x - 1)),
            trims: trims.map((l) => [...l].reverse().map((t) => ({
                pieces: [...t.pieces].reverse().map((p) => ({
                    controls: [flip(p.controls[3]), flip(p.controls[2]), flip(p.controls[1]), flip(p.controls[0])] as ImportShellTrim['pieces'][number]['controls'],
                    weights: [p.weights[3], p.weights[2], p.weights[1], p.weights[0]] as ImportShellTrim['pieces'][number]['weights'],
                })),
                tolerance: t.tolerance,
            }))),
            probes: probes.map((p) => ({ uv: flip(p.uv), inside: p.inside })),
        };
    }
    return {
        surface: { nurbs: piece.s, samples },
        loops: loops.map((l) => [...l].reverse().map((x) => -x - 1)),
        trims: trims.map((l) => [...l].reverse().map((t) => turnShellTrim(t, true))),
        probes: probes.map((p) => ({ uv: [p.uv[1], p.uv[0]], inside: p.inside })),
    };
}

/** Twice the signed area a loop of a seam cut's parts encloses in `(u, v)`, each piece at sixteen points. */
function partsArea(l: readonly SeamPart[]): number {
    const pts = l.flatMap((part) => part.chain.flatMap((z) => Array.from({ length: 16 }, (_, i) => bezierPoint(z, i / 16))));
    let a = 0;
    for (let k = 0; k < pts.length; k++) {
        const p = pts[k], q = pts[(k + 1) % pts.length];
        a += p[0] * q[1] - q[0] * p[1];
    }
    return a;
}

/** A trim chain run the other way. */
function chainReversed(c: TrimChain): TrimChain {
    return [...c].reverse().map((z) => ({
        controls: [z.controls[3], z.controls[2], z.controls[1], z.controls[0]],
        weights: [z.weights[3], z.weights[2], z.weights[1], z.weights[0]],
    }));
}
