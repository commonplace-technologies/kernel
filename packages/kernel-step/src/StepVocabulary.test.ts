/**
 * The geometry vocabulary, ratcheted: every face kind and edge kind the
 * kernel can hold, and how the STEP writer carries it, so a body is
 * exchangeable with another kernel without facets; the audit is
 * plan 114.
 *
 * The tables are `Record`s over the kernel's own unions (`FaceSurfaceKind`,
 * `EdgeCurve['type']`, `RailCurveValue['type']`, the trim chart curves, the
 * tangent developable's directrix), so a new kind does not compile until
 * it is classified here, and the fixture tables are keyed the same way, so
 * it does not compile until it is written through STEP and measured.
 *
 * Each fixture is written, the Part 21 text read back (`StepFile.ts`, with
 * the complex instances of the rational B-splines split by hand), and the
 * written entity evaluated against the kernel's own evaluators: an exact
 * kind must agree to rounding (1e-9 of the model's size, both ways), a
 * fitted one to the export tolerance it states (1e-7 of the size).
 */
import { rowSheet } from '../../kernel/src/core/half-edge/RowEdge.testutil';
import { beforeAll, describe, expect, it } from 'vitest';
import { Matrix4, Vector3 } from '@commonplace-technologies/kernel/step-support';
import { HalfEdgeMesh, type Face, type HalfEdge } from '@commonplace-technologies/kernel/step-support';
import type { FaceSurfaceKind, RuledChainFaceSurface, TangentDevelopableFaceSurface, TrimmedPatchFaceSurface } from '../../kernel/src/core/half-edge/FaceSurface';
import { buildGeneralBump } from '../../kernel/src/core/half-edge/TrimmedGeneralNurbsFace.testutil';
import { applyRuledChains, chainPoint, planRuledChain, ruledChainRails } from '../../kernel/src/core/half-edge/RuledChain';
import type { EdgeCurve, SurfaceTrim } from '../../kernel/src/core/half-edge/EdgeCurve';
import { addCuboidShell, closeBottomFromNullFaceLoop } from '../../kernel/src/core/half-edge/CuboidBuilder';
import { loadDevelopedArcEvaluator } from '../../kernel/src/core/half-edge/DevelopedArcCore';
import { loadHostPatchImpl } from '../../kernel/src/core/half-edge/HostPatchCore';
import { sampleHalfEdgeAtParameters, tessellateFaceBoundaryAllLoops } from '../../kernel/src/core/half-edge/EdgeTessellation';
import { normalAt, resolveRailBFlip } from '../../kernel/src/core/half-edge/RuledSurface';
import { intersectAndImprint } from '../../kernel/src/core/half-edge/Imprint';
import { HOSTS, bump, imprint } from '../../kernel/src/core/half-edge/DevelopedDiscBump.testutil';
import { FRAMES as G_FRAMES, chartNormal, chartPoint, tiltedBand } from '../../kernel/src/core/half-edge/GeodesicCircle.testutil';
import { imprintDevelopedCircle } from '../../kernel/src/core/half-edge/DevelopedCircleImprint';
import { intersectionSheet } from '../../kernel/src/core/half-edge/SurfaceIntersectionEdge.testutil';
import { FRAMES, bicubicPatch, handFace, nurbs, type Fixture } from '../../kernel/src/core/math/CurveSurfaceIntersection.testutil';
import { loadCurveIntersectionSolver } from '../../kernel/src/core/math/CurveIntersection';
import { loadFaceIntersectionSolver } from '../../kernel/src/core/math/FaceIntersection';
import { gridDomain, gridPoint, type GridSurfaceValue } from '../../kernel/src/core/math/GridSurface';
import { railPairPoint, type RailCurveValue, type RailPairValue } from '../../kernel/src/core/math/RailPairEval';
import type { NurbsCurveCubic } from '../../kernel/src/core/math/NurbsMath';
import { readStepFile, type StepEntity, type StepFile, type StepValue } from '@commonplace-technologies/kernel/step-support';
import { exportPlacements, type StepExportResult } from './StepExporter';
import { BrepGeometry } from '../../kernel/src/core/io/brep/BrepGeometry';

// ─── The vocabulary ──────────────────────────────────────────────────

/**
 * How a kind is carried:
 * - `exact`: the written entity is the kernel's geometry (an analytic
 *   entity, or a B-spline equal to it).
 * - `fitted`: no exact STEP/NURBS form exists, so it is fitted within the
 *   export tolerance (ADR-114 D4).
 * - `writer-gap`: an exact form exists, but the writer fits it.
 * - `by-case`: depends on what the kind is made of; `cases` says how.
 */
type Exactness = 'exact' | 'fitted' | 'writer-gap' | 'by-case';

interface Mapping {
    /** The STEP entity written. */
    step: string;
    exactness: Exactness;
    /** For `by-case`: each case and how it is carried. */
    cases?: { when: string; exactness: Exclude<Exactness, 'by-case'> }[];
    note?: string;
}

const FACE_KINDS: Record<FaceSurfaceKind, Mapping> = {
    planar: { step: 'PLANE', exactness: 'exact' },
    ruled: {
        step: 'B_SPLINE_SURFACE_WITH_KNOTS, degree (p, 1), rational when a rail is a conic or rational; PLANE when flat',
        exactness: 'by-case',
        cases: [
            { when: 'flat (a box side, a cap whose rails are curves): PLANE', exactness: 'exact' },
            { when: 'rails read at their own parameter: lines, Béziers of any degree, rational or not', exactness: 'exact' },
            { when: 'conics (arc, ellipse) of one sweep: every extrusion, cylinder, cone', exactness: 'exact' },
            { when: 'a conic against a line or Bézier, or conics of unequal sweep: the kernel pairs them by angle fraction', exactness: 'fitted' },
            { when: 'a rail that is a surface-trim', exactness: 'fitted' },
        ],
        note: 'a right cylinder or cone could also be CYLINDRICAL_SURFACE / CONICAL_SURFACE; the writer keeps the exact rational B-spline (ADR-114 D3)',
    },
    'ruled-chain': {
        step: 'B_SPLINE_SURFACE_WITH_KNOTS, degree (1, 1) on the union of the two chains\' breakpoints; PLANE when flat',
        exactness: 'exact',
    },
    'developable-bezier': { step: 'B_SPLINE_SURFACE_WITH_KNOTS, degree (3, 1)', exactness: 'exact' },
    'tangent-developable': {
        step: 'B_SPLINE_SURFACE_WITH_KNOTS: degree (3, 1) over a Bézier directrix, rational (6, 1) over a rational or NURBS one',
        exactness: 'exact',
    },
    'rational-bezier-bicubic-patch': { step: 'rational B_SPLINE_SURFACE_WITH_KNOTS, degree (3, 3)', exactness: 'exact' },
    'nurbs-surface-bicubic': { step: 'rational B_SPLINE_SURFACE_WITH_KNOTS as stored', exactness: 'exact' },
    'host-patch': {
        step: "the host's surface; offset: the lifted rail pair, an OFFSET_SURFACE of a C¹ host, or a fitted bicubic B_SPLINE_SURFACE",
        exactness: 'by-case',
        cases: [
            { when: 'offset 0: on its host', exactness: 'exact' },
            { when: 'offset on a right cylinder or cone (a rail pair of arcs again)', exactness: 'exact' },
            { when: 'offset on a host written exactly as a C¹ B-spline (one Bézier span: a developable Bézier sheet): OFFSET_SURFACE of it', exactness: 'exact' },
            { when: 'offset on any other wall (conic or fitted spans, not C¹): S + d·N has no NURBS form', exactness: 'fitted' },
        ],
        note: 'readers drop an OFFSET_SURFACE whose basis is not C¹ (ADR-114 Phase 2), so it is written only on one that is; IGES writes the fit',
    },
    'trimmed-rail': { step: 'as `ruled`, on the rails it carries by value', exactness: 'by-case', note: 'cases: see RAIL_KINDS' },
    'trimmed-patch': { step: 'as its grid surface (a general-degree NURBS one at its own degrees, ADR-127)', exactness: 'exact' },
};

