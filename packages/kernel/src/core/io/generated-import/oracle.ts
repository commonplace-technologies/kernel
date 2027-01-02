/**
 * The oracle: deterministic checks that decide whether an adapter's
 * output is right, without trusting the adapter.
 *
 * A generated adapter is only as good as what can catch it being wrong.
 * Plausible-looking floats prove nothing (a drafting app's reverse-engineering
 * spike learned that the expensive way), so every check here is one an
 * adapter that decoded the bytes WRONGLY is likely to fail:
 *
 * - `declared-plane`: the source's own stored plane per face against the
 *   decoded vertices. Near zero only if vertices, loops and ids all
 *   decoded correctly. The strongest check, when the format offers it.
 * - `planar`, `simple-loops`, `holes-inside`: a mis-ordered loop (a wrong
 *   edge-direction flag, a wrong id) shows up as a bent or self-crossing
 *   polygon.
 * - `orientation`: outer loops either all agree with their stored plane
 *   normals or all disagree. A mix is a decode error, not a modeling
 *   choice.
 * - `surfaces`: a face held as a NURBS surface (`ImportSurfaceFace`) is
 *   well formed, and the surface evaluated here passes through the points
 *   the source's own evaluator put on it. A wrong control order, a weight
 *   left multiplied in, a knot dropped: each moves those points.
 * - `shells`: a B-rep held by its own topology (`ImportShell`) is one:
 *   its edges end at their vertices, its loops run end to end, it runs
 *   no edge twice the same way and leaves none unused, its NURBS faces
 *   pass `surfaces`' test and its flat faces are flat; a trimmed NURBS
 *   face's trims are well formed, run end to end in its `(u, v)` (or
 *   meet across a side of the surface that is one point, a pole), lie on
 *   their edges (the surface's image of each within the trim's tolerance)
 *   and bound a region that holds the probes the source put inside it and
 *   none it put outside. A shell that fails
 *   is a reading error; a reviewed reader's caller builds its fallback
 *   faces instead (`shellsToFacet`).
 * - `unresolved`: what the adapter itself admits it could not decode.
 * - `extent`: the model's size in meters is plausible (ADR-102 D9 — a
 *   wrong unit passes every ratio check).
 *
 * `manifold` is reported, not judged: an open shell is a fact about the
 * model, not an error in the adapter.
 * @internal
 */

import {
    METERS_PER_UNIT,
    type ImportFace,
    type ImportIR,
    type ImportShell,
    type ImportShellArc,
    type ImportShellRevolution,
    type ImportShellTrim,
    type ImportLengthUnit,
    type Vec3,
} from './ImportIR';
import { nurbsDomain, nurbsSurfacePoint, nurbsSurfaceProblem } from './importNurbs';
import { ANGULAR_RESOLUTION, APPROXIMATION_REL, RESOLUTION_REL } from '../../math/tolerances/basis';
import { IMPORT_MIN_EXTENT_METERS, IO_LENGTH_FLOOR, TRIM_JOIN_REL } from '../../math/tolerances/io';
import { hypot2, hypot3 } from '../../math/hypot';
import * as libm from '../../math/fdlibm';
import { maxOf } from '../../lists';

/** @internal */
export type CheckStatus = 'pass' | 'fail' | 'info';

/** @internal */
export interface OracleCheck {
    id: string;
    status: CheckStatus;
    /** One line a person can read. */
    detail: string;
    measured?: number;
    limit?: number;
}

/** @internal */
export interface OracleReport {
    pass: boolean;
    checks: OracleCheck[];
    /** Counts for the report and for the synthesis loop's feedback. */
    stats: { definitions: number; faces: number; loops: number; vertices: number; surfaces?: number; shells?: number };
    /**
     * With `maxBadFaceFraction`: the faces (`definitionId#faceIndex`) that
     * failed a per-face check and must be left out of the build; a
     * surface face is `definitionId#s<index>`.
     */
    badFaces?: Set<string>;
}

/** @internal */
export interface OracleOptions {
    /** Distance tolerance as a fraction of the model's bounding diagonal. */
    relativeTolerance?: number;
    /**
     * A floor under that tolerance, in the IR's units: the source tool's
     * own modeling tolerance (a `.3dm` file states its own).
     */
    absoluteTolerance?: number;
    /**
     * For the planarity check only: also allow a bend up to this fraction
     * of the face's own size. A decoder that mis-orders a loop bends a
     * face by about its size; a real file's slightly bent face is off by
     * far less. Default 0.
     */
    faceRelativeTolerance?: number;
    /** Plausible model diagonal, in meters. */
    extentMeters?: [number, number];
    /** Loops longer than this skip the O(n²) self-crossing test. */
    maxSimpleTestPoints?: number;
    /**
     * For a reviewed reader, not a generated adapter: up to this fraction
     * of faces may fail the per-face checks (`loops`, `planar`,
     * `simple-loops`, `holes-inside`, `surfaces`) and be left out, rather than the
     * whole model refused. Real files carry a few bent or self-touching
     * faces; a decoder that read the bytes wrong makes many. Default 0.
     */
    maxBadFaceFraction?: number;
}

const DEFAULTS: Required<OracleOptions> = {
    relativeTolerance: APPROXIMATION_REL,
    extentMeters: [IMPORT_MIN_EXTENT_METERS, 1e4],
    maxSimpleTestPoints: 4000,
    maxBadFaceFraction: 0,
    absoluteTolerance: 0,
    faceRelativeTolerance: 0,
};

// ── geometry helpers (shared with the builder) ──────────────────────────

/**
 * Newell's normal of a closed polygon (unnormalized; length = 2·area).
 * @internal
 */
export function newellNormal(pts: Vec3[]): Vec3 {
    let x = 0, y = 0, z = 0;
    for (let i = 0; i < pts.length; i++) {
        const a = pts[i];
        const b = pts[(i + 1) % pts.length];
        x += (a[1] - b[1]) * (a[2] + b[2]);
        y += (a[2] - b[2]) * (a[0] + b[0]);
        z += (a[0] - b[0]) * (a[1] + b[1]);
    }
    return [x, y, z];
}

/**
 * The two coordinate axes to keep when projecting onto a plane with normal `n`.
 * @internal
 */
export function projectionAxes(n: Vec3): [number, number] {
    const ax = Math.abs(n[0]), ay = Math.abs(n[1]), az = Math.abs(n[2]);
    if (az >= ax && az >= ay) return n[2] >= 0 ? [0, 1] : [1, 0];
    if (ax >= ay) return n[0] >= 0 ? [1, 2] : [2, 1];
    return n[1] >= 0 ? [2, 0] : [0, 2];
}