const EDGE_KINDS: Record<EdgeCurve['type'], Mapping> = {
    line: { step: 'LINE', exactness: 'exact' },
    arc: { step: 'CIRCLE; rational B_SPLINE_CURVE_WITH_KNOTS under a non-uniform scale', exactness: 'exact' },
    ellipse: { step: 'ELLIPSE on its principal axes; rational B-spline under a non-uniform scale', exactness: 'exact' },
    'bezier-cubic': { step: 'B_SPLINE_CURVE_WITH_KNOTS', exactness: 'exact' },
    'bezier-general': { step: 'B_SPLINE_CURVE_WITH_KNOTS', exactness: 'exact' },
    'rational-bezier-cubic': { step: 'rational B_SPLINE_CURVE_WITH_KNOTS', exactness: 'exact' },
    'rational-bezier-general': { step: 'rational B_SPLINE_CURVE_WITH_KNOTS', exactness: 'exact' },
    'surface-trim': { step: 'exact where its chart curve has an exact form, else a fitted cubic B_SPLINE_CURVE_WITH_KNOTS (no PCURVE, ADR-114 Phase 2)', exactness: 'by-case', note: 'cases: see TRIM_KINDS' },
    'surface-intersection': {
        step: 'fitted cubic B_SPLINE_CURVE_WITH_KNOTS',
        exactness: 'fitted',
        note: 'two quadrics meet in a quartic with no rational parameterization; STEP INTERSECTION_CURVE could name the two surfaces, its curve would still be this fit',
    },
    'patch-intersection': { step: 'fitted cubic B_SPLINE_CURVE_WITH_KNOTS', exactness: 'fitted', note: 'as surface-intersection' },
    'trim-rim': {
        step: 'fitted cubic B_SPLINE_CURVE_WITH_KNOTS',
        exactness: 'fitted',
        note: 'a row of an offset face: S + d·N along a rail has no NURBS form; a right cylinder or cone offsets to arcs instead',
    },
};

/** The rails a `trimmed-rail` face carries (and a `ruled` face's rails read as values). */
const RAIL_KINDS: Record<RailCurveValue['type'], Mapping> = {
    segment: { step: 'rail of a degree-(p, 1) B-spline', exactness: 'exact' },
    arc: { step: 'rational rail, exact against a conic of the same sweep', exactness: 'exact' },
    ellipse: { step: 'rational rail, exact against a conic of the same sweep', exactness: 'exact' },
    'bezier-cubic': { step: 'rail, degree-elevated to its partner', exactness: 'exact' },
    'bezier-general': { step: 'rail, degree-elevated to its partner', exactness: 'exact' },
    'rational-bezier-cubic': { step: 'rational rail, over a common denominator with its partner', exactness: 'exact' },
    'rational-bezier-general': { step: 'rational rail, over a common denominator with its partner', exactness: 'exact' },
    'trim-rim': { step: 'fitted rail', exactness: 'by-case', note: 'as the trim it came from: see TRIM_KINDS' },
    'patch-intersection': { step: 'fitted rail', exactness: 'fitted', note: 'a freeform shift\'s wall swept from a patch-intersection edge: as patch-intersection' },
};

/** The chart curves of a `surface-trim` edge (and of a `trim-rim` rail). */
const TRIM_KINDS: Record<SurfaceTrim['uvCurve']['type'], Mapping> = {
    'uv-line': {
        step: 'LINE, CIRCLE or rational B-spline where exact (StepTrimExact.ts), else a fitted B-spline',
        exactness: 'by-case',
        cases: [
            { when: 'a ruling (u constant): a LINE', exactness: 'exact' },
            { when: 'v constant on a right cylinder or cone: a CIRCLE', exactness: 'exact' },
            { when: 'on a host whose rails are single Bézier spans: S(uv(t)) as a (rational) B-spline', exactness: 'exact' },
            { when: 'v constant on conic rails that are not coaxial: a lerp of two arcs', exactness: 'writer-gap' },
            { when: 'sloped on a host of conic rails: a helix-like curve, transcendental in t', exactness: 'fitted' },
            { when: 'offset from its host (ADR-026 §4c.3)', exactness: 'fitted' },
        ],
    },
    'uv-arc': {
        step: 'rational B-spline where exact (StepTrimExact.ts), else a fitted B-spline',
        exactness: 'by-case',
        cases: [
            { when: 'on a host whose rails are single Bézier spans: a rational map of a conic, in quarter turns', exactness: 'exact' },
            { when: 'on a host of conic rails: transcendental', exactness: 'fitted' },
        ],
    },
    'developed-arc': {
        step: 'fitted B-spline',
        exactness: 'fitted',
        note: 'a circle in the development, wrapped back on the wall: transcendental; so is its offset rim',
    },
    'geodesic-circle': { step: 'fitted B-spline', exactness: 'fitted', note: 'the end of geodesics, integrated: no closed form' },
};

type Directrix = TangentDevelopableFaceSurface['directrix'];
type DirectrixKind = Extract<Directrix, { type: string }>['type'] | 'nurbs-curve-cubic';

const DIRECTRIX_KINDS: Record<DirectrixKind, Mapping> = {
    'bezier-cubic': { step: 'B_SPLINE_SURFACE_WITH_KNOTS (3, 1): rails c + s·c′, cubic Béziers', exactness: 'exact' },
    'rational-bezier-cubic': { step: 'rational B_SPLINE_SURFACE_WITH_KNOTS (6, 1) over w²', exactness: 'exact' },
    'nurbs-curve-cubic': { step: 'rational B_SPLINE_SURFACE_WITH_KNOTS (6, 1), one span per piece', exactness: 'exact' },
};

// ─── Reading the file back ───────────────────────────────────────────

interface StepCurve {
    type: string;
    at: (t: number) => Vector3;
    domain: [number, number];
    /** Analytic curves are unbounded in the edge: compare one way, by `at`. */
    bounded: boolean;
}

interface StepSurface {
    type: string;
    at: (u: number, v: number) => Vector3;
    domain: [number, number, number, number];
    /** A plane: distance by its equation. */
    plane?: { origin: Vector3; normal: Vector3 };
    /** A cylinder or cone (ADR-134 D3): distance in closed form; `tan` 0 for a cylinder. */
    revolved?: { origin: Vector3; axis: Vector3; radius: number; tan: number };
}

/** The distance from `p` to an unbounded cylinder or cone. */
function revolvedDistance(s: NonNullable<StepSurface['revolved']>, p: Vector3): number {
    const d = p.clone().sub(s.origin);
    const h = d.dot(s.axis);
    const rho = d.addScaledVector(s.axis, -h).length();
    return Math.abs(rho - (s.radius + h * s.tan)) / Math.sqrt(1 + s.tan * s.tan);
}

/** The distance from `p` to a written surface: closed form for a plane, cylinder or cone. */
function surfaceDistance(s: StepSurface, p: Vector3): number {
    if (s.plane) return Math.abs(p.clone().sub(s.plane.origin).dot(s.plane.normal));
    if (s.revolved) return revolvedDistance(s.revolved, p);
    return distanceToSurface(s.at, s.domain, p);
}

const num = (v: StepValue): number => {
    if (v.k !== 'num') throw new Error(`expected a number, got ${v.k}`);
    return v.v;
};
const items = (v: StepValue): readonly StepValue[] => {
    if (v.k !== 'list') throw new Error(`expected a list, got ${v.k}`);
    return v.items;
};

/** A NURBS curve or surface direction: `N_{i,p}(t)` for every `i`, by Cox–de Boor. */
function basis(knots: readonly number[], p: number, count: number, t: number): number[] {
    const last = knots[count];
    const tt = Math.min(Math.max(t, knots[p]), last);
    const N = new Array<number>(knots.length - 1).fill(0);
    for (let i = 0; i < knots.length - 1; i++) {
        if (knots[i] <= tt && tt < knots[i + 1]) N[i] = 1;
    }
    // At the end of the domain the last non-empty span holds t.
    if (tt >= last) {
        let i = knots.length - 2;
        while (i > 0 && !(knots[i] < knots[i + 1])) i--;
        N[i] = 1;
    }
    for (let d = 1; d <= p; d++) {
        for (let i = 0; i < knots.length - 1 - d; i++) {
            const a = knots[i + d] - knots[i];
            const b = knots[i + d + 1] - knots[i + 1];
            N[i] = (a > 0 ? ((tt - knots[i]) / a) * N[i] : 0) + (b > 0 ? ((knots[i + d + 1] - tt) / b) * N[i + 1] : 0);
        }
    }
    return N.slice(0, count);
}

const expand = (mults: readonly StepValue[], values: readonly StepValue[]): number[] =>
    mults.flatMap((m, i) => Array<number>(num(m)).fill(num(values[i])));

/** Split a complex instance `(A(…)B(…)…)` into its partials' parameters. */
function partials(text: string, id: number): Map<string, readonly StepValue[]> {
    const line = new RegExp(`^#${id}=\\((.*)\\);$`, 'm').exec(text);
    if (!line) throw new Error(`#${id} is not a complex instance`);
    const body = line[1];
    const parts: string[] = [];
    let i = 0;
    while (i < body.length) {
        const name = /^[A-Z_0-9]+/.exec(body.slice(i))![0];
        let j = i + name.length;
        let depth = 0;
        let inString = false;
        for (; j < body.length; j++) {
            const c = body[j];
            if (inString) { if (c === "'") inString = false; continue; }
            if (c === "'") inString = true;
            else if (c === '(') depth++;
            else if (c === ')' && --depth === 0) break;
        }
        parts.push(body.slice(i, j + 1));
        i = j + 1;
    }
    const file = readStepFile(`ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\n${parts.map((p, k) => `#${k + 1}=${p};`).join('\n')}\nENDSEC;\nEND-ISO-10303-21;\n`);
    const out = new Map<string, readonly StepValue[]>();
    parts.forEach((_, k) => { const e = file.get(k + 1)!; out.set(e.type, e.args); });
    return out;
}

class StepReader {
    readonly file: StepFile;
    private readonly text: string;

    constructor(text: string) {
        this.text = text;
        this.file = readStepFile(text);
    }

    ref(v: StepValue): StepEntity {
        if (v.k !== 'ref') throw new Error(`expected a reference, got ${v.k}`);
        return this.file.get(v.id)!;
    }

    point(v: StepValue): Vector3 {
        const [x, y, z] = items(this.ref(v).args[1]).map(num);
        return new Vector3(x, y, z);
    }

    axis(v: StepValue): { o: Vector3; x: Vector3; y: Vector3; z: Vector3 } {
        const a = this.ref(v).args;
        const o = this.point(a[1]);
        const z = this.point(a[2]).normalize();
        const x = this.point(a[3]).normalize();
        return { o, x, y: z.clone().cross(x), z };
    }

    vertex(v: StepValue): Vector3 {
        return this.point(this.ref(v).args[1]);
    }

    curve(e: StepEntity): StepCurve {
        const a = e.args;
        if (e.type === 'LINE') {
            const p = this.point(a[1]);
            const vec = this.ref(a[2]).args;
            const d = this.point(vec[1]).normalize().multiplyScalar(num(vec[2]));
            return { type: 'LINE', at: (t) => p.clone().addScaledVector(d, t), domain: [0, 1], bounded: false };
        }
        if (e.type === 'CIRCLE' || e.type === 'ELLIPSE') {
            const { o, x, y } = this.axis(a[1]);
            const r1 = num(a[2]);
            const r2 = e.type === 'CIRCLE' ? r1 : num(a[3]);
            return {
                type: e.type,
                at: (t) => o.clone().addScaledVector(x, r1 * Math.cos(t)).addScaledVector(y, r2 * Math.sin(t)),
                domain: [0, 2 * Math.PI],
                bounded: false,
            };
        }
        let degree: number, ctrl: readonly StepValue[], mults: readonly StepValue[], values: readonly StepValue[], weights: number[] | null = null;
        let type = e.type;
        if (e.type === 'B_SPLINE_CURVE_WITH_KNOTS') {
            [degree, ctrl, mults, values] = [num(a[1]), items(a[2]), items(a[6]), items(a[7])];
        } else if (e.type === 'BOUNDED_CURVE') {
            const p = partials(this.text, e.id);
            const bs = p.get('B_SPLINE_CURVE')!;
            const k = p.get('B_SPLINE_CURVE_WITH_KNOTS')!;
            [degree, ctrl, mults, values] = [num(bs[0]), items(bs[1]), items(k[0]), items(k[1])];
            weights = items(p.get('RATIONAL_B_SPLINE_CURVE')![0]).map(num);
            type = 'RATIONAL_B_SPLINE_CURVE';
        } else {
            throw new Error(`no reader for curve ${e.type}`);
        }
        const P = ctrl.map((c) => this.point(c));
        const knots = expand(mults, values);
        const w = weights ?? P.map(() => 1);
        return {
            type,
            at: (t) => {
                const N = basis(knots, degree, P.length, t);
                const out = new Vector3();
                let ws = 0;
                N.forEach((n, i) => { out.addScaledVector(P[i], n * w[i]); ws += n * w[i]; });
                return out.divideScalar(ws);
            },
            domain: [knots[degree], knots[P.length]],
            bounded: true,
        };
    }

    surface(e: StepEntity): StepSurface {
        const a = e.args;
        if (e.type === 'PLANE') {
            const { o, x, y, z } = this.axis(a[1]);
            return {
                type: 'PLANE',
                at: (u, v) => o.clone().addScaledVector(x, u).addScaledVector(y, v),
                domain: [-1, 1, -1, 1],
                plane: { origin: o, normal: z },
            };
        }
        if (e.type === 'CYLINDRICAL_SURFACE' || e.type === 'CONICAL_SURFACE') {
            const { o, x, y, z } = this.axis(a[1]);
            const radius = num(a[2]);
            const tan = e.type === 'CONICAL_SURFACE' ? Math.tan(num(a[3])) : 0;
            return {
                type: e.type,
                at: (u, v) => {
                    const r = radius + v * tan;
                    return o.clone().addScaledVector(x, r * Math.cos(u)).addScaledVector(y, r * Math.sin(u)).addScaledVector(z, v);
                },
                domain: [0, 2 * Math.PI, -1, 1],
                revolved: { origin: o, axis: z, radius, tan },
            };
        }
        let du: number, dv: number, net: readonly StepValue[], um: readonly StepValue[], vm: readonly StepValue[], uk: readonly StepValue[], vk: readonly StepValue[];
        let weights: number[][] | null = null;
        let type = e.type;
        if (e.type === 'B_SPLINE_SURFACE_WITH_KNOTS') {
            [du, dv, net, um, vm, uk, vk] = [num(a[1]), num(a[2]), items(a[3]), items(a[8]), items(a[9]), items(a[10]), items(a[11])];
        } else if (e.type === 'BOUNDED_SURFACE') {
            const p = partials(this.text, e.id);
            const bs = p.get('B_SPLINE_SURFACE')!;
            const k = p.get('B_SPLINE_SURFACE_WITH_KNOTS')!;
            [du, dv, net, um, vm, uk, vk] = [num(bs[0]), num(bs[1]), items(bs[2]), items(k[0]), items(k[1]), items(k[2]), items(k[3])];
            weights = items(p.get('RATIONAL_B_SPLINE_SURFACE')![0]).map((r) => items(r).map(num));
            type = 'RATIONAL_B_SPLINE_SURFACE';
        } else {
            throw new Error(`no reader for surface ${e.type}`);
        }
        const rows = net.map((r) => items(r).map((c) => this.point(c)));
        const ku = expand(um, uk);
        const kv = expand(vm, vk);
        const nu = rows.length, nv = rows[0].length;
        const w = weights ?? rows.map((r) => r.map(() => 1));
        return {
            type,
            at: (u, v) => {
                const Nu = basis(ku, du, nu, u);
                const Nv = basis(kv, dv, nv, v);
                const out = new Vector3();
                let ws = 0;
                for (let i = 0; i < nu; i++) {
                    if (Nu[i] === 0) continue;
                    for (let j = 0; j < nv; j++) {
                        const f = Nu[i] * Nv[j] * w[i][j];
                        out.addScaledVector(rows[i][j], f);
                        ws += f;
                    }
                }
                return out.divideScalar(ws);
            },
            domain: [ku[du], ku[nu], kv[dv], kv[nv]],
        };
    }

    /** Every `EDGE_CURVE`: its two vertices and its curve. */
    edges(): { start: Vector3; end: Vector3; curve: StepCurve }[] {
        return this.file.ofType('EDGE_CURVE').map((e) => ({
            start: this.vertex(e.args[1]),
            end: this.vertex(e.args[2]),
            curve: this.curve(this.ref(e.args[3])),
        }));
    }

    /** Every `ADVANCED_FACE`'s surface. */
    faces(): StepSurface[] {
        return this.file.ofType('ADVANCED_FACE').map((e) => this.surface(this.ref(e.args[2])));
    }
}

// ─── Distances ───────────────────────────────────────────────────────

/** The distance from `p` to `f` over `[t0, t1]`: a coarse scan, then a shrinking local search. */
function distanceToCurve(f: (t: number) => Vector3, [t0, t1]: readonly [number, number], p: Vector3): number {
    const N = 256;
    let best = t0;
    let d = Infinity;
    for (let i = 0; i <= N; i++) {
        const t = t0 + ((t1 - t0) * i) / N;
        const e = f(t).distanceToSquared(p);
        if (e < d) { d = e; best = t; }
    }
    // Compass search: keep the step while it improves, halve it when not.
    let h = (t1 - t0) / N;
    for (let k = 0; k < 2000 && h > 1e-16 * (t1 - t0); k++) {
        let moved = false;
        for (const t of [best - h, best + h]) {
            const c = Math.min(t1, Math.max(t0, t));
            const e = f(c).distanceToSquared(p);
            if (e < d) { d = e; best = c; moved = true; }
        }
        if (!moved) h /= 2;
    }
    return Math.sqrt(d);
}

/** The distance from `p` to `f` over a box, as {@link distanceToCurve} in two directions. */
function distanceToSurface(f: (u: number, v: number) => Vector3, [u0, u1, v0, v1]: readonly number[], p: Vector3): number {
    const N = 32;
    let bu = u0, bv = v0;
    let d = Infinity;
    for (let i = 0; i <= N; i++) {
        for (let j = 0; j <= N; j++) {
            const u = u0 + ((u1 - u0) * i) / N, v = v0 + ((v1 - v0) * j) / N;
            const e = f(u, v).distanceToSquared(p);
            if (e < d) { d = e; bu = u; bv = v; }
        }
    }
    let hu = (u1 - u0) / N, hv = (v1 - v0) / N;
    for (let k = 0; k < 4000 && hu > 1e-16 * (u1 - u0); k++) {
        const cu = bu, cv = bv;
        let moved = false;
        for (const [su, sv] of [[-1, -1], [-1, 0], [-1, 1], [0, -1], [0, 1], [1, -1], [1, 0], [1, 1]]) {
            const u = Math.min(u1, Math.max(u0, cu + su * hu));
            const v = Math.min(v1, Math.max(v0, cv + sv * hv));
            const e = f(u, v).distanceToSquared(p);
            if (e < d) { d = e; bu = u; bv = v; moved = true; }
        }
        if (!moved) { hu /= 2; hv /= 2; }
    }
    return Math.sqrt(d);
}

const range = (n: number, a = 0, b = 1) => Array.from({ length: n + 1 }, (_, i) => a + ((b - a) * i) / n);

// ─── Fixtures ────────────────────────────────────────────────────────

const T0 = new Date('2026-10-19T00:00:00Z');
const OPTS = { projectName: 'Vocabulary', author: '', timestamp: T0 };

/** The kernel's own surface of a face: a chart over a box. */
interface Chart {
    at: (u: number, v: number) => Vector3;
    domain: [number, number, number, number];
}

/** One face to write: the face, its kernel chart, and what it must come out as. */
interface FaceCase {
    name: string;
    mesh: HalfEdgeMesh;
    face: Face;
    /** The kernel's surface (omitted for a plane: its boundary is the truth). */
    chart?: Chart;
    /** Points the fitted surface must pass within the tolerance of (a patch of a larger chart). */
    points?: Vector3[];
    want: Exclude<Exactness, 'by-case'>;
    /** The written entity (`B_SPLINE_SURFACE_WITH_KNOTS`, `RATIONAL_B_SPLINE_SURFACE`, `PLANE`, `CYLINDRICAL_SURFACE`, `CONICAL_SURFACE`). */
    entity?: string;
    world?: Matrix4;
}

/** One edge kind to write: a mesh and which of its half-edges carry the kind. */
interface EdgeCase {
    name: string;
    mesh: HalfEdgeMesh;
    edges: HalfEdge[];
    want: Exclude<Exactness, 'by-case'>;
    entity?: string;
    world?: Matrix4;
}

const ruledChart = (face: Face): Chart => {
    const { railA, railB } = face.surface as { railA: HalfEdge; railB: HalfEdge };
    const flip = resolveRailBFlip(railA, railB);
    return {
        at: (u, v) => sampleHalfEdgeAtParameters(railA, [u])[0].multiplyScalar(1 - v)
            .addScaledVector(sampleHalfEdgeAtParameters(railB, [flip ? 1 - u : u])[0], v),
        domain: [0, 1, 0, 1],
    };
};
const railChart = (rails: RailPairValue): Chart => ({ at: (u, v) => railPairPoint(rails, u, v), domain: [0, 1, 0, 1] });
const gridChart = (g: GridSurfaceValue): Chart => {
    const d = gridDomain(g);
    return { at: (u, v) => gridPoint(g, u, v), domain: [d.u0, d.u1, d.v0, d.v1] };
};

function cylinder(r: number, h: number): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    const { face } = mesh.makeCircleEdge(new Vector3(0.4, -0.3, 0.2), r, new Vector3(0.2, 0.1, 1).normalize());
    const twin = face.outerLoop!.twin!;
    mesh.extrudeFace(face, h);
    closeBottomFromNullFaceLoop(mesh, twin);
    return mesh;
}