const len = (v: Vec3) => hypot3(v[0], v[1], v[2]);
const dist = (a: readonly number[], b: readonly number[]) => hypot3(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const isFiniteVec = (p: unknown): p is Vec3 =>
    Array.isArray(p) && p.length === 3 && p.every((c) => typeof c === 'number' && Number.isFinite(c));

function segmentsCross(a: number[], b: number[], c: number[], d: number[]): boolean {
    const o = (p: number[], q: number[], r: number[]) =>
        (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
    const d1 = o(c, d, a), d2 = o(c, d, b), d3 = o(a, b, c), d4 = o(a, b, d);
    return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

/** True when the closed 2D polygon has two non-adjacent edges that properly cross. */
function selfCrosses(poly: number[][]): boolean {
    const n = poly.length;
    for (let i = 0; i < n; i++) {
        const a = poly[i], b = poly[(i + 1) % n];
        for (let j = i + 2; j < n; j++) {
            if (i === 0 && j === n - 1) continue;
            if (segmentsCross(a, b, poly[j], poly[(j + 1) % n])) return true;
        }
    }
    return false;
}

function pointInPolygon(p: number[], poly: number[][]): boolean {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const [xi, yi] = poly[i], [xj, yj] = poly[j];
        if ((yi > p[1]) !== (yj > p[1]) && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
}

const loopsOf = (f: ImportFace): Vec3[][] => [f.outer, ...(f.holes ?? [])];

// ── the oracle ──────────────────────────────────────────────────────────

/**
 * Check the shape of an untrusted value before anything reads it as an IR.
 * @internal
 */
export function checkSchema(value: unknown): string[] {
    const errs: string[] = [];
    const ir = value as Partial<ImportIR> | null;
    if (!ir || typeof ir !== 'object') return ['IR is not an object'];
    if (ir.irVersion !== 1) errs.push(`irVersion must be 1, got ${String(ir.irVersion)}`);
    if (!ir.units || !(ir.units.unit in METERS_PER_UNIT)) errs.push('units.unit missing or unknown');
    if (!ir.units || typeof ir.units.basis !== 'string' || !ir.units.basis) errs.push('units.basis must say why the unit is believed');
    if (typeof ir.format !== 'string') errs.push('format must be a string');
    if (!Array.isArray(ir.definitions)) errs.push('definitions must be an array');
    if (!Array.isArray(ir.instances)) errs.push('instances must be an array');
    if (!Array.isArray(ir.notLoaded)) errs.push('notLoaded must be an array');
    if (errs.length) return errs;

    const ids = new Set<string>();
    ir.definitions!.forEach((d, i) => {
        if (typeof d?.id !== 'string') { errs.push(`definitions[${i}].id must be a string`); return; }
        if (ids.has(d.id)) errs.push(`definition id ${d.id} is repeated`);
        ids.add(d.id);
        if (!Array.isArray(d.faces)) { errs.push(`definitions[${i}].faces must be an array`); return; }
        d.faces.forEach((f, k) => {
            const where = `definitions[${i}].faces[${k}]`;
            if (!Array.isArray(f?.outer) || !f.outer.every(isFiniteVec)) errs.push(`${where}.outer must be finite [x,y,z] points`);
            if (f?.holes !== undefined && !(Array.isArray(f.holes) && f.holes.every((h) => Array.isArray(h) && h.every(isFiniteVec))))
                errs.push(`${where}.holes must be arrays of finite [x,y,z] points`);
            if (f?.plane !== undefined && !(Array.isArray(f.plane) && f.plane.length === 4 && f.plane.every(Number.isFinite)))
                errs.push(`${where}.plane must be four finite numbers`);
        });
        if (d.softEdges !== undefined && !(Array.isArray(d.softEdges) && d.softEdges.every((e) => Array.isArray(e) && e.length === 2 && e.every(isFiniteVec))))
            errs.push(`definitions[${i}].softEdges must be pairs of finite [x,y,z] points`);
        if (d.creases !== undefined && !(Array.isArray(d.creases) && d.creases.every((c) => Array.isArray(c?.ends) && c.ends.length === 2 && c.ends.every(isFiniteVec)
            && (c.kind === 'mountain' || c.kind === 'valley') && (c.angle === undefined || (Number.isFinite(c.angle) && c.angle >= 0 && c.angle <= 180)))))
            errs.push(`definitions[${i}].creases must be mountain or valley creases between finite [x,y,z] points, at 0 to 180 degrees`);
        if (d.surfaces !== undefined) {
            if (!Array.isArray(d.surfaces)) { errs.push(`definitions[${i}].surfaces must be an array`); return; }
            d.surfaces.forEach((f, k) => {
                const where = `definitions[${i}].surfaces[${k}]`;
                if (!f?.nurbs || typeof f.nurbs !== 'object') errs.push(`${where}.nurbs must be a NURBS surface`);
                if (!Array.isArray(f?.samples) || !f.samples.every((q) => isFiniteVec(q?.p) && Array.isArray(q?.uv) && q.uv.length === 2 && q.uv.every(Number.isFinite)))
                    errs.push(`${where}.samples must be { uv: [u, v], p: [x, y, z] } with finite numbers`);
            });
        }
        if (d.shells !== undefined) {
            if (!Array.isArray(d.shells)) { errs.push(`definitions[${i}].shells must be an array`); return; }
            d.shells.forEach((h, k) => {
                const where = `definitions[${i}].shells[${k}]`;
                if (!Array.isArray(h?.vertices) || !h.vertices.every(isFiniteVec)) errs.push(`${where}.vertices must be finite [x,y,z] points`);
                if (!Array.isArray(h?.edges) || !h.edges.every((e) => Number.isInteger(e?.from) && Number.isInteger(e?.to)
                    && (e.bezier === undefined || (Array.isArray(e.bezier.controls) && e.bezier.controls.length >= 4 && e.bezier.controls.length <= 12
                        && e.bezier.controls.every(isFiniteVec)
                        && Array.isArray(e.bezier.weights) && e.bezier.weights.length === e.bezier.controls.length && e.bezier.weights.every(Number.isFinite)))
                    && (e.arc === undefined || (isFiniteVec(e.arc.center) && isFiniteVec(e.arc.normal) && isFiniteVec(e.arc.refAxis)
                        && [e.arc.radius, e.arc.startAngle, e.arc.sweepAngle, e.arc.minor ?? 0].every(Number.isFinite)))))
                    errs.push(`${where}.edges must be { from, to, bezier?, arc? } with integer ends, 4 to 12 finite controls and as many weights, an arc of finite numbers`);
                if (!Array.isArray(h?.faces) || !h.faces.every((f) => Array.isArray(f?.loops) && f.loops.every((l) => Array.isArray(l) && l.every(Number.isInteger))
                    && (f.surface === undefined || (typeof f.surface.nurbs === 'object' && Array.isArray(f.surface.samples)
                        && f.surface.samples.every((q) => isFiniteVec(q?.p) && Array.isArray(q?.uv) && q.uv.length === 2 && q.uv.every(Number.isFinite))))))
                    errs.push(`${where}.faces must be { loops: integer[][], surface? }`);
                else if (!h.faces.every((f) => (f.ruled === undefined || typeof f.ruled === 'boolean') && (f.tip === undefined || typeof f.tip === 'boolean'))) errs.push(`${where}.faces[].ruled and .tip must be booleans`);
                else h.faces.forEach((f, fi) => {
                    if (f.trims !== undefined && !(Array.isArray(f.trims) && f.trims.length === f.loops.length
                        && f.trims.every((l, li) => Array.isArray(l) && l.length === f.loops[li].length && l.every(isShellTrim))))
                        errs.push(`${where}.faces[${fi}].trims must be one { pieces, tolerance } per use, aligned with loops`);
                    if (f.probes !== undefined && !(Array.isArray(f.probes) && f.probes.every((q) => Array.isArray(q?.uv) && q.uv.length === 2
                        && q.uv.every(Number.isFinite) && typeof q.inside === 'boolean')))
                        errs.push(`${where}.faces[${fi}].probes must be { uv: [u, v], inside }`);
                });
                if (h?.revolution !== undefined && !(isFiniteVec(h.revolution?.center) && isFiniteVec(h.revolution.axis) && isFiniteVec(h.revolution.refAxis)
                    && Number.isFinite(h.revolution.ring) && Number.isFinite(h.revolution.radius)))
                    errs.push(`${where}.revolution must be { center, axis, refAxis, ring, radius } of finite numbers`);
                if (!Array.isArray(h?.fallback) || !h.fallback.every((f) => Array.isArray(f?.outer) && f.outer.every(isFiniteVec)
                    && (f.holes === undefined || (Array.isArray(f.holes) && f.holes.every((l) => Array.isArray(l) && l.every(isFiniteVec))))))
                    errs.push(`${where}.fallback must be faces of finite [x,y,z] points`);
            });
        }
    });
    ir.instances!.forEach((inst, i) => {
        if (!ids.has(inst?.definition)) errs.push(`instances[${i}] references unknown definition ${String(inst?.definition)}`);
        if (!Array.isArray(inst?.transform) || inst.transform.length !== 16 || !inst.transform.every(Number.isFinite))
            errs.push(`instances[${i}].transform must be 16 finite numbers`);
    });
    if (ir.ledger !== undefined) {
        if (!Array.isArray(ir.ledger)) errs.push('ledger must be an array');
        else ir.ledger.forEach((e, i) => {
            if (!e || !['kept', 'changed', 'lost', 'assumed', 'gained'].includes(e.effect)) errs.push(`ledger[${i}].effect is not one of kept/changed/lost/assumed/gained`);
            if (!e || !['exact', 'from-source', 'none'].includes(e.reversible)) errs.push(`ledger[${i}].reversible is not one of exact/from-source/none`);
            if (typeof e?.subject !== 'string' || typeof e?.detail !== 'string') errs.push(`ledger[${i}] needs a subject and a detail`);
        });
    }
    return errs.slice(0, 50);
}

/** @internal */
export function runOracle(value: unknown, options: OracleOptions = {}): OracleReport {
    const opts = { ...DEFAULTS, ...options };
    const checks: OracleCheck[] = [];
    const stats: OracleReport['stats'] = { definitions: 0, faces: 0, loops: 0, vertices: 0 };

    const schemaErrors = checkSchema(value);
    if (schemaErrors.length) {
        checks.push({ id: 'schema', status: 'fail', detail: schemaErrors.join('; ') });
        return { pass: false, checks, stats };
    }
    checks.push({ id: 'schema', status: 'pass', detail: /* internal */ 'IR shape is valid' });
    const ir = value as ImportIR;

    const faces = ir.definitions.flatMap((d) => d.faces);
    const surfaceRefs = ir.definitions.flatMap((d) => (d.surfaces ?? []).map((f, k) => ({ f, ref: `${d.id}#s${k}` })));
    stats.definitions = ir.definitions.length;
    stats.faces = faces.length;
    stats.loops = faces.reduce((n, f) => n + loopsOf(f).length, 0);
    stats.vertices = faces.reduce((n, f) => n + loopsOf(f).reduce((m, l) => m + l.length, 0), 0);
    if (surfaceRefs.length) stats.surfaces = surfaceRefs.length;
    const shellRefs = ir.definitions.flatMap((d) => (d.shells ?? []).map((h, k) => ({ h, ref: `${d.id}#h${k}` })));
    if (shellRefs.length) stats.shells = shellRefs.length;

    if (faces.length === 0 && surfaceRefs.length === 0 && shellRefs.length === 0) {
        checks.push({ id: 'non-empty', status: 'fail', detail: /* internal */ 'no faces decoded' });
        return { pass: false, checks, stats };
    }

    // Model scale, for tolerances and the extent check.
    const lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity];
    for (const f of faces) for (const l of loopsOf(f)) for (const p of l) for (let a = 0; a < 3; a++) {
        lo[a] = Math.min(lo[a], p[a]); hi[a] = Math.max(hi[a], p[a]);
    }
    for (const { f } of surfaceRefs) for (const { p } of f.samples) for (let a = 0; a < 3; a++) {
        lo[a] = Math.min(lo[a], p[a]); hi[a] = Math.max(hi[a], p[a]);
    }
    for (const { h } of shellRefs) for (const p of shellPoints(h)) for (let a = 0; a < 3; a++) {
        lo[a] = Math.min(lo[a], p[a]); hi[a] = Math.max(hi[a], p[a]);
    }
    const diag = hypot3(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
    const tol = Math.max(diag * opts.relativeTolerance, opts.absoluteTolerance, IO_LENGTH_FLOOR);

    // Unresolved: what the adapter admits it could not decode.
    const unresolved = ir.notLoaded.filter((n) => n.what.startsWith('unresolved') && n.count > 0);
    checks.push(unresolved.length
        ? { id: 'unresolved', status: 'fail', detail: unresolved.map((n) => `${n.count} ${n.what}`).join(', ') }
        : { id: 'unresolved', status: 'pass', detail: /* internal */ 'adapter reports nothing it failed to decode' });

    // Loops: enough points, no repeated point.
    let badLoops = 0;
    const badLoopExamples: string[] = [];
    const bad = new Set<string>();
    ir.definitions.forEach((d) => d.faces.forEach((f, k) => loopsOf(f).forEach((l, j) => {
        if (badLoop(l, tol)) {
            badLoops++;
            bad.add(`${d.id}#${k}`);
            if (badLoopExamples.length < 3) badLoopExamples.push(`${d.id} face ${k} loop ${j}`);
        }
    })));
    checks.push(badLoops
        ? { id: 'loops', status: 'fail', measured: badLoops, limit: 0, detail: /* internal */ `${badLoops} loops have <3 points or repeat a point (e.g. ${badLoopExamples.join('; ')})` }
        : { id: 'loops', status: 'pass', measured: 0, limit: 0, detail: /* internal */ 'every loop has ≥3 distinct points' });

    // Planarity against each face's own best plane, and against the stored plane.
    let worstPlanar = 0, worstDeclared = 0, withPlane = 0, agree = 0, disagree = 0;
    let crossing = 0, holesOutside = 0, skipped = 0, bentFaces = 0, worstKept = 0;
    const faceRefs = ir.definitions.flatMap((d) => d.faces.map((f, k) => ({ f, ref: `${d.id}#${k}` })));
    for (const { f, ref } of faceRefs) {
        const n = newellNormal(f.outer);
        const nl = len(n);
        if (nl === 0) { worstPlanar = Infinity; bentFaces++; bad.add(ref); continue; }
        const u: Vec3 = [n[0] / nl, n[1] / nl, n[2] / nl];
        const c = f.outer[0];
        let facePlanar = 0;
        for (const l of loopsOf(f)) for (const p of l) {
            facePlanar = Math.max(facePlanar, Math.abs((p[0] - c[0]) * u[0] + (p[1] - c[1]) * u[1] + (p[2] - c[2]) * u[2]));
        }
        worstPlanar = Math.max(worstPlanar, facePlanar);
        let faceTol = tol;
        if (opts.faceRelativeTolerance > 0) {
            const flo: Vec3 = [Infinity, Infinity, Infinity], fhi: Vec3 = [-Infinity, -Infinity, -Infinity];
            for (const p of f.outer) for (let a = 0; a < 3; a++) { flo[a] = Math.min(flo[a], p[a]); fhi[a] = Math.max(fhi[a], p[a]); }
            faceTol = Math.max(tol, opts.faceRelativeTolerance * hypot3(fhi[0] - flo[0], fhi[1] - flo[1], fhi[2] - flo[2]));
        }
        if (facePlanar > faceTol) { bentFaces++; bad.add(ref); } else worstKept = Math.max(worstKept, facePlanar);
        if (f.plane) {
            const [a, b, cc, d] = f.plane;
            const pl = hypot3(a, b, cc);
            if (pl > 0) {
                withPlane++;
                for (const l of loopsOf(f)) for (const p of l)
                    worstDeclared = Math.max(worstDeclared, Math.abs(a * p[0] + b * p[1] + cc * p[2] + d) / pl);
                if (a * u[0] + b * u[1] + cc * u[2] >= 0) agree++; else disagree++;
            }
        }
        // Simplicity and containment, in the face's own plane.
        const [i, j] = projectionAxes(n);
        const flat = (l: Vec3[]) => l.map((p) => [p[i], p[j]]);
        const outer2 = flat(f.outer);
        for (const l of loopsOf(f)) {
            if (l.length > opts.maxSimpleTestPoints) { skipped++; continue; }
            if (selfCrosses(flat(l))) { crossing++; bad.add(ref); }
        }
        for (const h of f.holes ?? []) {
            const h2 = flat(h);
            const cx = h2.reduce((s, p) => s + p[0], 0) / h2.length, cy = h2.reduce((s, p) => s + p[1], 0) / h2.length;
            // A hole's vertex may lie ON the outer boundary; its centroid is a fairer probe for convex holes.
            if (!pointInPolygon([cx, cy], outer2) && !h2.some((p) => pointInPolygon(p, outer2))) { holesOutside++; bad.add(ref); }
        }
    }
    checks.push({
        id: 'planar', status: bentFaces === 0 ? 'pass' : 'fail', measured: worstPlanar, limit: tol,
        detail: /* internal */ `worst vertex distance from its face's own plane: ${worstPlanar.toExponential(2)}${bentFaces ? `; ${bentFaces} faces bend more than ${tol.toExponential(1)}` : ''}`,
    });
    if (withPlane > 0) {
        checks.push({
            id: 'declared-plane', status: worstDeclared <= tol ? 'pass' : 'fail', measured: worstDeclared, limit: tol,
            detail: /* internal */ `worst vertex distance from the plane the file stores, over ${withPlane}/${faces.length} faces: ${worstDeclared.toExponential(2)}`,
        });
        checks.push({
            id: 'orientation', status: agree === 0 || disagree === 0 ? 'pass' : 'fail', measured: Math.min(agree, disagree), limit: 0,
            detail: /* internal */ `${agree} outer loops wind with the stored normal, ${disagree} against it`,
        });
    } else {
        checks.push({ id: 'declared-plane', status: 'info', detail: /* internal */ 'the format stores no plane per face; this check is unavailable' });
    }
    checks.push({
        id: 'simple-loops', status: crossing === 0 ? 'pass' : 'fail', measured: crossing, limit: 0,
        detail: /* internal */ `${crossing} loops cross themselves${skipped ? ` (${skipped} too long to test)` : ''}`,
    });
    checks.push({
        id: 'holes-inside', status: holesOutside === 0 ? 'pass' : 'fail', measured: holesOutside, limit: 0,
        detail: /* internal */ `${holesOutside} holes lie outside their face`,
    });

    // Surfaces: well formed, and through the source's own points.
    if (surfaceRefs.length) {
        let malformed = 0, strays = 0, worstSample = 0;
        for (const { f, ref } of surfaceRefs) {
            if (nurbsSurfaceProblem(f.nurbs) || f.samples.length < 4) { malformed++; bad.add(ref); continue; }
            let worst = 0;
            for (const q of f.samples) {
                const e = nurbsSurfacePoint(f.nurbs, q.uv[0], q.uv[1]);
                worst = Math.max(worst, hypot3(e[0] - q.p[0], e[1] - q.p[1], e[2] - q.p[2]));
            }
            worstSample = Math.max(worstSample, worst);
            if (!(worst <= tol)) { strays++; bad.add(ref); }
        }
        checks.push({
            id: 'surfaces', status: malformed + strays === 0 ? 'pass' : 'fail', measured: worstSample, limit: tol,
            detail: /* internal */ `${surfaceRefs.length} NURBS faces; worst distance from the source's own points on them: ${worstSample.toExponential(2)}`
                + `${malformed ? `; ${malformed} malformed` : ''}${strays ? `; ${strays} miss their points by more than ${tol.toExponential(1)}` : ''}`,
        });
    }

    // Shells: each one an oriented B-rep of the faces it names.
    if (shellRefs.length) {
        const failed = shellRefs.map(({ h, ref }) => ({ ref, why: shellProblem(h, tol) })).filter((x) => x.why);
        const faceCount = shellRefs.reduce((n, { h }) => n + h.faces.length, 0);
        checks.push({
            id: 'shells', status: failed.length ? 'fail' : 'pass', measured: failed.length, limit: 0,
            detail: /* internal */ `${shellRefs.length} shells of ${faceCount} faces${failed.length ? `; ${failed.length} are not shells (e.g. ${failed.slice(0, 2).map((x) => `${x.ref}: ${x.why}`).join('; ')})` : ', each an oriented B-rep'}`,
        });
    }

    // Extent, in meters (ADR-102 D9).
    const meters = diag * METERS_PER_UNIT[ir.units.unit as ImportLengthUnit];
    const [minM, maxM] = opts.extentMeters;
    checks.push({
        id: 'extent', status: meters >= minM && meters <= maxM ? 'pass' : 'fail', measured: meters,
        detail: /* internal */ `bounding diagonal ${meters.toPrecision(4)} m in the stated unit (${ir.units.unit}, ${ir.units.basis})`,
    });

    // Manifoldness per definition: reported, not judged.
    let closed = 0;
    for (const d of ir.definitions) {
        const uses = new Map<string, number>();
        const key = (p: Vec3) => p.map((c) => Math.round(c / tol)).join(',');
        for (const f of d.faces) for (const l of loopsOf(f)) for (let k = 0; k < l.length; k++) {
            const a = key(l[k]), b = key(l[(k + 1) % l.length]);
            const e = a < b ? `${a}|${b}` : `${b}|${a}`;
            uses.set(e, (uses.get(e) ?? 0) + 1);
        }
        const shellsClosed = (d.shells ?? []).every((h) => {
            const n = new Uint8Array(h.edges.length);
            for (const f of h.faces) for (const l of f.loops) for (const x of l) if (x < h.edges.length && -x - 1 < h.edges.length) n[x >= 0 ? x : -x - 1]++;
            return n.every((c) => c === 2);
        });
        const facesClosed = d.faces.length === 0 || [...uses.values()].every((u) => u === 2);
        if ((d.faces.length > 0 || (d.shells?.length ?? 0) > 0) && facesClosed && shellsClosed) closed++;
    }
    checks.push({ id: 'manifold', status: 'info', measured: closed, detail: /* internal */ `${closed}/${ir.definitions.length} definitions are closed 2-manifold shells` });

    const notes = ir.notLoaded.filter((n) => !n.what.startsWith('unresolved'));
    if (notes.length) checks.push({ id: 'left-out', status: 'info', detail: notes.map((n) => `${n.count} ${n.what}`).join(', ') });

    // A reviewed reader may leave out a few bad faces instead of failing.
    const PER_FACE = new Set(['loops', 'planar', 'simple-loops', 'holes-inside', 'surfaces']);
    const allFaces = faces.length + surfaceRefs.length;
    if (opts.maxBadFaceFraction > 0 && bad.size > 0 && bad.size <= opts.maxBadFaceFraction * allFaces) {
        for (const c of checks) {
            if (!PER_FACE.has(c.id) || c.status !== 'fail') continue;
            c.status = 'pass';
            c.detail += c.id === 'planar'
                ? ` (${bentFaces} bent faces left out; worst kept ${worstKept.toExponential(2)})`
                : ' (those faces are left out)';
        }
        checks.push({
            id: 'bad-faces', status: 'info', measured: bad.size, limit: Math.floor(opts.maxBadFaceFraction * allFaces),
            detail: /* internal */ `${bad.size} of ${allFaces} faces failed a per-face check and are left out`,
        });
        return { pass: checks.every((c) => c.status !== 'fail'), checks, stats, badFaces: bad };
    }
    return { pass: checks.every((c) => c.status !== 'fail'), checks, stats };
}

/**
 * A whole sphere or ring torus said of a shell: a unit axis, a unit
 * reference square to it, a positive radius, a ring of 0 (a sphere) or
 * more than the radius (a torus that does not cross its axis), and every
 * vertex of the shell and sample of its face on that surface.
 */
function revolutionProblem(h: ImportShell, r: ImportShellRevolution, tol: number): string | null {
    const len = (v: Vec3) => hypot3(v[0], v[1], v[2]);
    if (Math.abs(len(r.axis) - 1) > ANGULAR_RESOLUTION || Math.abs(len(r.refAxis) - 1) > ANGULAR_RESOLUTION) return 'its axis and reference are not unit';
    if (Math.abs(r.axis[0] * r.refAxis[0] + r.axis[1] * r.refAxis[1] + r.axis[2] * r.refAxis[2]) > ANGULAR_RESOLUTION) return 'its reference is not square to its axis';
    if (!(r.radius > tol)) return 'its radius is not positive';
    if (!(r.ring === 0 || r.ring > r.radius + tol)) return 'a torus that meets its axis';
    const off = (p: Vec3) => {
        const q: Vec3 = [p[0] - r.center[0], p[1] - r.center[1], p[2] - r.center[2]];
        const z = q[0] * r.axis[0] + q[1] * r.axis[1] + q[2] * r.axis[2];
        const rho = hypot3(q[0] - z * r.axis[0], q[1] - z * r.axis[1], q[2] - z * r.axis[2]);
        return Math.abs(hypot2(rho - r.ring, z) - r.radius);
    };
    const points = [...h.vertices, ...h.faces.flatMap((f) => f.surface?.samples.map((q) => q.p) ?? [])];
    for (const p of points) if (off(p) > tol) return `a point off its surface (${off(p).toExponential(2)})`;
    return null;
}

/**
 * Why a shell is not an oriented B-rep of the faces it names (judged at
 * `tol`, the IR's units, or a flat face's bend at the shell's own
 * measured `tolerance` where that is more), or null when it is one.
 * @internal
 */
export function shellProblem(h: ImportShell, tol: number): string | null {
    const nv = h.vertices.length, ne = h.edges.length;
    if (h.revolution) {
        const why = revolutionProblem(h, h.revolution, tol);
        if (why) return `revolution: ${why}`;
    }
    for (const [i, e] of h.edges.entries()) {
        if (!(e.from >= 0 && e.to >= 0 && e.from < nv && e.to < nv)) return `edge ${i} names a vertex that does not exist`;
        if (e.arc) {
            const why = arcProblem(e.arc, h.vertices[e.from], h.vertices[e.to], tol);
            if (why) return `edge ${i}: ${why}`;
            if (e.bezier) return `edge ${i} is both an arc and a Bézier`;
        } else if (e.from === e.to) return `edge ${i} runs from a vertex to itself`;
        if (e.bezier) {
            if (!e.bezier.weights.every((w) => w > 0)) return `edge ${i} has a weight that is not positive`;
            const gap = Math.max(dist(e.bezier.controls[0], h.vertices[e.from]), dist(e.bezier.controls[e.bezier.controls.length - 1], h.vertices[e.to]));
            if (gap > tol) return `edge ${i} does not end at its vertices (${gap.toExponential(2)})`;
        }
    }
    const used = new Uint8Array(ne);
    for (const [fi, f] of h.faces.entries()) {
        // A loop of one edge only when that edge is a whole circle (a disc's).
        if (!f.loops.length || f.loops.some((l) => l.length < 2 && !(l.length === 1 && h.edges[l[0] >= 0 ? l[0] : -l[0] - 1]?.arc && closedArc(h.edges[l[0] >= 0 ? l[0] : -l[0] - 1].arc!)))) return `face ${fi} has an empty loop`;
        for (const l of f.loops) {
            const ends = l.map((x) => {
                const e = x >= 0 ? x : -x - 1;
                if (e >= ne) return null;
                const bit = x >= 0 ? 1 : 2;
                if (used[e] & bit) return undefined;
                used[e] |= bit;
                return x >= 0 ? [h.edges[e].from, h.edges[e].to] : [h.edges[e].to, h.edges[e].from];
            });
            if (ends.some((x) => x === null)) return `face ${fi} uses an edge that does not exist`;
            if (ends.some((x) => x === undefined)) return `face ${fi} runs an edge the way another use already does`;
            for (let k = 0; k < ends.length; k++) if (ends[k]![1] !== ends[(k + 1) % ends.length]![0]) return `face ${fi}: a loop does not run end to end`;
        }
        if (f.ruled) {
            if (f.surface || f.trims || f.probes) return `face ${fi}: a ruled face carries a surface or trims`;
            const l = f.loops[0];
            const kind = l.map((x) => { const e = h.edges[x >= 0 ? x : -x - 1]; return e.arc ? 'arc' : e.bezier ? 'curve' : 'line'; });
            const rails = (a: number) => kind[a] === 'arc' && kind[a + 2] === 'arc' && kind[a + 1] === 'line' && kind[(a + 3) % 4] === 'line';
            if (f.loops.length !== 1 || l.length !== 4 || !(rails(0) || rails(1))) return `face ${fi}: a ruled face is not two arcs and two straight edges`;
        } else if (f.tip) {
            if (f.surface || f.trims || f.probes) return `face ${fi}: a cone tip carries a surface or trims`;
            const l = f.loops[0];
            const kind = l.map((x) => { const e = h.edges[x >= 0 ? x : -x - 1]; return e.arc ? 'arc' : e.bezier ? 'curve' : 'line'; });
            if (f.loops.length !== 1 || l.length !== 3 || kind.filter((k) => k === 'arc').length !== 1 || kind.filter((k) => k === 'line').length !== 2) return `face ${fi}: a cone tip is not an arc and two straight edges`;
        } else if (f.surface) {
            if (nurbsSurfaceProblem(f.surface.nurbs) || f.surface.samples.length < 4) return `face ${fi}: its surface is malformed`;
            for (const q of f.surface.samples) {
                if (dist(nurbsSurfacePoint(f.surface.nurbs, q.uv[0], q.uv[1]), q.p) > tol) return `face ${fi}: its surface misses the source's own points`;
            }
            if (f.trims) {
                const why = trimProblem(h, f, tol);
                if (why) return `face ${fi}: ${why}`;
            } else if (f.probes) return `face ${fi}: has probes but no trims`;
        } else if (f.trims || f.probes) {
            return `face ${fi}: a flat face carries trim curves`;
        } else {
            // Each use's start, and points along an arc (a disc's one circle has no other).
            const along = (x: number): Vec3[] => {
                const e = h.edges[x >= 0 ? x : -x - 1];
                const start = h.vertices[x >= 0 ? e.from : e.to];
                return e.arc ? [0, 0.25, 0.5, 0.75].map((t) => arcPoint(e.arc!, x >= 0 ? t : 1 - t)) : [start];
            };
            const pts = f.loops.flat().flatMap(along);
            const outer = f.loops[0].flatMap(along);
            const n = newellNormal(outer), nl = len(n);
            let size = 0;
            for (const p of outer) size = Math.max(size, dist(p, outer[0]));
            if (nl > 0) {
                const u: Vec3 = [n[0] / nl, n[1] / nl, n[2] / nl];
                const bend = maxOf(pts.map((p) => Math.abs((p[0] - outer[0][0]) * u[0] + (p[1] - outer[0][1]) * u[1] + (p[2] - outer[0][2]) * u[2])));
                if (bend > 2 * Math.max(tol, h.tolerance ?? 0) + APPROXIMATION_REL * size) return `face ${fi}: a flat face is bent by ${bend.toExponential(2)}`;
            }
        }
    }
    for (let e = 0; e < ne; e++) if (!used[e]) return `edge ${e} is on no face`;
    return null;
}

/** Is `t` an IR trim in form: finite controls, four of them and four weights a piece, a finite tolerance? */
function isShellTrim(t: unknown): boolean {
    const x = t as ImportShellTrim | null;
    return !!x && Array.isArray(x.pieces) && x.pieces.length > 0 && Number.isFinite(x.tolerance) && x.tolerance >= 0
        && x.pieces.every((p) => Array.isArray(p?.controls) && p.controls.length === 4
            && p.controls.every((q) => Array.isArray(q) && q.length === 2 && q.every(Number.isFinite))
            && Array.isArray(p.weights) && p.weights.length === 4 && p.weights.every(Number.isFinite));
}

type UV = [number, number];

/** A rational cubic piece of a trim at `t`. */
function trimPiecePoint(p: ImportShellTrim['pieces'][number], t: number): UV {
    const s = 1 - t, b = [s * s * s, 3 * s * s * t, 3 * s * t * t, t * t * t];
    let u = 0, v = 0, w = 0;
    for (let i = 0; i < 4; i++) { const k = b[i] * p.weights[i]; u += k * p.controls[i][0]; v += k * p.controls[i][1]; w += k; }
    return [u / w, v / w];
}

/** Samples per trim piece the trim checks take. */
const TRIM_SAMPLES = 8;

/**
 * Why a trimmed NURBS face's trims do not bound it (see the module
 * comment), or null. Each trim is checked against its use: its ends on
 * the use's vertices and its image on the use's edge, within the trim's
 * tolerance (plus `tol`); its pieces and the loop's trims end to end in
 * `(u, v)`; the probes inside the region they bound (even–odd) exactly
 * when the source says so.
 */
function trimProblem(h: ImportShell, f: ImportShell['faces'][number], tol: number): string | null {
    const s = f.surface!.nurbs;
    const [u0, u1, v0, v1] = nurbsDomain(s);
    const diag = hypot2(u1 - u0, v1 - v0), join = TRIM_JOIN_REL * diag;
    const slack = RESOLUTION_REL * diag;
    const rings: UV[][] = [];
    for (const [li, l] of f.loops.entries()) {
        const ring: UV[] = [];
        for (const [k, x] of l.entries()) {
            const t = f.trims![li][k];
            if (!t.pieces.every((p) => p.weights.every((w) => w > 0))) return 'a trim has a weight that is not positive';
            for (const p of t.pieces) for (const q of p.controls) {
                if (q[0] < u0 - slack || q[0] > u1 + slack || q[1] < v0 - slack || q[1] > v1 + slack) return 'a trim leaves its surface\'s domain';
            }
            for (let i = 0; i + 1 < t.pieces.length; i++) {
                const a = t.pieces[i].controls[3], b = t.pieces[i + 1].controls[0];
                if (hypot2(a[0] - b[0], a[1] - b[1]) > join) return 'a trim\'s pieces do not run end to end';
            }
            const nextT = f.trims![li][(k + 1) % l.length];
            const end = t.pieces[t.pieces.length - 1].controls[3], start = nextT.pieces[0].controls[0];
            // On the use's edge.
            const e = h.edges[x >= 0 ? x : -x - 1];
            const from = h.vertices[x >= 0 ? e.from : e.to], to = h.vertices[x >= 0 ? e.to : e.from];
            const within = t.tolerance + tol;
            const S = (q: UV) => nurbsSurfacePoint(s, q[0], q[1]);
            // Apart in (u, v) only across a side of the surface that is one point (a pole): the straight run between them maps to it.
            if (hypot2(end[0] - start[0], end[1] - start[1]) > join) {
                const p = S(end);
                const collapsed = [0.25, 0.5, 0.75, 1].every((f) => dist(S([end[0] + (start[0] - end[0]) * f, end[1] + (start[1] - end[1]) * f]), p) <= within);
                if (!collapsed) return 'a loop\'s trims do not run end to end';
            }
            if (dist(S(t.pieces[0].controls[0]), from) > within || dist(S(end), to) > within) return 'a trim does not end at its use\'s vertices';
            for (const p of t.pieces) for (let i = 0; i <= TRIM_SAMPLES; i++) {
                const q = trimPiecePoint(p, i / TRIM_SAMPLES);
                ring.push(q);
                const d = edgeDistance(S(q), e, h.vertices);
                if (d > within) return `a trim strays from its edge by ${d.toExponential(2)}, beyond its tolerance ${t.tolerance.toExponential(2)}`;
            }
        }
        rings.push(ring);
    }
    for (const q of f.probes ?? []) {
        let inside = false;
        for (const r of rings) for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
            const a = r[i], b = r[j];
            if ((a[1] > q.uv[1]) !== (b[1] > q.uv[1]) && q.uv[0] < a[0] + ((q.uv[1] - a[1]) * (b[0] - a[0])) / (b[1] - a[1])) inside = !inside;
        }
        if (inside !== q.inside) return `a point the source puts ${q.inside ? 'inside' : 'outside'} the face is ${inside ? 'inside' : 'outside'} its trims`;
    }
    return null;
}

/** A shell's vertices, and points round its arcs (a disc's one vertex alone spans nothing). */
function shellPoints(h: ImportShell): Vec3[] {
    return [...h.vertices, ...h.edges.flatMap((e) => (e.arc ? [0.25, 0.5, 0.75].map((t) => arcPoint(e.arc!, t)) : []))];
}

/** A whole circle: its sweep is a full turn. */
function closedArc(a: ImportShellArc): boolean {
    return Math.abs(Math.abs(a.sweepAngle) - 2 * Math.PI) <= ANGULAR_RESOLUTION;
}

/** An arc's point at `t ∈ [0, 1]`. */
function arcPoint(a: ImportShellArc, t: number): Vec3 {
    const th = a.startAngle + t * a.sweepAngle, c = libm.cos(th), s = libm.sin(th);
    const [n, r] = [a.normal, a.refAxis];
    const b: Vec3 = [n[1] * r[2] - n[2] * r[1], n[2] * r[0] - n[0] * r[2], n[0] * r[1] - n[1] * r[0]];
    const minor = a.minor ?? a.radius;
    return [0, 1, 2].map((k) => a.center[k] + a.radius * c * r[k] + minor * s * b[k]) as Vec3;
}

/** Why an arc is not a circular edge from `from` to `to` (a whole circle when they are one vertex), or null. */
function arcProblem(a: ImportShellArc, from: Vec3, to: Vec3, tol: number): string | null {
    const finite = [...a.center, ...a.normal, ...a.refAxis, a.radius, a.startAngle, a.sweepAngle].every(Number.isFinite);
    if (!finite || !(a.radius > 0) || (a.minor !== undefined && !(Number.isFinite(a.minor) && a.minor > 0))) return 'its arc is malformed';
    const nn = len(a.normal), rr = len(a.refAxis), nr = a.normal[0] * a.refAxis[0] + a.normal[1] * a.refAxis[1] + a.normal[2] * a.refAxis[2];
    if (Math.abs(nn - 1) > ANGULAR_RESOLUTION || Math.abs(rr - 1) > ANGULAR_RESOLUTION || Math.abs(nr) > ANGULAR_RESOLUTION) return 'its arc\'s frame is not orthonormal';
    if (!(Math.abs(a.sweepAngle) > 0) || Math.abs(a.sweepAngle) > 2 * Math.PI + ANGULAR_RESOLUTION) return 'its arc\'s sweep is not in (0, 2π]';
    if ((from === to) !== closedArc(a)) return from === to ? 'it runs from a vertex to itself along less than a whole circle' : 'a whole circle between two vertices';
    const gap = Math.max(dist(arcPoint(a, 0), from), dist(arcPoint(a, 1), to));
    return gap > tol ? `its arc does not end at its vertices (${gap.toExponential(2)})` : null;
}

/** An edge's point at `t ∈ [0, 1]`. */
function edgePoint(e: ImportShell['edges'][number], vertices: Vec3[], t: number): Vec3 {
    if (e.arc) return arcPoint(e.arc, t);
    if (!e.bezier) {
        const a = vertices[e.from], b = vertices[e.to];
        return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
    }
    const { controls: c, weights: w } = e.bezier;
    if (c.length !== 4) {
        // A piece of degree above 3 (ADR-127): homogeneous de Casteljau.
        let row = c.map((q, k) => [q[0] * w[k], q[1] * w[k], q[2] * w[k], w[k]]);
        while (row.length > 1) row = row.slice(0, -1).map((q, k) => q.map((x, m) => x + (row[k + 1][m] - x) * t));
        const h = row[0];
        return [h[0] / h[3], h[1] / h[3], h[2] / h[3]];
    }
    const s = 1 - t, b = [s * s * s, 3 * s * s * t, 3 * s * t * t, t * t * t];
    let x = 0, y = 0, z = 0, ww = 0;
    for (let k = 0; k < 4; k++) { const f = b[k] * w[k]; x += f * c[k][0]; y += f * c[k][1]; z += f * c[k][2]; ww += f; }
    return [x / ww, y / ww, z / ww];
}

/** Samples {@link edgeDistance} starts from, per edge. */
const EDGE_SAMPLES = 64;

/**
 * An edge's {@link EDGE_SAMPLES} + 1 evenly spaced points, kept per edge
 * object: every trim sample of a face is measured against its edge, and
 * the edge's samples are the same each time (NIST FTC 10: the oracle's
 * edge reads were a large share of an import's garbage).
 */
const EDGE_SAMPLE_POINTS = new WeakMap<ImportShell['edges'][number], { vertices: Vec3[]; points: Vec3[] }>();

function edgeSamplePoints(e: ImportShell['edges'][number], vertices: Vec3[]): Vec3[] {
    const kept = EDGE_SAMPLE_POINTS.get(e);
    if (kept && kept.vertices === vertices) return kept.points;
    const points: Vec3[] = [];
    for (let i = 0; i <= EDGE_SAMPLES; i++) points.push(edgePoint(e, vertices, i / EDGE_SAMPLES));
    EDGE_SAMPLE_POINTS.set(e, { vertices, points });
    return points;
}

/** Scratch for {@link edgePointDistance}'s de Casteljau rows, grown on demand. */
let CASTELJAU = new Float64Array(32);

/** Distance from `p` to an edge: the nearest of 64 samples, refined on the curve. */
function edgeDistance(p: Vec3, e: ImportShell['edges'][number], vertices: Vec3[]): number {
    const N = EDGE_SAMPLES;
    const samples = edgeSamplePoints(e, vertices);
    let bi = 0, bd = Infinity;
    for (let i = 0; i <= N; i++) { const d = dist(samples[i], p); if (d < bd) { bd = d; bi = i; } }
    let lo = Math.max(0, (bi - 1) / N), hi = Math.min(1, (bi + 1) / N);
    for (let it = 0; it < 40; it++) {
        const m1 = lo + (hi - lo) * 0.381966, m2 = hi - (hi - lo) * 0.381966;
        if (edgePointDistance(e, vertices, m1, p) < edgePointDistance(e, vertices, m2, p)) hi = m2; else lo = m1;
    }
    return Math.min(bd, edgePointDistance(e, vertices, (lo + hi) / 2, p));
}

/**
 * `dist(edgePoint(e, vertices, t), p)`, the same to the bit, with no
 * arrays made for a straight edge, an arc or a cubic: the 81 reads of
 * each {@link edgeDistance} search were a large share of what a STEP
 * read allocates (NIST, 2026-12-09).
 */
function edgePointDistance(e: ImportShell['edges'][number], vertices: Vec3[], t: number, p: Vec3): number {
    let x: number, y: number, z: number;
    if (e.arc) {
        const a = e.arc;
        const th = a.startAngle + t * a.sweepAngle, c = libm.cos(th), s = libm.sin(th);
        const n = a.normal, r = a.refAxis;
        const b0 = n[1] * r[2] - n[2] * r[1], b1 = n[2] * r[0] - n[0] * r[2], b2 = n[0] * r[1] - n[1] * r[0];
        const minor = a.minor ?? a.radius;
        x = a.center[0] + a.radius * c * r[0] + minor * s * b0;
        y = a.center[1] + a.radius * c * r[1] + minor * s * b1;
        z = a.center[2] + a.radius * c * r[2] + minor * s * b2;
    } else if (!e.bezier) {
        const a = vertices[e.from], b = vertices[e.to];
        x = a[0] + (b[0] - a[0]) * t; y = a[1] + (b[1] - a[1]) * t; z = a[2] + (b[2] - a[2]) * t;
    } else if (e.bezier.controls.length !== 4) {
        // A piece of degree above 3: {@link edgePoint}'s homogeneous de
        // Casteljau, in place in scratch (each row's entry `k` reads entry
        // `k + 1` before that is overwritten, as the copying rows do).
        const { controls: c, weights: w } = e.bezier;
        const m = c.length;
        if (CASTELJAU.length < 4 * m) CASTELJAU = new Float64Array(4 * m);
        const H = CASTELJAU;
        for (let k = 0; k < m; k++) { H[4 * k] = c[k][0] * w[k]; H[4 * k + 1] = c[k][1] * w[k]; H[4 * k + 2] = c[k][2] * w[k]; H[4 * k + 3] = w[k]; }
        for (let len = m; len > 1; len--) {
            for (let k = 0; k + 1 < len; k++) for (let j = 0; j < 4; j++) {
                const x = H[4 * k + j];
                H[4 * k + j] = x + (H[4 * (k + 1) + j] - x) * t;
            }
        }
        x = H[0] / H[3]; y = H[1] / H[3]; z = H[2] / H[3];
    } else {
        const { controls: c, weights: w } = e.bezier;
        const s = 1 - t;
        const f0 = s * s * s * w[0], f1 = 3 * s * s * t * w[1], f2 = 3 * s * t * t * w[2], f3 = t * t * t * w[3];
        let ww = 0;
        x = 0; y = 0; z = 0;
        x += f0 * c[0][0]; y += f0 * c[0][1]; z += f0 * c[0][2]; ww += f0;
        x += f1 * c[1][0]; y += f1 * c[1][1]; z += f1 * c[1][2]; ww += f1;
        x += f2 * c[2][0]; y += f2 * c[2][1]; z += f2 * c[2][2]; ww += f2;
        x += f3 * c[3][0]; y += f3 * c[3][1]; z += f3 * c[3][2]; ww += f3;
        x /= ww; y /= ww; z /= ww;
    }
    return hypot3(x - p[0], y - p[1], z - p[2]);
}

/**
 * The shells (`definitionId#h<index>`) a reviewed reader's caller should
 * build from their fallback faces instead: those {@link shellProblem}
 * rejects at the tolerance {@link runOracle} would judge by.
 * @internal
 */
export function shellsToFacet(ir: ImportIR, options: OracleOptions = {}): Set<string> {
    const tol = oracleTolerance(ir, options);
    const out = new Set<string>();
    for (const d of ir.definitions) (d.shells ?? []).forEach((h, k) => { if (shellProblem(h, tol)) out.add(`${d.id}#h${k}`); });
    return out;
}

/**
 * Whether {@link runOracle}'s `loops` check rejects a loop at `tol`: fewer
 * than three points, or two of them in one cell of its grid.
 * @internal
 */
export function badLoop(l: readonly Vec3[], tol: number): boolean {
    return l.length < 3 || new Set(l.map((p) => p.map((c) => Math.round(c / tol)).join(','))).size !== l.length;
}

/**
 * The length {@link runOracle} judges `ir` by: the larger of its
 * relative tolerance of the model's diagonal and the absolute one. Two
 * points of a loop nearer than this (on its grid) are one point to it.
 * @internal
 */
export function oracleTolerance(ir: ImportIR, options: OracleOptions = {}): number {
    const opts = { ...DEFAULTS, ...options };
    const lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity];
    const grow = (p: Vec3) => { for (let a = 0; a < 3; a++) { lo[a] = Math.min(lo[a], p[a]); hi[a] = Math.max(hi[a], p[a]); } };
    for (const d of ir.definitions) {
        for (const f of d.faces) for (const l of loopsOf(f)) for (const p of l) grow(p);
        for (const f of d.surfaces ?? []) for (const { p } of f.samples) grow(p);
        for (const h of d.shells ?? []) for (const p of shellPoints(h)) grow(p);
    }
    const diag = Number.isFinite(lo[0]) ? hypot3(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) : 0;
    return Math.max(diag * opts.relativeTolerance, opts.absoluteTolerance, IO_LENGTH_FLOOR);
}