const facesOf = (mesh: HalfEdgeMesh, kind: FaceSurfaceKind) => [...mesh.faces.values()].filter((f) => f.outerLoop && f.surface.kind === kind);

/** A four-sided sheet with rails `a`, `b` (by value, `trimmed-rail`) and its corners on them. */
function trimmedRailSheet(name: string, a: RailCurveValue, b: RailCurveValue, want: FaceCase['want'], entity?: string): FaceCase {
    const mesh = new HalfEdgeMesh();
    const rails: RailPairValue = { railA: a, railB: b };
    const P = [railPairPoint(rails, 0, 0), railPairPoint(rails, 1, 0), railPairPoint(rails, 1, 1), railPairPoint(rails, 0, 1)];
    const face = handFace(mesh, P, () => ({ kind: 'trimmed-rail', rails, sourceKind: 'ruled' }));
    return { name, mesh, face, chart: railChart(rails), want, entity };
}

const F = FRAMES[1];
const P = (x: number, y: number, z: number) => F.map(new Vector3(x, y, z));
const cubicA = () => [P(0, 0, 0), P(1, 0.6, 0.1), P(2, -0.4, 0.3), P(3, 0.2, 0)] as [Vector3, Vector3, Vector3, Vector3];
const cubicB = () => cubicA().map((p) => p.clone().add(F.dir(new Vector3(0.1, 0.2, 1.5)))) as [Vector3, Vector3, Vector3, Vector3];
const arcAt = (z: number, sweep: number, radius = 1.3) => ({
    type: 'arc' as const, center: P(0, 0, z), normal: F.dir(new Vector3(0, 0, 1)).normalize(), radius,
    startAngle: 0.2, sweepAngle: sweep, refAxis: F.dir(new Vector3(1, 0, 0)).normalize(),
});
const ellipseAt = (z: number) => ({
    type: 'ellipse' as const, center: P(0, 0, z), axisU: F.dir(new Vector3(1.4, 0.3, 0)), axisV: F.dir(new Vector3(-0.2, 0.7, 0)),
    startAngle: 0.1, sweepAngle: 2.2,
});

/** A disc on a cylinder bumped out: the disc's and the cap's `host-patch`. */
function bumpCases(): FaceCase[] {
    const c = HOSTS[0];
    const w = c.make();
    const { disc } = imprint(w, c.center, c.r);
    const host = w.mesh.faces.get((disc.surface as { hostFaceId: string }).hostFaceId)!;
    const imprintCase: FaceCase = { name: 'host-patch, offset 0 (an imprint)', mesh: w.mesh, face: disc, chart: ruledChart(host), want: 'exact' };
    const w2 = c.make();
    const { disc: disc2 } = imprint(w2, c.center, c.r);
    const host2 = w2.mesh.faces.get((disc2.surface as { hostFaceId: string }).hostFaceId)!;
    const { cap } = bump(w2.mesh, disc2, c.d);
    const d = (cap.surface as { offset: number }).offset;
    const base = ruledChart(host2);
    const lifted: Chart = { at: (u, v) => base.at(u, v).addScaledVector(normalAt(w2.mesh, host2, u, v), d), domain: [0, 1, 0, 1] };
    return [imprintCase, { name: 'host-patch, offset on a cylinder (the Offset cap)', mesh: w2.mesh, face: cap, chart: lifted, want: 'exact' }];
}

/** An Offset cap on a band that does not unroll: fitted, checked at points of the lifted chart. */
function bandCapCase(): FaceCase {
    const f = G_FRAMES[1];
    const w = tiltedBand(f);
    const { disc } = imprintDevelopedCircle(w.mesh, w.host, w.center, 1.5 * f.k);
    const out: { topFace?: Face } = {};
    w.mesh.extrudeFace(disc, f.k, out);
    const [cu, cv] = w.center;
    const points = [-0.02, 0, 0.02].flatMap((du) => [-0.02, 0, 0.02].map((dv) =>
        chartPoint(w.host, cu + du, cv + dv).addScaledVector(chartNormal(w.host, cu + du, cv + dv), f.k)));
    return { name: 'host-patch, offset on a band that does not unroll', mesh: w.mesh, face: out.topFace!, points, want: 'fitted' };
}

/** A plate cut through a grid surface: its two `trimmed-patch` pieces and the `patch-intersection` between. */
function plateCut(fx: Fixture): { mesh: HalfEdgeMesh; pieces: Face[]; edges: HalfEdge[] } {
    const { p, n } = fx.target;
    const e2 = new Vector3(0, 0, 1).cross(n).normalize().cross(n).normalize();
    const k = fx.scale;
    const corner = (x: number, y: number) => p.clone().addScaledVector(n, x * k).addScaledVector(e2, y * k);
    const plate = handFace(fx.mesh, [corner(-4, -5), corner(4, -5), corner(4, 5), corner(-4, 5)], () => ({ kind: 'planar' }));
    const r = intersectAndImprint(fx.mesh, plate, fx.face);
    const onPatch = r.cut.find((c) => c.faceId === fx.face.id)!;
    return { mesh: fx.mesh, pieces: onPatch.pieces, edges: onPatch.edges };
}

const RAT_W = [1, 1.6, 0.7, 1] as const;
const nurbsDirectrix = (): NurbsCurveCubic => ({
    degree: 3,
    controls: [P(0, 0, 0), P(1, 0.8, 0.2), P(2, 0.3, 1.1), P(3, 1.2, 1.5), P(4, 0.6, 1.9)],
    weights: [1, 1.3, 0.8, 1.2, 1],
    knots: [0, 0, 0, 0, 0.45, 1, 1, 1, 1],
});
const tdCase = (name: string, directrix: Directrix): FaceCase => {
    const mesh = new HalfEdgeMesh();
    const face = mesh.makeTangentDevelopableFace(directrix, [0.3, 1.2])!;
    return { name, mesh, face, chart: gridChart(face.surface as GridSurfaceValue), want: 'exact' };
};

/** Every face kind, with every case the table names that a fixture reaches. */
const FACE_CASES: Record<FaceSurfaceKind, () => FaceCase[]> = {
    planar: () => {
        const mesh = new HalfEdgeMesh();
        const outer = [P(0, 0, 0), P(3, 0, 0), P(3.5, 2, 0), P(1, 3, 0), P(-0.5, 1.5, 0)];
        const hole = [P(1, 1, 0), P(2, 1, 0), P(2, 2, 0), P(1, 2, 0)];
        const face = handFace(mesh, outer, () => ({ kind: 'planar' }), { holes: [hole] });
        return [{ name: 'a pentagon with a hole', mesh, face, want: 'exact', entity: 'PLANE' }];
    },
    ruled: () => {
        const cyl = cylinder(1.3, 2.2);
        const wall = facesOf(cyl, 'ruled')[0];
        const hyparMesh = new HalfEdgeMesh();
        const H = [P(0, 0, 0), P(2, 0, 0.8), P(2, 2, 0), P(0, 2, 0.9)];
        const hypar = handFace(hyparMesh, H, (ring) => ({ kind: 'ruled', railA: ring[0], railB: ring[2] }));
        const bezMesh = new HalfEdgeMesh();
        const [a0, , , a3] = cubicA();
        const [b0, , , b3] = cubicB();
        const ratRail: EdgeCurve = { type: 'rational-bezier-cubic', controls: cubicA(), weights: RAT_W };
        const bez = handFace(bezMesh, [a0, a3, b3, b0], (ring) => ({ kind: 'ruled', railA: ring[0], railB: ring[2] }), {
            curves: [ratRail, { type: 'line' }, { type: 'bezier-cubic', controls: [b3, ...cubicB().slice(1, 3).reverse(), b0] as never }, { type: 'line' }],
        });
        const arcLineMesh = new HalfEdgeMesh();
        const arc = arcAt(0, Math.PI);
        const A0 = sampleArc(arc, 0), A1 = sampleArc(arc, 1);
        const lift = F.dir(new Vector3(0, 0, 1.5));
        const arcLine = handFace(arcLineMesh, [A0, A1, A1.clone().add(lift), A0.clone().add(lift)],
            (ring) => ({ kind: 'ruled', railA: ring[0], railB: ring[2] }), { curves: [arc, { type: 'line' }, { type: 'line' }, { type: 'line' }] });
        const box = new HalfEdgeMesh();
        addCuboidShell(box, { min: new Vector3(31, -47, 80), max: new Vector3(33, -44, 84) });
        return [
            { name: 'a box side: flat', mesh: box, face: facesOf(box, 'ruled')[0], want: 'exact', entity: 'PLANE' },
            { name: 'a cylinder wall: arcs of one sweep', mesh: cyl, face: wall, chart: ruledChart(wall), want: 'exact', entity: 'CYLINDRICAL_SURFACE' },
            { name: 'a hypar: two lines', mesh: hyparMesh, face: hypar, chart: ruledChart(hypar), want: 'exact', entity: 'B_SPLINE_SURFACE_WITH_KNOTS' },
            { name: 'a rational Bézier against a Bézier: one denominator', mesh: bezMesh, face: bez, chart: ruledChart(bez), want: 'exact', entity: 'RATIONAL_B_SPLINE_SURFACE' },
            { name: 'an arc against a line', mesh: arcLineMesh, face: arcLine, chart: ruledChart(arcLine), want: 'fitted' },
        ];
    },
    'ruled-chain': () => {
        // ADR-100 amendment A5: a pentagon with one corner out of plane,
        // ruled by the planner as a Move's twist rules it.
        const mesh = new HalfEdgeMesh();
        const face = handFace(mesh, [P(0, 0, 0), P(2, 0, 0), P(2.5, 1.5, 0.6), P(1, 2.5, 0), P(-0.5, 1.5, 0)], () => ({ kind: 'planar' }));
        const plan = planRuledChain(mesh, face)!;
        applyRuledChains(mesh, [plan]);
        const rails = ruledChainRails(mesh, face, face.surface as RuledChainFaceSurface)!;
        const chart: Chart = {
            at: (u, v) => chainPoint(rails.a, rails.ta, u).multiplyScalar(1 - v).addScaledVector(chainPoint(rails.b, rails.tb, u), v),
            domain: [0, 1, 0, 1],
        };
        return [{ name: 'a pentagon with a lifted corner', mesh, face, chart, want: 'exact', entity: 'B_SPLINE_SURFACE_WITH_KNOTS' }];
    },
    'developable-bezier': () => {
        const mesh = new HalfEdgeMesh();
        const A = cubicA(), B = cubicB();
        const face = handFace(mesh, [A[0], A[3], B[3], B[0]], (ring) => ({ kind: 'developable-bezier', railA: ring[0], railB: ring[2] }), {
            curves: [{ type: 'bezier-cubic', controls: A }, { type: 'line' }, { type: 'bezier-cubic', controls: [...B].reverse() as never }, { type: 'line' }],
        });
        return [{ name: 'a translational Bézier strip', mesh, face, chart: ruledChart(face), want: 'exact', entity: 'B_SPLINE_SURFACE_WITH_KNOTS' }];
    },
    'tangent-developable': () => [
        { ...tdCase('over a cubic Bézier', { type: 'bezier-cubic', controls: cubicA() }), entity: 'B_SPLINE_SURFACE_WITH_KNOTS' },
        { ...tdCase('over a rational cubic', { type: 'rational-bezier-cubic', controls: cubicA(), weights: RAT_W }), entity: 'RATIONAL_B_SPLINE_SURFACE' },
        { ...tdCase('over a cubic NURBS', nurbsDirectrix()), entity: 'RATIONAL_B_SPLINE_SURFACE' },
    ],
    'rational-bezier-bicubic-patch': () => {
        const fx = bicubicPatch(F);
        return [{ name: 'a rational dome', mesh: fx.mesh, face: fx.face, chart: gridChart(fx.face.surface as GridSurfaceValue), want: 'exact', entity: 'RATIONAL_B_SPLINE_SURFACE' }];
    },
    'nurbs-surface-bicubic': () => {
        const fx = nurbs(F);
        return [{ name: 'a 5 × 4 NURBS', mesh: fx.mesh, face: fx.face, chart: gridChart(fx.face.surface as GridSurfaceValue), want: 'exact', entity: 'RATIONAL_B_SPLINE_SURFACE' }];
    },
    'host-patch': () => [...bumpCases(), bandCapCase()],
    'trimmed-rail': () => {
        const sheet = intersectionSheet();
        const kinds = (Object.keys(RAIL_KINDS) as RailCurveValue['type'][]).filter((k) => k !== 'trim-rim');
        return [
            { name: 'two hypars cut along their intersection', mesh: sheet.mesh, face: sheet.faceA, chart: railChart(sheet.s1), want: 'exact', entity: 'B_SPLINE_SURFACE_WITH_KNOTS' },
            ...kinds.map((k) => RAIL_CASES[k]()),
        ];
    },
    'trimmed-patch': () => {
        const fx = bicubicPatch(F);
        const g = fx.face.surface as GridSurfaceValue;
        const { mesh, pieces } = plateCut(fx);
        const general = new HalfEdgeMesh();
        const { face: bump } = buildGeneralBump(general, true);
        const gg = (bump.surface as TrimmedPatchFaceSurface).patch;
        return [
            ...pieces.map((face, i) => ({ name: `a rational dome cut by a plate, piece ${i + 1}`, mesh, face, chart: gridChart(g), want: 'exact' as const, entity: 'RATIONAL_B_SPLINE_SURFACE' })),
            { name: 'a degree (3, 5) NURBS bump with a hole (ADR-127)', mesh: general, face: bump, chart: gridChart(gg), want: 'exact' as const, entity: 'RATIONAL_B_SPLINE_SURFACE' },
        ];
    },
};

function sampleArc(arc: ReturnType<typeof arcAt>, t: number): Vector3 {
    const y = arc.normal.clone().cross(arc.refAxis);
    const th = arc.startAngle + t * arc.sweepAngle;
    return arc.center.clone().addScaledVector(arc.refAxis, arc.radius * Math.cos(th)).addScaledVector(y, arc.radius * Math.sin(th));
}

/** A `trimmed-rail` sheet per rail kind, against a partner it pairs with exactly. */
const RAIL_CASES: Record<RailCurveValue['type'], () => FaceCase> = {
    segment: () => trimmedRailSheet('rails: two segments', { type: 'segment', a: P(0, 0, 0), b: P(2, 0, 0.7) }, { type: 'segment', a: P(0, 2, 0.4), b: P(2, 2, 0) }, 'exact', 'B_SPLINE_SURFACE_WITH_KNOTS'),
    arc: () => trimmedRailSheet('rails: two arcs of one sweep (a cone)', arcAt(0, 2.5), arcAt(1.5, 2.5, 0.8), 'exact', 'CONICAL_SURFACE'),
    ellipse: () => trimmedRailSheet('rails: an ellipse and its translate', ellipseAt(0), ellipseAt(1.2), 'exact', 'RATIONAL_B_SPLINE_SURFACE'),
    'bezier-cubic': () => trimmedRailSheet('rails: a cubic and a segment', { type: 'bezier-cubic', controls: cubicA() }, { type: 'segment', a: cubicB()[0], b: cubicB()[3] }, 'exact', 'B_SPLINE_SURFACE_WITH_KNOTS'),
    'bezier-general': () => trimmedRailSheet('rails: a quartic and a cubic', { type: 'bezier-general', controls: [...cubicA(), P(3.5, 1, 0.4)] }, { type: 'bezier-cubic', controls: cubicB() }, 'exact', 'B_SPLINE_SURFACE_WITH_KNOTS'),
    'rational-bezier-cubic': () => trimmedRailSheet('rails: two rational cubics of different weights', { type: 'rational-bezier-cubic', controls: cubicA(), weights: RAT_W }, { type: 'rational-bezier-cubic', controls: cubicB(), weights: [1, 0.6, 1.9, 1.1] }, 'exact', 'RATIONAL_B_SPLINE_SURFACE'),
    'rational-bezier-general': () => trimmedRailSheet('rails: a rational quartic and a segment', { type: 'rational-bezier-general', controls: [...cubicA(), P(3.5, 1, 0.4)], weights: [1, 2, 0.5, 1.4, 1] }, { type: 'segment', a: cubicB()[0], b: cubicB()[3] }, 'exact', 'RATIONAL_B_SPLINE_SURFACE'),
    'trim-rim': () => {
        const host: RailPairValue = { railA: arcAt(0, 2.5), railB: arcAt(2, 2.5) };
        const rim = (v0: number, v1: number): RailCurveValue => ({ type: 'trim-rim', host, uvCurve: { type: 'uv-line', start: [0.1, v0], end: [0.8, v1] }, offset: 0 });
        return trimmedRailSheet('rails: two sloped lines in a cone\'s chart', rim(0.1, 0.3), rim(0.6, 0.9), 'fitted');
    },
    'patch-intersection': () => {
        // The line where a sheet z = h meets the sheet y = 1, as a chart of
        // two rail-pair surfaces; rail B is rail A lifted by 0.7 (a shift's wall).
        // The two lines lie in the plane y = 1, so the face is written as that plane.
        const sheet = (z: number): RailPairValue => ({
            railA: { type: 'segment', a: P(0, 0, z), b: P(2, 0, z) }, railB: { type: 'segment', a: P(0, 2, z), b: P(2, 2, z) },
        });
        const wall: RailPairValue = { railA: { type: 'segment', a: P(0, 1, -1), b: P(2, 1, -1) }, railB: { type: 'segment', a: P(0, 1, 1), b: P(2, 1, 1) } };
        const chart = (z: number): RailCurveValue => ({
            type: 'patch-intersection',
            surfaces: [{ rails: sheet(z) }, { rails: wall }],
            nodes: [0, 0.5, 1].map((u) => [u, 0.5, u, (z + 1) / 2] as [number, number, number, number]),
            points: [0, 0.5, 1].map((u) => P(2 * u, 1, z)),
        });
        return trimmedRailSheet('rails: a chart of two sheets and its lift', chart(0), chart(0.7), 'exact', 'PLANE');
    },
};

/** A triangle whose first edge carries `curve` from `a` to `b`. */
function curvedTriangle(curve: EdgeCurve, a: Vector3, b: Vector3, apex: Vector3): { mesh: HalfEdgeMesh; edges: HalfEdge[] } {
    const mesh = new HalfEdgeMesh();
    const face = handFace(mesh, [a, b, apex], () => ({ kind: 'planar' }), { curves: [curve, { type: 'line' }, { type: 'line' }] });
    return { mesh, edges: [face.outerLoop!] };
}

const edgeOn = (curve: EdgeCurve, at: (t: number) => Vector3, apex: Vector3) => curvedTriangle(curve, at(0), at(1), apex);
const bezPoint = (c: readonly Vector3[], w: readonly number[] | null, t: number): Vector3 => {
    const n = c.length - 1;
    const out = new Vector3();
    let ws = 0;
    for (let i = 0; i <= n; i++) {
        let b = 1;
        for (let k = 1; k <= i; k++) b = (b * (n - k + 1)) / k;
        const f = b * (1 - t) ** (n - i) * t ** i * (w ? w[i] : 1);
        out.addScaledVector(c[i], f);
        ws += f;
    }
    return out.divideScalar(ws);
};
const planarCubic = () => [P(0, 0, 0), P(1, 1.2, 0), P(2.2, -0.6, 0), P(3, 0.4, 0)];

/** Every edge kind, in a mesh, with the half-edges that carry it. */
const EDGE_CASES: Record<EdgeCurve['type'], () => EdgeCase[]> = {
    line: () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(31, -47, 80), max: new Vector3(33, -44, 84) });
        return [{ name: 'a box', mesh, edges: [...mesh.faces.values()].flatMap((f) => mesh.getFaceHalfEdges(f, 'all')), want: 'exact', entity: 'LINE' }];
    },
    arc: () => {
        const arc = arcAt(0, 2.3);
        const apex = P(0, 0, 0);
        const plain = edgeOn(arc, (t) => sampleArc(arc, t), apex);
        const stretched = edgeOn(arc, (t) => sampleArc(arc, t), apex);
        const cyl = cylinder(1.3, 2.2);
        const rings = [...cyl.halfEdges.values()].filter((h) => h.curve.type === 'arc' && h.face?.surface.kind === 'planar');
        return [
            { name: 'an open arc', ...plain, want: 'exact', entity: 'CIRCLE' },
            { name: 'full circles (self-loops)', mesh: cyl, edges: rings, want: 'exact', entity: 'CIRCLE' },
            { name: 'an arc under a non-uniform scale', ...stretched, want: 'exact', entity: 'RATIONAL_B_SPLINE_CURVE', world: new Matrix4().makeScale(2.5, 1, 1) },
        ];
    },
    ellipse: () => {
        const e = ellipseAt(0);
        const at = (t: number) => {
            const th = e.startAngle + t * e.sweepAngle;
            return e.center.clone().addScaledVector(e.axisU, Math.cos(th)).addScaledVector(e.axisV, Math.sin(th));
        };
        const rev = { ...e, startAngle: e.startAngle + e.sweepAngle, sweepAngle: -e.sweepAngle };
        return [
            { name: 'an elliptical arc on conjugate axes', ...edgeOn(e, at, e.center), want: 'exact', entity: 'ELLIPSE' },
            { name: 'swept the other way', ...edgeOn(rev, (t) => at(1 - t), e.center), want: 'exact', entity: 'ELLIPSE' },
            { name: 'mirrored', ...edgeOn(e, at, e.center), want: 'exact', entity: 'ELLIPSE', world: new Matrix4().makeScale(-1, 1, 1) },
            { name: 'under a non-uniform scale', ...edgeOn(e, at, e.center), want: 'exact', entity: 'RATIONAL_B_SPLINE_CURVE', world: new Matrix4().makeScale(1, 3, 1) },
        ];
    },
    'bezier-cubic': () => {
        const c = planarCubic();
        return [{ name: 'a cubic', ...edgeOn({ type: 'bezier-cubic', controls: c as never }, (t) => bezPoint(c, null, t), P(1.5, -2, 0)), want: 'exact', entity: 'B_SPLINE_CURVE_WITH_KNOTS' }];
    },
    'bezier-general': () => {
        const c = [...planarCubic(), P(4, 1.5, 0)];
        return [{ name: 'a quartic', ...edgeOn({ type: 'bezier-general', controls: c }, (t) => bezPoint(c, null, t), P(1.5, -2, 0)), want: 'exact', entity: 'B_SPLINE_CURVE_WITH_KNOTS' }];
    },
    'rational-bezier-cubic': () => {
        const c = planarCubic();
        return [{ name: 'a rational cubic', ...edgeOn({ type: 'rational-bezier-cubic', controls: c as never, weights: RAT_W }, (t) => bezPoint(c, RAT_W, t), P(1.5, -2, 0)), want: 'exact', entity: 'RATIONAL_B_SPLINE_CURVE' }];
    },
    'rational-bezier-general': () => {
        const c = [...planarCubic(), P(4, 1.5, 0)];
        const w = [1, 2, 0.5, 1.4, 1];
        return [{ name: 'a rational quartic', ...edgeOn({ type: 'rational-bezier-general', controls: c, weights: w }, (t) => bezPoint(c, w, t), P(1.5, -2, 0)), want: 'exact', entity: 'RATIONAL_B_SPLINE_CURVE' }];
    },
    'surface-trim': () => {
        const c = HOSTS[0];
        const w = c.make();
        const { disc } = imprint(w, c.center, c.r);
        bump(w.mesh, disc, c.d);
        const trims = [...w.mesh.halfEdges.values()].filter((h) => h.curve.type === 'surface-trim' && h.face);
        return [{ name: 'the rims of a disc bumped out of a cylinder (developed arcs)', mesh: w.mesh, edges: trims, want: 'fitted' }];
    },
    'surface-intersection': () => {
        const s = intersectionSheet();
        return [{ name: 'two hypars meeting', mesh: s.mesh, edges: [s.edge], want: 'fitted' }];
    },
    'patch-intersection': () => {
        const { mesh, edges } = plateCut(bicubicPatch(F));
        return [{ name: 'a plate through a rational dome', mesh, edges, want: 'fitted' }];
    },
    'trim-rim': () => {
        const { mesh, rowEdges } = rowSheet();
        return [{ name: 'the rails of a sheet on a Bézier cylinder\'s offset', mesh, edges: rowEdges, want: 'fitted' }];
    },
};

// ─── The measurements ────────────────────────────────────────────────

const write = (mesh: HalfEdgeMesh, world = new Matrix4()): StepExportResult => exportPlacements([{ mesh, world }], OPTS);

/** The model's size: the diagonal of its boundary points. */
function sizeOf(mesh: HalfEdgeMesh, world: Matrix4): number {
    const lo = new Vector3(Infinity, Infinity, Infinity), hi = new Vector3(-Infinity, -Infinity, -Infinity);
    for (const v of mesh.vertices.values()) { const p = v.position.clone().applyMatrix4(world); lo.min(p); hi.max(p); }
    return hi.distanceTo(lo);
}

/** Exact: to rounding, as a fraction of the model's size. */
const EXACT = 1e-9;

/** The written face that best holds `pts`, its entity, and the worst distance. */
function writtenFace(reader: StepReader, pts: readonly Vector3[]): { surface: StepSurface; error: number } {
    let best: { surface: StepSurface; error: number } | null = null;
    for (const s of reader.faces()) {
        const dist = (p: Vector3) => surfaceDistance(s, p);
        // A quick reject on the first point, then all of them.
        if (best && dist(pts[0]) > best.error) continue;
        const error = Math.max(...pts.map(dist));
        if (!best || error < best.error) best = { surface: s, error };
    }
    return best!;
}

describe('the vocabulary tables', () => {
    const tables = { FACE_KINDS, EDGE_KINDS, RAIL_KINDS, TRIM_KINDS, DIRECTRIX_KINDS };
    it('every by-case kind says how, and every other kind is one class', () => {
        for (const [table, rows] of Object.entries(tables)) {
            for (const [kind, m] of Object.entries(rows as Record<string, Mapping>)) {
                const where = `${table}.${kind}`;
                if (m.exactness === 'by-case') expect(m.cases?.length || m.note?.includes('see '), where).toBeTruthy();
                else expect(m.cases, where).toBeUndefined();
            }
        }
    });
    it('no face kind is written with facets, and none is left unclassified', () => {
        for (const m of Object.values(FACE_KINDS)) expect(m.step).not.toMatch(/facet|polyline|tessell/i);
        expect(Object.keys(FACE_CASES).sort()).toEqual(Object.keys(FACE_KINDS).sort());
        expect(Object.keys(EDGE_CASES).sort()).toEqual(Object.keys(EDGE_KINDS).sort());
        expect(Object.keys(RAIL_CASES).sort()).toEqual(Object.keys(RAIL_KINDS).sort());
    });
});

beforeAll(async () => {
    await Promise.all([loadDevelopedArcEvaluator(), loadHostPatchImpl(), loadCurveIntersectionSolver(), loadFaceIntersectionSolver()]);
});

describe('every face kind, written and read back', () => {
    for (const kind of Object.keys(FACE_CASES) as FaceSurfaceKind[]) {
        const row = FACE_KINDS[kind];
        it(`${kind}: ${row.exactness === 'by-case' ? 'each case as classified' : row.exactness}`, () => {
            for (const c of FACE_CASES[kind]()) {
                expect(c.face.surface.kind, c.name).toBe(kind);
                // The case is one the table names.
                const allowed = row.exactness === 'by-case'
                    ? [...(row.cases ?? []).map((x) => x.exactness), ...(kind === 'trimmed-rail' ? ['exact', 'fitted'] : [])]
                    : [row.exactness];
                expect(allowed, c.name).toContain(c.want);
                const world = c.world ?? new Matrix4();
                const r = write(c.mesh, world);
                expect(r.summary.faces.skipped, c.name).toBe(0);
                const reader = new StepReader(r.text);
                const size = sizeOf(c.mesh, world);
                const tol = c.want === 'exact' ? EXACT * size : r.summary.tolerance * (1 + 1e-6);
                // The writer's own classification of this face.
                const geom = new BrepGeometry(c.mesh, world, r.summary.tolerance).surface(c.face, () => {});
                expect(geom?.fitted, c.name).toBe(c.want === 'fitted');
                expect(r.summary.worstFit, c.name).toBeLessThanOrEqual(r.summary.tolerance);
                // Kernel → written: the face's boundary, and its chart over the whole domain.
                const all = tessellateFaceBoundaryAllLoops(c.mesh, c.face, 1e-3 * size);
                const boundary = [all.outer.points, ...all.innerLoops.map((l) => l.points)].flat().map((p) => p.clone().applyMatrix4(world));
                const chartPts = c.chart
                    ? range(6).flatMap((x) => range(6).map((y) => {
                        const [u0, u1, v0, v1] = c.chart!.domain;
                        return c.chart!.at(u0 + x * (u1 - u0), v0 + y * (v1 - v0)).applyMatrix4(world);
                    }))
                    : [];
                const extra = (c.points ?? []).map((p) => p.clone().applyMatrix4(world));
                const truth = c.want === 'fitted' && !c.chart ? extra : [...chartPts, ...extra];
                const found = writtenFace(reader, truth.length ? truth : boundary);
                if (c.entity) expect(found.surface.type, c.name).toBe(c.entity);
                expect(found.error, `${c.name}: kernel surface off the written one`).toBeLessThanOrEqual(tol);
                if (c.want === 'exact') {
                    // On a plane the boundary is the truth.
                    if (found.surface.plane) {
                        for (const p of boundary) expect(Math.abs(p.clone().sub(found.surface.plane.origin).dot(found.surface.plane.normal)), c.name).toBeLessThanOrEqual(tol);
                    }
                    // Written → kernel: the written surface over its own domain lies on the
                    // kernel's (a cylinder or cone has no bounded domain: its frame is checked
                    // by the kernel's chart lying on it, above).
                    if (c.chart && !found.surface.plane && !found.surface.revolved) {
                        const s = found.surface;
                        const [u0, u1, v0, v1] = s.domain;
                        const inv = world.clone().invert();
                        for (const x of range(5)) for (const y of range(5)) {
                            const q = s.at(u0 + x * (u1 - u0), v0 + y * (v1 - v0)).applyMatrix4(inv);
                            expect(distanceToSurface(c.chart.at, c.chart.domain, q), `${c.name}: written surface off the kernel's`).toBeLessThanOrEqual(tol);
                        }
                    }
                }
            }
        }, 120_000);
    }
});

describe('every edge kind, written and read back', () => {
    for (const kind of Object.keys(EDGE_CASES) as EdgeCurve['type'][]) {
        const row = EDGE_KINDS[kind];
        it(`${kind}: ${row.exactness}`, () => {
            for (const c of EDGE_CASES[kind]()) {
                expect(c.edges.length, c.name).toBeGreaterThan(0);
                const world = c.world ?? new Matrix4();
                const r = write(c.mesh, world);
                const reader = new StepReader(r.text);
                const size = sizeOf(c.mesh, world);
                const tol = c.want === 'exact' ? EXACT * size : r.summary.tolerance * (1 + 1e-6);
                expect(r.summary.edges.sampled, c.name).toBe(0);
                const written = reader.edges();
                const geom = new BrepGeometry(c.mesh, world, r.summary.tolerance);
                for (const he of c.edges) {
                    expect(he.curve.type, c.name).toBe(kind);
                    expect(geom.edge(he).kind, c.name).toBe(c.want === 'fitted' ? 'fitted' : 'exact');
                    const kernel = (t: number) => sampleHalfEdgeAtParameters(he, [t])[0].applyMatrix4(world);
                    const ends = [kernel(0), kernel(1)];
                    // The EDGE_CURVE between the same two vertices that best holds the curve.
                    const samples = range(24).map(kernel);
                    const near = written.filter((w) => {
                        const d1 = w.start.distanceTo(ends[0]) + w.end.distanceTo(ends[1]);
                        const d2 = w.start.distanceTo(ends[1]) + w.end.distanceTo(ends[0]);
                        return Math.min(d1, d2) <= 1e-9 * size;
                    });
                    expect(near.length, c.name).toBeGreaterThan(0);
                    const scored = near.map((w) => ({ w, error: Math.max(...samples.map((p) => distanceToCurve(w.curve.at, w.curve.domain, p))) }));
                    scored.sort((a, b) => a.error - b.error);
                    const { w, error } = scored[0];
                    if (c.entity) expect(w.curve.type, c.name).toBe(c.entity);
                    expect(error, `${c.name}: kernel curve off the written one`).toBeLessThanOrEqual(tol);
                    if (w.curve.bounded) {
                        // Its ends are the edge's vertices, and every point of it is on the kernel's curve.
                        expect(w.curve.at(w.curve.domain[0]).distanceTo(w.start), c.name).toBeLessThanOrEqual(tol);
                        expect(w.curve.at(w.curve.domain[1]).distanceTo(w.end), c.name).toBeLessThanOrEqual(tol);
                        for (const t of range(24, ...w.curve.domain)) {
                            expect(distanceToCurve(kernel, [0, 1], w.curve.at(t)), `${c.name}: written curve off the kernel's`).toBeLessThanOrEqual(tol);
                        }
                    } else if (w.curve.type !== 'LINE') {
                        // A conic: from the start vertex, the curve's own direction reaches the edge's middle before its end.
                        const param = (p: Vector3) => {
                            let best = 0, d = Infinity;
                            for (const t of range(4096, 0, 2 * Math.PI)) { const e = w.curve.at(t).distanceToSquared(p); if (e < d) { d = e; best = t; } }
                            return best;
                        };
                        const ts = param(w.start);
                        const turn = (t: number) => ((t - ts) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
                        // (A full ring starts and ends at one vertex: its turn is the loop's, which the oracle reads.)
                        if (w.start.distanceTo(w.end) > 1e-9 * size) {
                            const mid = turn(param(kernel(0.5)));
                            const end = turn(param(w.end));
                            expect(mid < end, `${c.name}: ${w.curve.type} runs the wrong way`).toBe(true);
                        }
                    }
                }
            }
        }, 120_000);
    }
});
