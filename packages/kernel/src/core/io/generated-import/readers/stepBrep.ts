/**
 * ADR-131 D2 — one STEP B-rep body as the shell assembly's input
 * (`brepShell.ts`'s `ShellInput`), the same the `.3dm` import builds from
 * a Rhino Brep, then assembled: the seam cut, the poles, the shared edge
 * curves and the trims' check against the edges are that code's.
 *
 * - **Topology as given.** Each `VERTEX_POINT` a vertex, each
 *   `EDGE_CURVE` an edge from its start to its end, each face's loops its
 *   `ORIENTED_EDGE`s: faces share an edge by naming it, so nothing is
 *   sewn by distance.
 * - **Edges exactly.** A line is straight; a circle or ellipse is its
 *   rational quadratic arc from the start vertex to the end; a B-spline
 *   (any degree to 11) is its run between them.
 * - **Faces.** A `PLANE` face is flat. A face on a cylinder, cone,
 *   sphere or torus (S2) is its NURBS form over the face's extent
 *   (`stepSurface.ts`); its trims are its edges carried into the form's
 *   `(u, v)` through the surface's own inverse (D5, "no pcurve"): a trim
 *   along a parameter line is that line, exactly; any other is fitted as
 *   cubic pieces until the surface's image of each lies within the fit
 *   tolerance of the edge, which the assembly measures again. A face whose
 *   trims are the sides of its extent and that has no pole is untrimmed.
 *   Where two trims meet at a pole (a sphere's, a cone's apex), a singular
 *   trim runs along it.
 * - **S3.** A face on a B-spline surface (degree to 11, rational,
 *   periodic), or on a surface of extrusion or revolution of a B-spline
 *   (its exact NURBS form, the revolution's angle mapped to its arcs), keeps
 *   that surface; a flat one is a plane. Its trims are the edges' pcurves
 *   on it where the file gives them (a seam's two told apart by the side
 *   the face lies on), checked against the 3D edge and carried from the
 *   edge instead where a writer's pcurve strays; else the edges themselves,
 *   inverted onto the surface. A face bounded by a `VERTEX_LOOP` on a
 *   surface closed round with a pole at each end is the whole surface.
 * - **No seam edge.** Many writers leave a revolved face's seam unsaid:
 *   a band bounded by two whole circles (their vertices anywhere round the
 *   axis, or joined by a seam that twists round it), a cone's point as its
 *   circle and a `VERTEX_LOOP` at the apex or as its circle alone, a
 *   sphere's cap as its rim. Each is read as the seamed face a seamed
 *   file gives: a free circle vertex moved round to one angle, the seam
 *   made along the meridian, the face one loop.
 *
 * Anything else stops the body with a {@link StepUnsupported} naming it.
 * @internal
 */
import {
    bezierPoint, nurbsCurveBeziers, nurbsCurveDomain, nurbsCurvePieces, nurbsCurvePoint, nurbsDomain, nurbsSurfacePoint,
    nurbsSurfaceProblem, toClampedBicubic, toClampedExact, transposeNurbsSurface, MAX_IMPORT_DEGREE,
    joinPieces, type ImportBezierN, type ImportNurbsCurve,
} from '../importNurbs';
import type { ImportNurbsSurface, ImportShell, ImportShellArc, ImportShellRevolution, Vec3 } from '../ImportIR';
import { bool, listOf, refId, type StepEntity, type StepValue } from '../../StepFile';
import { assembleShell, type ShellEdgeCurve, type ShellFaceInput, type ShellTrim } from './brepShell';
import { poleSides } from './brepShellTrims';
import type { TrimChain } from './rhino3dmTrims';
import { pointsDiagonal, StepUnsupported, vec, type StepGeometry } from './stepGeometry';
import { facetShell } from './shellFacets';
import { fitUvChain } from './stepUvFit';
import { CONIC_EDGE_TYPES, conicEdge, reverseCurve } from './stepEdgeConics';
import { bandSeamPair, meridianClear } from './stepBandSeam';
import { canSplitRingAt, ringAngleAt, ringFrom, ringPoint, splitRingAt, splitRingTrims } from './stepRingSplit';
import { cutHoledTorus } from './stepHoledTorus'; import { wholeSphereFace } from './stepWholeSphere';
import { area2, flatOuterLoop } from './stepFlatLoops';
import { isoOf, loopTurn, orderElbowBand, seamRuns, thetaBulge, thetaRange, unwrapTheta } from './stepThetaSpan';
import { keptOffsetNurbs, netSize, offsetBase } from './stepOffsetSurface'; import { bendTurn, revolutionNet } from './stepRevolution'; import { NO_HAIRS, type StepHairs } from './stepHairEdges';
import { chainEnd, chainOffEdge, chainStart, flatNormal, invertOn, offSurface, paramNearest, reverseChain, reverseLoop, seamOtherSide, spanPoints, straight, trimSteps, wrapInto } from './stepTrimChains';
import { arcAngle, arcOf, arcParam, conicArc, revolvedSurface, RevolvedSurface, sphereAroundPoint, sphereAwayFromPoles, sphereOffThroughPoles } from './stepSurface';
import { ANGULAR_RESOLUTION, PARAM_RESOLUTION, RESOLUTION_REL, UNIT_ZERO } from '../../../math/tolerances/basis';
import { TOLERANCE_CAP_REL } from '../../../math/tolerances/halfEdge';
import { tallyCylinderCone } from './stepCylinderCensus'; import { analyticOf, railsOf } from './stepTrimmedRail'; import { developableRailsOf } from './stepDevelopableRail';
import {
    STEP_CAP_POLE_REL, STEP_FIT_REL, STEP_OFFSET_AIM_REL, STEP_OFFSET_FIT_REL, STEP_TRIM_AIM_REL, STEP_SEAM_BISECTIONS, STEP_CLOSURE_NET_REL, STEP_TRIM_SAMPLES,
    STEP_UV_GAP_REL, STEP_VERTEX_ON_CURVE_FLOOR, STEP_VERTEX_ON_CURVE_UNCERTAINTIES, STEP_OFF_SURFACE_FIT,
    STEP_FACETED_CAP_REL,
} from '../../../math/tolerances/io';
import { say, sentences } from '../../../messages/say'; import * as libm from '../../../math/fdlibm';

const TWO_PI = 2 * Math.PI;
/** How far, as a fraction of its extent, a face's NURBS form reaches past the samples of a trim off the parameter lines. */
const EXTENT_PAD = 1 / 8;
const dist = (a: readonly number[], b: readonly number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]); // eslint-disable-line no-restricted-syntax -- file at its size entry; hypot2/hypot3 once it is split
/** `x` into (−π, π]. */
/** An arc about its normal turned over: the same points in the same order, about the opposite normal. */
const turnedOver = (a: ImportShellArc): ImportShellArc => ({ ...a, normal: vec.mul(a.normal, -1), startAngle: -a.startAngle, sweepAngle: -a.sweepAngle });
const wrapPi = (x: number) => x - TWO_PI * Math.ceil((x - Math.PI) / TWO_PI);

/**
 * The surface as the shell assembly holds it: clamped bicubic, the same
 * parameters. Raising the degree leaves a pole's row of controls one point
 * only within rounding: it is put back on one point exactly.
 */
function bicubic(s: ImportNurbsSurface, poleTol: number): ImportNurbsSurface {
    const out = toClampedBicubic(s);
    if (!out) throw new StepUnsupported('surface', sentences(say('step-why.not-bicubic-able-nurbs')));
    for (const j of [0, out.countV - 1]) {
        const c = out.controls[j];
        let one = true;
        for (let i = 1; i < out.countU && one; i++) one = dist(out.controls[i * out.countV + j], c) <= poleTol;
        if (one) for (let i = 1; i < out.countU; i++) out.controls[i * out.countV + j] = c;
    }
    return out;
}

/** One sample of a trim: its point, its surface parameters (θ unwrapped), and whether it is at a pole. */
interface Sample { p: Vec3; theta: number; m: number; pole: boolean }

/** A face's loop in the surface's `(u, v)` sense (counter-clockwise, outer and inner alike, the face on the left). */
interface UvLoop { trims: ShellTrim[]; samples: Sample[][] }

/**
 * A surface's own parameters to its NURBS form's and back, each parameter
 * mapped alone (a revolution's angle to its arcs' parameter), and its own
 * domain.
 */
interface FormMap { to(x: readonly number[]): [number, number]; from(x: readonly number[]): [number, number]; domain: [number, number, number, number] }

/** A face on a B-spline surface (S3): the surface as the file gives it, its loops in the surface's `(u, v)` sense. */
interface SplineFace {
    surfaceIds: number[]; type: string; raw: ImportNurbsSurface; reversed: boolean; loops: { outer: boolean; trims: ShellTrim[] }[];
    /** The face is the whole surface, bounded by a `VERTEX_LOOP`. */
    whole?: boolean;
    /** The map from the surface's own parameters (its pcurves') to `raw`'s, when they differ. */
    form?: FormMap;
}

/** A curved face's ShellFaceInput, built once the loops are in `(θ, m)`. */
interface CurvedFace {
    surface: RevolvedSurface; reversed: boolean; loops: UvLoop[];
    /** A cap given as its rim alone, to be seamed to its point ({@link StepBrep.capPlan}): the rim as the face runs it. */
    cap?: { rim: ShellTrim[]; apex: number | null; mPole: number; up: boolean };
}

/**
 * One STEP B-rep body's shell input, face by face, then assembled.
 * @internal
 */
export class StepBrep {
    readonly vertices: Vec3[] = [];
    private readonly vertexOf = new Map<number, number>();
    private readonly edges: ShellEdgeCurve[] = [];
    private readonly edgeEnds: [number, number][] = [];
    private readonly edgeOf = new Map<number, number>();
    private readonly faces: ShellFaceInput[] = [];
    /** The source the file gives a face, by the index its face takes in {@link faces}. */
    private readonly sourceAt = new Map<number, NonNullable<ShellFaceInput['source']>>();
    /** The file's reference of each face read, by the index its faces take in {@link faces}: what an error in {@link shell} names. */
    private readonly refAt = new Map<number, number>();
    private readonly curved: { index: number; face: CurvedFace }[] = [];
    private readonly splines: { index: number; face: SplineFace }[] = [];
    /** Each edge's `EDGE_CURVE` (for its pcurves) and whether it runs with its curve; none for a seam made here. */
    private readonly edgeSource: ({ entity: StepEntity; sameSense: boolean } | null)[] = [];
    /** The flat faces, by index. */
    private readonly flat = new Set<number>();
    /** Cylinder and cone walls that may come in as ruled faces (ADR-131 D4): their loop as the face runs it. */
    private readonly ruledCandidates: { index: number; surface: RevolvedSurface; trims: ShellTrim[] }[] = [];
    /** How far a vertex lies from its edges' curves, at most. */
    private onTol = 0;
    /** The entity of the curve {@link onTol} was measured on. */
    private onWorst = '';
    /** How far its vertices lie from each edge's curve, by the edge's index (none for an edge made here): {@link onTol} for one edge. */
    private readonly edgeOnTol: number[] = [];
    /** {@link onTol} of the edge being read. */
    private edgeOn = 0;
    /** How far the edges of curved faces lie off their surfaces, at most ({@link measureOffSurface}). */
    private offTol = 0;
    private readonly sideTrims = new Map<ShellFaceInput['loops'], TrimChain[][]>();
    planar = 0;
    curvedFaces = 0;
    /** Of the curved faces, those that came in as the kernel's own ruled faces (ADR-131 D4). */
    ruledFaces = 0;
    /** Of the curved faces, the cone points that came in as the kernel's cone tips (ADR-131 D4). */
    coneTips = 0;
    /** ADR-134 S0: cylinder and cone faces by what each became ({@link tallyCylinderCone}). */
    readonly cylinderCone: Record<string, number> = {};
    /** Shells said to be a whole sphere or torus, built as the kernel's revolved solid (ADR-131 D4). */
    revolvedShells = 0;
    /** Seam edges let go ({@link untwistSeams}): on no face. */
    private readonly dropped = new Set<number>();
    private sphere: RevolvedSurface | null = null;
    /** The body's one face, a whole ring torus given by a `VERTEX_LOOP` alone, before it is cut into cells. */
    private loneTorus: RevolvedSurface | null = null;

    private readonly g: StepGeometry;
    private readonly tol: number;
    private readonly radiansPer: number;
    /** A body the caps refuse read with every gap as measured, for its fallback facets alone (`readStep`). */
    private readonly lenient: boolean;
    private readonly bodySize: number;
    /** The body's hair edges and its faces between two straight edges that are one (`hairsOf`): set before the faces are read. */
    hairs: StepHairs = NO_HAIRS;
    constructor(g: StepGeometry, tol: number, radiansPer: number, lenient = false, bodySize = 0) {
        this.g = g;
        this.tol = tol;
        this.radiansPer = radiansPer;
        this.lenient = lenient;
        this.bodySize = bodySize;
    }

    get faceCount(): number { return this.faces.length; }

    private vertex(v0: StepValue | undefined): number {
        const id = refId(v0) === null ? null : this.hairs.vertices.get(refId(v0)!) ?? refId(v0), v: StepValue | undefined = id === null ? v0 : { k: 'ref', id };
        const hit = id !== null ? this.vertexOf.get(id) : undefined;
        if (hit !== undefined) return hit;
        const e = this.g.entity(v, 'VERTEX_POINT');
        if (e.type !== 'VERTEX_POINT') throw new StepUnsupported(e.type, sentences(say('step-why.expected-vertex-point')));
        const k = this.vertices.push(this.g.point(e.args[1])) - 1;
        this.vertexOf.set(e.id, k);
        return k;
    }

    /** The curve's own entity, through `SURFACE_CURVE`, `SEAM_CURVE`, `INTERSECTION_CURVE` and `TRIMMED_CURVE`. */
    private basisCurve(v: StepValue | undefined): StepEntity {
        let e = this.g.entity(v, 'curve');
        for (let i = 0; i < 4 && ['SURFACE_CURVE', 'SEAM_CURVE', 'INTERSECTION_CURVE', 'TRIMMED_CURVE'].includes(e.type); i++) e = this.g.entity(e.args[1], 'curve');
        return e;
    }

    /**
     * A vertex must lie on its edge's curve: within the file's uncertainty
     * (and a floor for a file that states none), or within ADR-126's
     * tolerance cap of the body ({@link TOLERANCE_CAP_REL} of its
     * diagonal), where the gap is the edge's tolerance (D2). Checked once
     * the body's vertices are all read ({@link checkOnCurve}): a writer may
     * state an uncertainty far below its own modeling resolution (Onshape
     * states 1e-17 m), which is no measure of where its points are.
     */
    private onCurve(type: string, d: number): void {
        if (d > this.onTol) { this.onTol = d; this.onWorst = type; }
        if (d > this.edgeOn) this.edgeOn = d;
    }

    private checkOnCurve(): void {
        const allowed = Math.max(this.tol * STEP_VERTEX_ON_CURVE_UNCERTAINTIES, STEP_VERTEX_ON_CURVE_FLOOR, TOLERANCE_CAP_REL * this.size());
        if (this.onTol > (this.lenient ? Math.max(allowed, STEP_FACETED_CAP_REL * this.size()) : allowed)) throw new StepUnsupported(this.onWorst, sentences(say('step-why.vertex-off-curve', { distance: this.onTol })));
    }

    /** An `EDGE_CURVE` as an edge from its start vertex to its end. */
    private edge(e: StepEntity): number {
        const hit = this.edgeOf.get(e.id);
        if (hit !== undefined) return hit;
        if (e.type !== 'EDGE_CURVE') throw new StepUnsupported(e.type, sentences(say('step-why.expected-edge-curve')));
        this.edgeOn = 0;
        const a = this.vertex(e.args[1]), b = this.vertex(e.args[2]);
        const pa = this.vertices[a], pb = this.vertices[b];
        const sameSense = bool(e.args[4]);
        const basis = this.basisCurve(e.args[3]);
        let curve: ShellEdgeCurve;
        if (basis.type === 'LINE' || (basis.type === 'POLYLINE' && listOf(basis.args[1]).length === 2)) {
            if (a === b) throw new StepUnsupported(basis.type, sentences(say('step-why.straight-edge-closes-itself')));
            if (basis.type === 'LINE') {
                // The vertices on the line.
                const o = this.g.point(basis.args[1]);
                const vect = this.g.entity(basis.args[2], 'VECTOR');
                const dir = this.g.direction(vect.args[1]);
                for (const p of [pa, pb]) { const d = vec.sub(p, o); this.onCurve(basis.type, Math.hypot(...vec.sub(d, vec.mul(dir, vec.dot(d, dir))))); }
            }
            curve = { domain: [0, 1], pointAt: (t) => vec.add(pa, vec.mul(vec.sub(pb, pa), t)), isLinear: () => true };
        } else if (CONIC_EDGE_TYPES.includes(basis.type)) {
            // A conic (or a line or circle offset in its plane), exactly, from `a` to `b` (ADR-131 D4, S5).
            const run = conicEdge(this.g, basis, pa, pb, a === b, sameSense, this.tol, (d) => this.onCurve(basis.type, d));
            curve = run ? this.curveOf(run.nurbs) : { domain: [0, 1], pointAt: (t) => vec.add(pa, vec.mul(vec.sub(pb, pa), t)), isLinear: () => true };
            // A circle or an ellipse is also kept as an arc: a ruled face's rail, or between flat faces. A whole one is
            // held turning positively, the same points in the same order: the shell builder stores that walk (`BrepShellBuilder`).
            if (run?.arc) curve.arc = a === b && !sameSense ? turnedOver(run.arc) : run.arc;
        } else {
            const { nurbs: c, type } = this.g.curve({ k: 'ref', id: basis.id });
            if (!c) throw new StepUnsupported(type, sentences(say('step-why.curve-type-not-read')));
            if (c.degree > MAX_IMPORT_DEGREE) throw new StepUnsupported(type, sentences(say('step-why.degree-above', { degree: c.degree, max: MAX_IMPORT_DEGREE })));
            const [c0, c1] = nurbsCurveDomain(c);
            if (!(c1 > c0) && a !== b) {
                // A curve of no domain (all its knots one, ABC 00066680): a point, and the edge a straight hair to it.
                for (const p of [pa, pb]) this.onCurve(type, dist(c.controls[0], p));
                curve = { domain: [0, 1], pointAt: (t) => vec.add(pa, vec.mul(vec.sub(pb, pa), t)), isLinear: () => true };
            } else {
                curve = this.curveOf(this.run(c, type, sameSense ? pa : pb, sameSense ? pb : pa, a === b, sameSense));
                const n = curve.nurbs!;
                this.onCurve(type, Math.max(dist(nurbsCurvePoint(n, curve.domain[0]), pa), dist(nurbsCurvePoint(n, curve.domain[1]), pb)));
            }
        }
        const k = this.edges.push(curve) - 1;
        this.edgeEnds.push([a, b]);
        this.edgeSource[k] = { entity: e, sameSense };
        this.edgeOnTol[k] = this.edgeOn;
        this.edgeOf.set(e.id, k);
        return k;
    }

    private curveOf(n: ImportNurbsCurve): ShellEdgeCurve {
        return { domain: nurbsCurveDomain(n), pointAt: (t) => nurbsCurvePoint(n, t), isLinear: () => false, nurbs: n };
    }

    /** The parameter on `c` nearest `p`. */
    private paramOn(c: ImportNurbsCurve, p: Vec3): number {
        return paramNearest(c, (x) => dist(x, p));
    }

    /** A B-spline's run from `p` to `q` along it (past its seam if it closes), as one NURBS, in the edge's direction. */
    private run(c: ImportNurbsCurve, type: string, p: Vec3, q: Vec3, ring: boolean, sameSense: boolean): ImportNurbsCurve {
        const [d0, d1] = nurbsCurveDomain(c);
        const period = d1 - d0;
        // A ring's curve closes where its one vertex is: both its ends that vertex's distance off it (ABC 00075507: 7.7e-6 apart).
        const closed = ring || dist(nurbsCurvePoint(c, d0), nurbsCurvePoint(c, d1)) <= Math.max(this.tol, STEP_VERTEX_ON_CURVE_FLOOR);
        if (ring) this.onCurve(type, Math.max(dist(nurbsCurvePoint(c, d0), p), dist(nurbsCurvePoint(c, d1), p)));
        let ta = this.paramOn(c, p), tb = this.paramOn(c, q);
        if (closed) {
            if (Math.abs(ta - d1) < UNIT_ZERO * period) ta = d0;
            if (tb <= ta + UNIT_ZERO * period) tb += period;
        } else if (tb <= ta) {
            throw new StepUnsupported(type, sentences(say('step-why.edge-running-against-open-curve')));
        }
        const runs: [number, number][] = tb > d1 + UNIT_ZERO * period ? [[ta, d1], [d0, tb - period]] : [[ta, Math.min(tb, d1)]];
        const pieces: ImportBezierN[] = [];
        for (const [s, t] of runs) {
            if (t - s <= UNIT_ZERO * period) continue;
            const z = nurbsCurvePieces(c, s, t);
            if (!z) throw new StepUnsupported(type, sentences(say('step-why.not-valid-nurbs-curve')));
            pieces.push(...z);
        }
        if (!pieces.length) throw new StepUnsupported(type, sentences(say('step-why.edge-no-length')));
        const joined = joinPieces(pieces);
        return sameSense ? joined : reverseCurve(joined);
    }

    /** A bound's loop as trims, in the loop's own running direction (the bound's orientation applied). */
    private loop(bound: StepEntity): ShellTrim[] {
        const loopEntity = this.g.entity(bound.args[1], 'loop');
        if (loopEntity.type !== 'EDGE_LOOP') throw new StepUnsupported(loopEntity.type, sentences(say('step-why.loop-type-not-read')));
        const trims: ShellTrim[] = [];
        for (const oe of listOf(loopEntity.args[1])) {
            const o = this.g.entity(oe, 'ORIENTED_EDGE');
            if (o.type !== 'ORIENTED_EDGE') throw new StepUnsupported(o.type, sentences(say('step-why.expected-oriented-edge')));
            const ec = this.g.entity(o.args[3], 'EDGE_CURVE'), [ha, hb] = [refId(ec.args[1]) ?? -1, refId(ec.args[2]) ?? -1].map((x) => this.hairs.vertices.get(x) ?? x);
            if (ha === hb && refId(ec.args[1]) !== refId(ec.args[2])) continue; // a hair edge: its vertices are one
            const one = this.hairs.edges.get(ec.id), edge = this.edge(one ? this.g.entity({ k: 'ref', id: one.edge }, 'EDGE_CURVE') : ec);
            const rev = !bool(o.args[4]) !== !!one?.turned;
            const [s, t] = this.edgeEnds[edge];
            trims.push({ edge, rev, sv: rev ? t : s, ev: rev ? s : t });
        }
        return bool(bound.args[2]) ? trims : reverseLoop(trims);
    }

    /**
     * A `SURFACE_OF_LINEAR_EXTRUSION` or `SURFACE_OF_REVOLUTION` of a
     * B-spline (or polyline) as its exact NURBS form, and the map from its
     * own parameters to the form's; `null` for another surface. An
     * extrusion's form spans the heights the face's loops reach (it has no
     * bound of its own); a revolution's is a whole turn, or a bend's own arc.
     */
    private sweptSurface(e: StepEntity, bounds: StepEntity[], sense: boolean, depth = 0): { raw: ImportNurbsSurface; form?: FormMap } | null {
        if (e.type === 'OFFSET_SURFACE') {
            // Its base's own form (a B-spline, a sweep or an offset, nested no deeper than a writer's), offset along the base's normal: fitted on its (u, v).
            const baseEntity = offsetBase(this.g, e, depth);
            const spline = this.g.splineSurface(baseEntity);
            const base: { raw: ImportNurbsSurface; form?: FormMap } | null = this.sweptSurface(baseEntity, bounds, sense, depth + 1) ?? (spline ? { raw: spline } : null);
            if (!base) throw new StepUnsupported(e.type, sentences(say('step-why.of-a', { entity: baseEntity.parts ? 'B_SPLINE_SURFACE' : baseEntity.type })));
            const tol = STEP_OFFSET_FIT_REL * netSize(base.raw), aim = baseEntity.type === 'SURFACE_OF_LINEAR_EXTRUSION' ? STEP_OFFSET_AIM_REL * netSize(base.raw) : tol;
            const { surface, error } = keptOffsetNurbs(this.g, e.id, base.raw, this.g.num(e.args[2]) * this.g.scale, tol, aim);
            if (!(error <= tol)) throw new StepUnsupported(e.type, sentences(say('step-why.not-fitted', { tolerance: tol, error })));
            return { raw: surface, form: base.form };
        }
        if (e.type !== 'SURFACE_OF_LINEAR_EXTRUSION' && e.type !== 'SURFACE_OF_REVOLUTION') return null;
        const { nurbs: c, type } = this.g.curve(e.args[1]);
        // A circle or ellipse is held as its rational quadratic, four quarters from its x axis; its parameter in the
        // face's curves is the (eccentric) angle, mapped onto the quarters' (as a revolution's angle is).
        const conic = type === 'CIRCLE' || type === 'ELLIPSE';
        if (!c || (type !== 'B_SPLINE_CURVE' && type !== 'POLYLINE' && !(conic && e.type === 'SURFACE_OF_LINEAR_EXTRUSION'))) throw new StepUnsupported(e.type, sentences(say('step-why.of-a', { entity: type })));
        if (c.degree > MAX_IMPORT_DEGREE) throw new StepUnsupported(e.type, sentences(say('step-why.curve-degree-above', { degree: c.degree, max: MAX_IMPORT_DEGREE })));
        const n = c.controls.length;
        if (e.type === 'SURFACE_OF_LINEAR_EXTRUSION') {
            // σ(u, v) = C(u) + v·V.
            const vect = this.g.entity(e.args[2], 'VECTOR');
            const V = vec.mul(this.g.direction(vect.args[1]), this.g.num(vect.args[2]) * this.g.scale);
            const vv = vec.dot(V, V);
            if (!(vv > 0)) throw new StepUnsupported(e.type, sentences(say('step-why.no-direction')));
            const along = (p: Vec3) => vec.dot(p, V) / vv;
            const pts = bounds.flatMap((b) => this.loopPoints(this.loop(b))).map(along);
            const cs = c.controls.map(along);
            const pad = (Math.max(...pts) - Math.min(...pts)) * EXTENT_PAD;
            const vLo = Math.min(...pts) - Math.max(...cs) - pad, vHi = Math.max(...pts) - Math.min(...cs) + pad;
            const controls: Vec3[] = [], weights: number[] = [];
            for (let i = 0; i < n; i++) for (const v of [vLo, vHi]) { controls.push(vec.add(c.controls[i], vec.mul(V, v))); weights.push(c.weights[i]); }
            const raw: ImportNurbsSurface = { degreeU: c.degree, degreeV: 1, countU: n, countV: 2, controls, weights, knotsU: [...c.knots], knotsV: [vLo, vLo, vHi, vHi] };
            if (!conic) return { raw };
            const arc = arcOf(0, TWO_PI), k = this.radiansPer;
            return { raw, form: { to: (x) => [arcParam(arc, x[0] * k), x[1]], from: (x) => [arcAngle(arc, x[0]) / k, x[1]], domain: [0, TWO_PI / k, vLo, vHi] } };
        }
        // σ(u, v) = C(v) turned by u about the axis.
        const ax = this.g.entity(e.args[2], 'AXIS1_PLACEMENT');
        const o = this.g.point(ax.args[1]);
        const z: Vec3 = ax.args[2]?.k === 'ref' ? this.g.direction(ax.args[2]) : [0, 0, 1];
        // A pipe bend with no pcurve takes the arc its two end rings bound: a whole turn would be closed both ways.
        const runs = bounds.filter((b) => this.g.entity(b.args[1], 'loop').type === 'EDGE_LOOP').map((b) => this.loop(b));
        const given = runs.flat().some((t) => { const src = this.edgeSource[t.edge]; return !!src && this.pcurves(src.entity, [e.id]).length > 0; });
        const bend = given ? null : bendTurn(c, o, z, runs.map((l) => this.loopPoints(l)), sense);
        const pad = bend ? Math.min((bend[1] - bend[0]) * EXTENT_PAD, (TWO_PI - (bend[1] - bend[0])) / 4) : 0;
        const arc = bend ? arcOf(bend[0] - pad, bend[1] - bend[0] + 2 * pad) : arcOf(0, TWO_PI), k = this.radiansPer;
        return {
            raw: revolutionNet(c, o, z, arc),
            form: {
                to: (x) => [arcParam(arc, x[0] * k), x[1]],
                from: (x) => [arcAngle(arc, x[0]) / k, x[1]],
                domain: [arc.a0 / k, (arc.a0 + arc.span) / k, ...nurbsCurveDomain(c)],
            },
        };
    }

    /** Points along a loop, to tell a flat face's outer loop and an extrusion's extent. */
    private loopPoints(trims: ShellTrim[]): Vec3[] {
        const pts: Vec3[] = [];
        for (const t of trims) {
            const c = this.edges[t.edge], [t0, t1] = c.domain;
            const n = c.isLinear() ? 1 : 8;
            for (let i = 0; i < n; i++) {
                const f = i / n;
                pts.push(c.pointAt(t.rev ? t1 - (t1 - t0) * f : t0 + (t1 - t0) * f) as Vec3);
            }
        }
        return pts;
    }

    /** A face of the shell, turned over when `turned` (a face of a void's shell given reversed); with the source the file gives it, when it adds one. */
    face(v: StepValue | undefined, turned = false): void {
        const at = this.faces.length;
        this.readFace(v, turned);
        const e = this.g.file.get(refId(v) ?? -1), id = e?.type === 'ORIENTED_FACE' ? refId(e.args[2]) : e?.id;
        const source = id === undefined || id === null ? undefined : this.g.faceSources.get(id);
        if (source && this.faces.length === at + 1) this.sourceAt.set(at, source);
        const r = refId(v);
        if (r !== null) for (let i = at; i < this.faces.length; i++) this.refAt.set(i, r);
    }

    /** `fit` for the face at `index`; an error it throws names that face (`readBrepLeavingOut` leaves it out). */
    private named<T>(index: number, fit: () => T): T {
        try { return fit(); } catch (err) {
            if (err instanceof StepUnsupported && err.face === undefined) err.face = this.refAt.get(index);
            throw err;
        }
    }

    private readFace(v: StepValue | undefined, turned: boolean): void {
        let f = this.g.entity(v, 'face');
        let flip = turned;
        if (f.type === 'ORIENTED_FACE') {
            flip = turned !== !bool(f.args[3]);
            f = this.g.entity(f.args[2], 'face');
        }
        if (f.type !== 'FACE_SURFACE' && f.type !== 'ADVANCED_FACE') throw new StepUnsupported(f.type, sentences(say('step-why.face-type-not-read')));
        const sense = bool(f.args[3]) !== flip;
        const surface = this.g.entity(f.args[2], 'surface');
        const bounds = listOf(f.args[1]).map((b) => this.g.entity(b, 'bound'));
        if (bounds.length === 0) throw new StepUnsupported(f.type, sentences(say('step-why.face-no-loop')));
        let vertexLoops = bounds.filter((b) => this.g.entity(b.args[1], 'loop').type === 'VERTEX_LOOP');
        let revolved = surface.type === 'PLANE' ? null : revolvedSurface(this.g, surface, this.radiansPer);
        // A B-spline surface (S3), bare or as a RECTANGULAR_TRIMMED_SURFACE of one (the face's loops bound it).
        const basis = surface.type === 'RECTANGULAR_TRIMMED_SURFACE' ? this.g.entity(surface.args[1], 'surface') : surface;
        const swept = revolved ? null : this.sweptSurface(basis, bounds, bool(f.args[3]));
        const raw = revolved ? null : swept?.raw ?? this.g.splineSurface(basis);
        const splineType = basis.parts ? 'B_SPLINE_SURFACE' : basis.type;
        // A cone's point or a sphere's cap: its rim's loop, and its apex or pole as a VERTEX_LOOP or not given at all.
        const tip = (revolved?.type === 'CONICAL_SURFACE' || revolved?.type === 'SPHERICAL_SURFACE') && bounds.length - vertexLoops.length === 1 && vertexLoops.length <= 1;
        // A VERTEX_LOOP beside edge loops that is not a cone's apex or a sphere's pole bounds nothing: a point the
        // writer marks where a closed face's seams would cross (on a band with no seam edge). It is left out, the
        // face read from its edge loops.
        if (vertexLoops.length && !tip && bounds.length > vertexLoops.length) {
            const kept = new Set(vertexLoops);
            bounds.splice(0, bounds.length, ...bounds.filter((b) => !kept.has(b)));
            vertexLoops = [];
        }
        if (vertexLoops.length && !tip) {
            if (revolved?.type === 'SPHERICAL_SURFACE' && bounds.length === 1) { this.wholeSphere(revolved, !sense); return; }
            const md = revolved?.meridian;
            if (revolved?.type === 'TOROIDAL_SURFACE' && bounds.length === 1 && md?.kind === 'circle' && md.rc > md.a) {
                // The whole of a ring torus: cut into cells once every face is read (`stepHoledTorus.ts`).
                this.curved.push({ index: this.faces.length, face: { surface: revolved, reversed: !sense, loops: [] } });
                this.faces.push({ reversed: !sense, loops: [] });
                this.curvedFaces++;
                return;
            }
            if (raw && bounds.length === 1) {
                // The whole of a surface closed round with a pole at each end (a sphere's NURBS form): its seam and poles are made in the curved pass.
                this.splines.push({ index: this.faces.length, face: { surfaceIds: [surface.id, basis.id], type: splineType, raw, reversed: !sense, loops: [], whole: true, form: swept?.form } });
                this.faces.push({ reversed: !sense, loops: [] });
                this.curvedFaces++;
                return;
            }
            throw new StepUnsupported('VERTEX_LOOP', sentences(say('step-why.vertex-loop-on', { entity: raw ? splineType : surface.type })));
        }
        // Loops as the face runs them (counter-clockwise about its normal), outer marked where the file marks it.
        const loops = bounds.filter((b) => !vertexLoops.includes(b)).map((b) => ({ outer: b.type === 'FACE_OUTER_BOUND', trims: this.loop(b) }))
            .map((l) => (flip ? { ...l, trims: reverseLoop(l.trims) } : l));
        let cap: CurvedFace['cap'];
        if (tip && revolved) {
            const apexLoop = vertexLoops[0];
            // A sphere's cap round any axis: the sphere taken about the rim's own (the same surface, its normal still outward).
            const apex = apexLoop ? this.vertex(this.g.entity(apexLoop.args[1], 'loop').args[1]) : null;
            const rimArc = this.edges[loops[0].trims[0].edge].arc;
            let about = revolved;
            if (revolved.type === 'SPHERICAL_SURFACE' && rimArc) {
                const d = vec.sub(rimArc.center, revolved.frame.o);
                if (Math.hypot(...vec.cross(d, rimArc.normal)) <= this.fitTol()) {
                    const z = vec.unit(rimArc.normal), x = vec.unit(rimArc.refAxis);
                    about = new RevolvedSurface(revolved.type, { o: revolved.frame.o, x, y: vec.cross(z, x), z }, revolved.meridian);
                }
            }
            const aboutRim = about !== revolved ? this.capPlan(about, loops[0].trims, sense, apex) : null;
            cap = aboutRim ?? this.capPlan(revolved, loops[0].trims, sense, apex) ?? undefined;
            if (aboutRim) revolved = about;
            // A sphere's point marked inside a rim that is not a circle round it (a dome cut by another surface): the
            // sphere taken about an axis square to the point, which then lies on the equator clear of the poles and
            // the seam, and the point left out. The rim must stay within a quarter turn of it.
            const around = !cap && apex !== null && revolved.type === 'SPHERICAL_SURFACE' ? sphereAroundPoint(revolved, this.vertices[apex], loops[0].trims.flatMap((t) => this.samples(t, revolved!)).map((q) => q.p), this.measuredTol()) : null;
            if (around) { revolved = around; vertexLoops = []; }
            else if (!cap && apexLoop) throw new StepUnsupported('VERTEX_LOOP', sentences(say('step-why.vertex-loop-not-apex', { entity: revolved.type })));
        }
        // A flat one is a plane: the face is flat, as a PLANE's is.
        const flat = raw ? flatNormal(raw, this.poleTol()) : null;
        if (surface.type === 'PLANE' || flat) {
            const n = vec.mul(flat ?? this.g.frame(surface.args[1]).z, sense ? 1 : -1);
            const pts = loops.map((l) => this.loopPoints(l.trims));
            const outer = flatOuterLoop(loops.map((l) => l.outer), pts.map((p) => area2(p, n)));
            // A whole circle that is a hole of the face turns positively about the face's normal, as the kernel's holes do (ADR-026 4c-0).
            loops.forEach((l, k) => {
                if (k === outer) return;
                for (const t of l.trims) {
                    const c = this.edges[t.edge];
                    if (c.arc && this.edgeEnds[t.edge][0] === this.edgeEnds[t.edge][1] && vec.dot(c.arc.normal, n) < 0) c.arc = { ...turnedOver(c.arc), sweepAngle: TWO_PI };
                }
            });
            this.flat.add(this.faces.length);
            this.faces.push({ reversed: false, loops: loops.map((l, k) => ({ outer: k === outer, trims: l.trims })) });
            this.planar++;
            return;
        }
        if (raw) {
            const type = splineType;
            const inUv = loops.map((l) => ({ outer: l.outer, trims: sense ? l.trims : reverseLoop(l.trims) }));
            this.splines.push({ index: this.faces.length, face: { surfaceIds: [surface.id, basis.id], type, raw, reversed: !sense, loops: inUv, form: swept?.form } });
            this.faces.push({ reversed: !sense, loops: [] }); // filled in by the curved pass
            this.curvedFaces++;
            return;
        }
        if (!revolved) {
            // A complex instance (`(BOUNDED_SURFACE() B_SPLINE_SURFACE(…) …)`) by the part that says what it is.
            const types = surface.parts?.map((p) => p.type) ?? [];
            const named = types.find((t) => t.endsWith('SURFACE_WITH_KNOTS')) ?? types.find((t) => t === 'B_SPLINE_SURFACE') ?? surface.type;
            throw new StepUnsupported(named);
        }
        // A trim through a pole partway along first: the sphere taken about an axis its trims are clear of, or end on.
        if (revolved.type === 'SPHERICAL_SURFACE' && !cap) {
            const runs = loops.flatMap((l) => l.trims).map((t) => ({ points: this.samples(t, revolved!).map((q) => q.p), arc: this.edges[t.edge].arc }));
            revolved = sphereOffThroughPoles(revolved, runs, sense, this.poleTol() + this.fitTol(), this.measuredTol());
        }
        if (revolved.type === 'SPHERICAL_SURFACE' && !cap) revolved = sphereAwayFromPoles(revolved, loops.flatMap((l) => l.trims).flatMap((t) => this.samples(t, revolved!)).map((q) => q.p), this.poleTol() + this.fitTol(), this.measuredTol());
        // In the surface's (u, v) sense: a face against its surface runs its loops the other way there.
        const uvLoops: UvLoop[] = loops.map((l) => {
            const trims = sense ? l.trims : reverseLoop(l.trims);
            return { trims, samples: trims.map((t) => this.samples(t, revolved)) };
        });
        // Any one-loop wall: one whose circle is cut in two (beside a drilled point) may be four uses once the point is reseamed.
        if ((revolved.type === 'CYLINDRICAL_SURFACE' || revolved.type === 'CONICAL_SURFACE') && loops.length === 1 && loops[0].trims.length >= 3) {
            this.ruledCandidates.push({ index: this.faces.length, surface: revolved, trims: loops[0].trims });
        }
        this.curved.push({ index: this.faces.length, face: { surface: revolved, reversed: !sense, loops: uvLoops, ...(cap ? { cap } : {}) } });
        this.faces.push({ reversed: !sense, loops: [] }); // filled in by the curved pass
        this.curvedFaces++;
    }

    /**
     * A cone's point or a sphere's cap given as its rim alone (and maybe
     * its apex or pole as a `VERTEX_LOOP`): every vertex of the rim on one
     * circle round the axis, once round. It is closed later
     * ({@link seamCap}) by a seam along a meridian to the point and back,
     * as a file that seams it has it (the cone's is ADR-131 D4's cone
     * tip). The face lies to the left of the rim in the surface's `(u, v)`
     * (`sense`: the face runs with its surface), which says which pole.
     * `null` when the rim is not such a circle, the face does not reach a
     * point that way, or the vertex given is not that point.
     */
    private capPlan(s: RevolvedSurface, rim: ShellTrim[], sense: boolean, apex: number | null): CurvedFace['cap'] | null {
        const md = s.meridian;
        if (!rim.length || (md.kind === 'line' ? md.slope === 0 : md.rc !== 0)) return null;
        const tol = this.fitTol();
        const q = rim.flatMap((t) => this.samples(t, s));
        let turn = 0;
        for (let i = 1; i < q.length; i++) turn += wrapPi(q[i].theta - q[i - 1].theta);
        // Once round the axis (a closed loop that does not wind round it turns none); toward larger m when it turns
        // positively in (u, v). A cone's rim need not be a circle of latitude (its point cut by a slanted plane):
        // each of its points on the face's side of the apex, clear of it. A sphere's is one (a cap off its frame's
        // axis is read about its rim's own, above, or as any face of the sphere).
        if (md.kind !== 'line' && q.some((x) => Math.abs(x.m - q[0].m) * s.meridianScale > tol)) return null;
        if (!(Math.abs(turn) > Math.PI)) return null;
        const up = (turn > 0) === sense;
        const mPole = md.kind === 'line' ? -md.r0 / md.slope : up ? Math.PI / 2 : -Math.PI / 2;
        // Near the pole on a sphere's own scale too: a loose body's fit tolerance can be wider than a small sphere.
        const near = md.kind === 'line' ? tol : Math.min(tol, STEP_CAP_POLE_REL * md.a);
        if (q.some((x) => (mPole > x.m) !== up || Math.abs(mPole - x.m) * s.meridianScale <= near)) return null;
        if (apex !== null && dist(this.vertices[apex], s.point(q[0].theta, mPole)) > near) return null;
        return { rim, apex, mPole, up };
    }

    /** A planned cap ({@link capPlan}) closed by its seam, from the rim's first vertex where it now is. `false` when it cannot be. */
    private seamCap(c: (typeof this.curved)[number]): boolean {
        const { face, index } = c, s = face.surface, cap = face.cap!;
        const T = cap.rim[0].sv, l = s.local(this.vertices[T]);
        const top = cap.apex ?? this.vertices.push(s.point(l.theta, cap.mPole)) - 1;
        const e = this.meridianEdge(s, l.theta, l.m, cap.mPole, cap.up, T, top);
        if (e === null) return false;
        const trims = [...cap.rim, { edge: e, rev: false, sv: T, ev: top }, { edge: e, rev: true, sv: top, ev: T }];
        const uv = face.reversed ? reverseLoop(trims) : trims;
        face.loops = [{ trims: uv, samples: uv.map((t) => this.samples(t, s)) }];
        if (s.type === 'CONICAL_SURFACE') this.ruledCandidates.push({ index, surface: s, trims });
        return true;
    }

    /** Points along a trim, with their raw surface parameters. */
    private samples(t: ShellTrim, s: RevolvedSurface): Sample[] {
        const c = this.edges[t.edge], [t0, t1] = c.domain;
        const at = (n: number): Sample[] => Array.from({ length: n + 1 }, (_, i) => {
            const tt = t.rev ? t1 - ((t1 - t0) * i) / n : t0 + ((t1 - t0) * i) / n;
            const p = (i === 0 ? this.vertices[t.sv] : i === n ? this.vertices[t.ev] : c.pointAt(tt)) as Vec3;
            const l = s.local(p);
            return { p, theta: l.theta, m: l.m, pole: false };
        });
        const out = at(c.isLinear() ? 2 : STEP_TRIM_SAMPLES);
        if (c.isLinear() || trimSteps(c) <= STEP_TRIM_SAMPLES) return out;
        // Where those samples miss its turns round the axis (a thread's helix, ten turns in a few samples), sampled by its spans.
        const turning = (q: Sample[]) => q.reduce((a, x, i) => (i ? a + wrapPi(x.theta - q[i - 1].theta) : 0), 0), dense = at(trimSteps(c));
        return Math.abs(turning(dense) - turning(out)) >= Math.PI ? dense : out;
    }

    /** A whole sphere (a face bounded by one vertex), its seam meridian made for it (`stepWholeSphere.ts`). */
    private wholeSphere(s: RevolvedSurface, reversed: boolean): void {
        this.sphere = s;
        const [south, north] = [-Math.PI / 2, Math.PI / 2].map((m) => this.vertices.push(s.point(0, m)) - 1);
        const { seam, face } = wholeSphereFace(s, south, north, this.edges.length, this.poleTol(), (n) => bicubic(n, this.poleTol()));
        this.edges.push(this.curveOf(seam));
        this.edgeEnds.push([south, north]);
        this.faces.push({ reversed, ...face });
        this.curvedFaces++;
    }

    /**
     * The file's uncertainty, or the kernel's resolution of the body
     * ({@link RESOLUTION_REL} of its diagonal) where the file states less:
     * what the assembly checks a face's NURBS form against its own surface
     * by. An uncertainty below rounding (Onshape states 1e-17 m) would
     * refuse an exact form for the last bits of its evaluation.
     */
    private shellTol(): number {
        return Math.max(this.tol, RESOLUTION_REL * this.size());
    }

    /** How near the axis a point is at a pole. */
    private poleTol(): number {
        return Math.max(this.tol, STEP_VERTEX_ON_CURVE_FLOOR);
    }

    /** The tolerance trims are fitted to and the assembly checks them by. */
    private fitTol(): number {
        return Math.max(10 * this.tol, this.measuredTol(), STEP_OFF_SURFACE_FIT * this.offTol);
    }

    /**
     * How far the file's geometry is seen to stray (its vertices off their
     * edges' curves), or the fit's own resolution: what tells a parameter
     * line, a face's width and a loop's turn. A writer may state an
     * uncertainty as wide as a small hole (NIST CTC 02 states 0.12 mm), which
     * is no measure of where its points are.
     */
    private measuredTol(): number {
        return this.seenAt(this.onTol);
    }

    /** {@link measuredTol} for points that stray `on` off their curves. */
    private seenAt(on: number): number {
        return Math.max(10 * on, STEP_FIT_REL * this.size(), STEP_VERTEX_ON_CURVE_FLOOR);
    }

    /**
     * {@link measuredTol} as a face's own edges show it: how far the face's
     * points are seen to stray, which tells its width, its height and its
     * poles. One loose edge elsewhere in the body (a B-spline whose end is
     * a few micrometers off its vertex, ABC 0007 78764) says nothing of a
     * small face's points: measured over the body, it made a cylinder a
     * thousandth of an inch tall a face of no height.
     */
    private faceSeen(face: CurvedFace): number {
        let on = 0;
        for (const l of face.loops) for (const t of l.trims) on = Math.max(on, this.edgeOnTol[t.edge] ?? 0);
        return this.seenAt(on);
    }

    /**
     * How far the edges of the cylinders, cones, spheres and tori lie off
     * their surfaces, at most, from the samples of their loops: a writer's
     * intersection curve may stray from a face by more than its stated
     * uncertainty, and the fit tolerance takes it in. Over the cap
     * ({@link capTol}) the edge is not on the face, and the body is refused.
     */
    private measureOffSurface(): void {
        const cap = this.capTol();
        for (const { face } of this.curved) {
            const s = face.surface;
            // A B-spline edge between its knots too, where it can stray farther than at the samples (ABC 00065144).
            for (const l of face.loops) for (const p of [...l.samples.flat().map((q) => q.p), ...l.trims.flatMap((t) => (t.edge < 0 ? [] : spanPoints(this.edges[t.edge])))]) {
                const d = s.distanceTo(p);
                if (d > cap) throw new StepUnsupported(s.type, sentences(say('step-why.edge-off-surface', { distance: d })));
                this.offTol = Math.max(this.offTol, d);
            }
        }
        // A B-spline face's edges, at a few points each, by inversion (a farther one is refused where its trim is made).
        for (const { face } of this.splines) {
            const nurbs = toClampedExact(face.raw);
            if (!nurbs) continue;
            for (const l of face.loops) for (const t of l.trims) {
                if (t.edge < 0) continue;
                const d = offSurface(nurbs, this.edges[t.edge], cap, this.offTol);
                if (d <= cap) this.offTol = Math.max(this.offTol, d);
            }
        }
    }

    /**
     * How far an edge may lie off its face's surface: the fit tolerance, or
     * ADR-126's cap ({@link TOLERANCE_CAP_REL} of the body's diagonal),
     * within which the gap is the edge's tolerance (D2).
     */
    private capTol(): number {
        return Math.max(this.fitTol(), (this.lenient ? STEP_FACETED_CAP_REL : TOLERANCE_CAP_REL) * this.size());
    }

    /** How near a fitted trim is carried to its edge's place on the face ({@link fitUvChain}'s `aim`). */
    private fitAim(): number {
        return Math.max(STEP_TRIM_AIM_REL * this.size(), STEP_VERTEX_ON_CURVE_FLOOR);
    }

    /** The diagonal of the body's vertices' box; at least `bodySize`, the body's, when this reads one face of it alone (`facesAlone`). */
    private size(): number {
        return Math.max(this.bodySize, pointsDiagonal(this.vertices));
    }

    /** The curved faces' NURBS forms and trims, then the shell. */
    shell(): ImportShell {
        this.checkOnCurve();
        let fitTol = this.fitTol();
        this.untwistSeams(fitTol);
        // A face on a ring torus or a sphere bounded by holes alone (the whole surface less them): cut into cells that miss them.
        if (this.faces.length === 1 && this.curved[0]?.face.loops.length === 0) this.loneTorus = this.curved[0].face.surface;
        const host = { vertices: this.vertices, edges: this.edges, edgeEnds: this.edgeEnds, edgeSource: this.edgeSource, faces: this.faces, curved: this.curved };
        for (const c of [...this.curved]) this.curvedFaces += cutHoledTorus(c, host, (t, s) => this.samples(t, s), this.measuredTol());
        // Bands beside a vertex already fixed first, so a run of them (a hole's wall, its chamfer, its fillet) is seamed along one meridian.
        const bands = this.curved.filter((c) => this.isBand(c.face));
        for (let freely = false; bands.length;) {
            const k = bands.findIndex((c) => this.seamBand(c, freely));
            if (k >= 0) { bands.splice(k, 1); freely = false; } else if (!freely) freely = true; else break;
        }
        for (const c of this.curved) if (c.face.cap) this.seamCap(c);
        for (const c of this.ruledCandidates) if (c.surface.type === 'CONICAL_SURFACE' && c.trims.length > 3) this.reseamTip(c, fitTol);
        // Measured once the file's own seams that leave their surface (a twisted chord) are let go and replaced.
        this.measureOffSurface();
        fitTol = this.fitTol();
        const why = new Map<number, string>(), ruled = this.ruledWalls(fitTol, why);
        tallyCylinderCone(this.cylinderCone, this.curved, ruled, why);
        // ADR-134 D5: every cylinder or cone face keeps the surface the file names, whatever it is built as.
        for (const { index, face } of this.curved) this.named(index, () => Object.assign(this.faces[index], ruled.has(index) ? {} : { ...this.curvedInput(face, fitTol), ...railsOf(face, this.measuredTol()) }, analyticOf(face.surface)));
        for (const [index, { trims, tip }] of ruled) Object.assign(this.faces[index], { reversed: false, ...(tip ? { tip: true } : { ruled: true }), loops: [{ outer: true, trims }] });
        this.coneTips = [...ruled.values()].filter((r) => r.tip).length;
        this.ruledFaces = ruled.size - this.coneTips;
        for (const { index, face } of this.splines) this.named(index, () => {
            const f = this.poleOnV(face, fitTol);
            const rails = developableRailsOf(f.raw, f.reversed, fitTol); // ADR-134: a paper face written to STEP, read back as one
            Object.assign(this.faces[index], { reversed: f.reversed, ...(f !== face ? { swapped: true } : {}) }, this.splineInput(f, fitTol), rails ? { rails } : {});
        });
        for (const [index, source] of this.sourceAt) this.faces[index].source = source;
        const stopped: { face?: number } = {}, assemble = () => assembleShell({
            faces: this.faces, edges: this.edges, edgeEnds: this.edgeEnds, vertices: this.vertices,
            tol: this.shellTol(), fitTol, exactFlatEdges: true, stopped,
        });
        // A face over its whole surface that its neighbors' cuts leave unfitted (ABC 0007 00075507) is taken by its trims.
        const trimmed = (f: ShellFaceInput) => !f.trimChains && !!(f.trimChains = this.sideTrims.get(f.loops)); let assembled = assemble();
        while (!assembled && stopped.face !== undefined && trimmed(this.faces[stopped.face])) assembled = assemble();
        if (!assembled) {
            const err = new StepUnsupported('shell', sentences(say('step-why.faces-not-one-shell')));
            if (stopped.face !== undefined) err.face = this.refAt.get(stopped.face);
            throw err;
        }
        const revolution = this.revolution();
        if (revolution) this.revolvedShells++;
        // The fallback (every face, curved ones as facets; R1) draws in points nearer than the file's own measured gaps (an
        // edge that short is a point to the file); the shell carries those gaps, which its flat faces may bend by.
        const strays = Math.max(this.onTol, this.offTol);
        return { ...assembled.shell, fallback: facetShell(assembled.shell, Math.max(this.shellTol(), strays)), ...(strays > this.shellTol() ? { tolerance: strays } : {}), ...(revolution ? { revolution } : {}) };
    }

    /**
     * A shell of one face on a sphere or a ring torus is the whole of it
     * (one face cannot close a shell otherwise): the kernel's revolved
     * solid (ADR-131 D4, ADR-028 R4), in the surface's own frame.
     */
    private revolution(): ImportShellRevolution | null {
        if (this.faces.length !== 1 && !this.loneTorus) return null;
        const s = this.sphere ?? this.loneTorus ?? (this.curved.length === 1 ? this.curved[0].face.surface : null);
        if (!s || s.meridian.kind !== 'circle') return null;
        if (s.type !== 'SPHERICAL_SURFACE' && s.type !== 'TOROIDAL_SURFACE') return null;
        const { rc, a } = s.meridian;
        if (s.type === 'TOROIDAL_SURFACE' && !(rc > a)) return null;
        return { center: s.frame.o, axis: s.frame.z, refAxis: s.frame.x, ring: s.type === 'SPHERICAL_SURFACE' ? 0 : rc, radius: a };
    }

    /**
     * A cone's point whose circle is cut in two where another face's seam
     * meets it (a drilled hole's point, whose wall is seamed elsewhere):
     * the point's own seam is moved round to that other vertex, which the
     * apex on the axis allows, and the two halves joined into one whole
     * circle there, so the point can be a cone tip and the wall a ruled
     * face. Left as it is unless the loop is the seam both ways and two
     * halves of one circle on the axis, the vertex given up is on nothing
     * else, and every face using a half uses both, one after the other.
     */
    private reseamTip(c: (typeof this.ruledCandidates)[number], fitTol: number): void {
        const s = c.surface, t = c.trims;
        const count = new Map<number, number>();
        for (const x of t) count.set(x.edge, (count.get(x.edge) ?? 0) + 1);
        const seam = [...count].filter(([, n]) => n === 2).map(([e]) => e);
        if (seam.length !== 1 || !this.edges[seam[0]].isLinear()) return;
        const S = seam[0];
        const halves = t.filter((x) => x.edge !== S);
        if (halves.length !== 2 || halves.some((x) => count.get(x.edge) !== 1)) return;
        const arcs = halves.map((x) => this.edges[x.edge].arc);
        if (arcs.some((a) => !a || a.minor !== undefined)) return;
        const [a0, a1] = arcs as ImportShellArc[];
        if (dist(a0.center, a1.center) > fitTol || Math.abs(a0.radius - a1.radius) > fitTol || Math.abs(Math.abs(vec.dot(a0.normal, a1.normal)) - 1) > ANGULAR_RESOLUTION) return;
        const z = s.frame.z, d = vec.sub(a0.center, s.frame.o), off = vec.sub(d, vec.mul(z, vec.dot(d, z)));
        if (Math.abs(Math.abs(vec.dot(a0.normal, z)) - 1) > ANGULAR_RESOLUTION || Math.hypot(...off) > fitTol) return;
        const [p, q] = this.edgeEnds[S];
        const apex = s.local(this.vertices[p]).rho <= fitTol ? p : s.local(this.vertices[q]).rho <= fitTol ? q : -1;
        if (apex < 0) return;
        const V = apex === p ? q : p;
        // The halves run V → T → V round the point's loop.
        const first = halves.find((x) => x.sv === V), second = halves.find((x) => x.ev === V);
        if (!first || !second || first === second || first.ev !== second.sv) return;
        const T = first.ev;
        if (this.edgeEnds.some(([u, w], e) => (u === V || w === V) && e !== S && e !== first.edge && e !== second.edge && this.usedAnywhere(e))) return;
        // Every face using a half uses both, one after the other: the point's loop and its neighbor's (the other way round).
        const loopsOf: ShellTrim[][] = [
            ...this.faces.flatMap((f) => f.loops.map((l) => l.trims)),
            ...this.curved.flatMap(({ face }) => face.loops.map((l) => l.trims)),
            ...this.ruledCandidates.map((r) => r.trims),
        ];
        const halfEdges = new Set([first.edge, second.edge]);
        for (const { face } of this.splines) for (const l of face.loops) if (l.trims.some((x) => halfEdges.has(x.edge))) return;
        const together = (l: ShellTrim[]) => {
            const at = l.map((x, k) => (halfEdges.has(x.edge) ? k : -1)).filter((k) => k >= 0);
            return at.length === 0 || (at.length === 2 && ((at[0] + 1) % l.length === at[1] || (at[1] + 1) % l.length === at[0]));
        };
        if (!loopsOf.every(together)) return;
        // The whole circle from T, turning positively about its normal (as a read whole circle is), the way the point's loop runs it or against.
        const fa = this.edges[first.edge].arc!;
        const traversed = first.rev ? Math.sign(-fa.sweepAngle) : Math.sign(fa.sweepAngle); // about fa.normal, as the point's loop runs it
        const y = vec.cross(fa.normal, fa.refAxis);
        const pt = vec.sub(this.vertices[T], fa.center);
        const tAt = libm.atan2(vec.dot(pt, y), vec.dot(pt, fa.refAxis));
        let arc: ImportShellArc = { center: fa.center, normal: fa.normal, refAxis: fa.refAxis, radius: fa.radius, startAngle: tAt, sweepAngle: TWO_PI };
        const pointRev = traversed < 0;
        const frame = { o: arc.center, x: arc.refAxis, y, z: arc.normal };
        const circle = this.curveOf(conicArc(frame, arc.radius, arc.radius, tAt, TWO_PI));
        circle.arc = arc;
        const E = this.edges.push(circle) - 1;
        this.edgeEnds.push([T, T]);
        const line = (from: number, to: number): ShellEdgeCurve => {
            const pa = this.vertices[from], pb = this.vertices[to];
            return { domain: [0, 1], pointAt: (u) => vec.add(pa, vec.mul(vec.sub(pb, pa), u)), isLinear: () => true };
        };
        const S2 = this.edges.push(line(T, apex)) - 1;
        this.edgeEnds.push([T, apex]);
        // The point's loop: the circle, up its new seam, back down.
        const pointLoop: ShellTrim[] = [
            { edge: E, rev: pointRev, sv: T, ev: T },
            { edge: S2, rev: false, sv: T, ev: apex },
            { edge: S2, rev: true, sv: apex, ev: T },
        ];
        // Elsewhere the two halves, one after the other, are the circle the other way round.
        const replace = (l: ShellTrim[]): ShellTrim[] => {
            const j = l.findIndex((x, k) => halfEdges.has(x.edge) && halfEdges.has(l[(k + 1) % l.length].edge));
            if (j < 0) return l;
            const rotated = [...l.slice(j), ...l.slice(0, j)];
            return [{ edge: E, rev: !pointRev, sv: T, ev: T }, ...rotated.slice(2)];
        };
        for (const f of this.faces) for (const l of f.loops) l.trims = replace(l.trims);
        for (const r of this.ruledCandidates) r.trims = r === c ? pointLoop : replace(r.trims);
        for (const { index, face } of this.curved) {
            // A curved face's loops are in its surface's sense: the face's own the other way round when it is reversed.
            const own = (l: ShellTrim[]) => (face.reversed ? reverseLoop(l) : l);
            face.loops = face.loops.map((l) => {
                const o = own(l.trims);
                const next = index === c.index ? pointLoop : replace(o);
                if (next === o) return l;
                const trims = own(next);
                return { trims, samples: trims.map((x) => this.samples(x, face.surface)) };
            });
        }
        // A whole circle that is a hole of a flat face turns positively about that face's normal (ADR-026 4c-0).
        for (const k of this.flat) for (const l of this.faces[k].loops) {
            if (l.outer || l.trims.length !== 1 || l.trims[0].edge !== E) continue;
            // A hole runs clockwise about the face's normal: run positively about the arc's, the face faces against it.
            if (!l.trims[0].rev) arc = { ...turnedOver(arc), sweepAngle: TWO_PI };
        }
        circle.arc = arc;
    }

    /**
     * Two rails of a cylinder's wall, one or both an ellipse (a round hole
     * through a sloping face): the ruled surface between them is the
     * cylinder exactly when the points the kernel pairs, at one fraction
     * of the first rail's angle as the loop runs it and the same fraction
     * back along the second, lie on one ruling of it: on the surface, at
     * one `θ`, at different heights.
     */
    private matchedRails(s: RevolvedSurface, rails: ShellTrim[], fitTol: number): boolean {
        const at = (r: ShellTrim, f: number): Vec3 => {
            const a = this.edges[r.edge].arc!, u = r.rev ? 1 - f : f, th = a.startAngle + u * a.sweepAngle;
            const y = vec.cross(a.normal, a.refAxis);
            return vec.add(vec.add(a.center, vec.mul(a.refAxis, a.radius * libm.cos(th))), vec.mul(y, (a.minor ?? a.radius) * libm.sin(th)));
        };
        // A whole ellipse runs whichever way round its faces walk it (the kernel reads that from them, not from the use): either pairing.
        const paired = (back: boolean) => {
            for (let k = 0; k <= 16; k++) {
                const p = at(rails[0], k / 16), q = at(rails[1], back ? 1 - k / 16 : k / 16);
                const lp = s.local(p), lq = s.local(q);
                if (dist(s.point(lp.theta, lp.m), p) > fitTol || dist(s.point(lq.theta, lq.m), q) > fitTol) return false;
                if (Math.abs(wrapPi(lp.theta - lq.theta)) * lp.rho > fitTol || Math.abs(lp.m - lq.m) <= fitTol) return false;
            }
            return true;
        };
        const whole = rails.every((r) => this.edgeEnds[r.edge][0] === this.edgeEnds[r.edge][1]);
        return paired(true) || (whole && paired(false));
    }

    /**
     * A band round a closed surface given without a seam (two loops, each
     * once round the axis: a hole's wall between two whole circles, a
     * torus's strip): a seam is made along a meridian from a vertex of one
     * loop to one of the other at the same `θ` and the two loops joined by
     * it into one, as a file that seams the band has it, so it can be the
     * kernel's ruled face (a cylinder's or a cone's) or be cut as any
     * seamed face is. Where no two vertices line up, a loop that is one
     * whole conic on a vertex of its own has that vertex moved round to
     * the other loop's `θ` (the same curve, started elsewhere). Left as it
     * is otherwise.
     */
    private isBand(face: CurvedFace): boolean {
        return windingLoops(face) !== null;
    }

    /** Is the vertex an end of more than one edge (so fixed where it is)? */
    private pinned(v: number): boolean {
        let n = 0;
        this.edgeEnds.forEach(([p, q], e) => { if (!this.dropped.has(e) && (p === v || q === v)) n++; });
        return n > 1;
    }

    /**
     * A band whose seam twists round it between its two whole circles
     * (the seam's ends at different θ, on this face only): the seam is let
     * go and the face left as its two circles, a band that
     * {@link seamBand} seams again along a meridian.
     */
    private untwistSeams(fitTol: number): void {
        const uses = new Map<number, number>();
        const count = (loops: { trims: ShellTrim[] }[]) => { for (const l of loops) for (const t of l.trims) uses.set(t.edge, (uses.get(t.edge) ?? 0) + 1); };
        for (const f of this.faces) count(f.loops);
        for (const { face } of this.curved) count(face.loops);
        for (const { face } of this.splines) count(face.loops);
        for (const { index, face } of this.curved) {
            const one = face.loops.length === 1 ? face.loops[0].trims : null;
            if (!one || one.length !== 4 || one[1].edge !== one[3].edge || one[1].rev === one[3].rev || uses.get(one[1].edge) !== 2) continue;
            if (![one[0], one[2]].every((t) => t.sv === t.ev && this.edges[t.edge].arc)) continue;
            const s = face.surface, angTol = fitTol / (maxRho(face) || 1);
            if (Math.abs(wrapPi(s.local(this.vertices[one[0].sv]).theta - s.local(this.vertices[one[2].sv]).theta)) <= angTol) continue;
            this.dropped.add(one[1].edge);
            face.loops = [0, 2].map((k) => ({ trims: [one[k]], samples: [face.loops[0].samples[k]] }));
            const r = this.ruledCandidates.findIndex((c) => c.index === index);
            if (r >= 0) this.ruledCandidates.splice(r, 1);
        }
    }

    /**
     * Seams a band ({@link isBand}); `true` when it did. A vertex is moved
     * only to line up with one that is fixed, unless `freely`.
     */
    private seamBand(c: (typeof this.curved)[number], freely: boolean): boolean {
        const { face, index } = c, s = face.surface;
        const [w0, w1] = windingLoops(face)!;
        const ends = [face.loops[w0], face.loops[w1]], holes = face.loops.filter((_, k) => k !== w0 && k !== w1);
        const thetaOf = (v: number) => s.local(this.vertices[v]).theta, rhoOf = (v: number) => s.local(this.vertices[v]).rho, seen = this.measuredTol();
        const lined = (a: number, b: number) => Math.abs(wrapPi(thetaOf(a) - thetaOf(b))) * Math.max(rhoOf(a), rhoOf(b)) <= seen;
        const starts = ends.map((l) => l.trims.map((t) => t.sv)), up = loopTurn(ends[0]) > 0;
        let pair = bandSeamPair([starts[0], starts[1]], face.loops, (v) => s.local(this.vertices[v]), lined, up, s.periodicM, seen / (maxRho(face) || 1),
            (t) => {
                const rings = ends.every((l) => l.trims.length === 1 && l.trims[0].sv === l.trims[0].ev) ? ends.map((l) => l.trims[0].edge) : null;
                if (!rings?.some((e) => this.pinned(this.edgeEnds[e][0]))) return !!rings && rings.every((e) => this.moveRingVertex(e, t, s));
                // A neighbor's seam holds a circle's vertex where it is: both circles cut at the clear meridian instead (ABC 00067966).
                const cut = rings.every((e) => canSplitRingAt(this.edges[e], t, s)) ? rings.map((e) => this.splitRing(e, t, s)) : [];
                return cut[0] != null && cut[1] != null ? [cut[0], cut[1]] : false;
            });
        if (!pair) {
            // A whole conic's vertex on nothing else moved round: to a meridian clear of every loop first (one through a hole adds a loop: ABC 0007 00079111), else anywhere.
            for (const clear of [true, false]) for (const k of [1, 0]) {
                const l = ends[k].trims, other = starts[1 - k][0];
                if (pair || l.length !== 1 || (!freely && !this.pinned(other))) continue;
                const p: [number, number] = k === 1 ? [starts[0][0], l[0].sv] : [l[0].sv, starts[1][0]];
                if ((!clear || meridianClear(face.loops, thetaOf(other), s.local(this.vertices[p[0]]).m, s.local(this.vertices[p[1]]).m, up, s.periodicM, seen / (maxRho(face) || 1))) && this.moveRingVertex(l[0].edge, thetaOf(other), s)) pair = p;
            }
            if (!pair) return false;
        }
        const [a, b] = pair;
        // The seam's run from a to b: across the face, which lies to the left of the first loop in (u, v)
        // (toward larger m where that loop runs toward larger θ).
        const la = s.local(this.vertices[a]), lb = s.local(this.vertices[b]);
        const seam = this.meridianEdge(s, la.theta, la.m, lb.m, up, a, b);
        if (seam === null) return false;
        const rotate = (l: ShellTrim[], v: number) => { const j = l.findIndex((t) => t.sv === v); return [...l.slice(j), ...l.slice(0, j)]; };
        const trims = [
            ...rotate(ends[0].trims, a), { edge: seam, rev: false, sv: a, ev: b },
            ...rotate(ends[1].trims, b), { edge: seam, rev: true, sv: b, ev: a },
        ];
        // The holes after the band's one loop: a loop that winds is the outer one.
        face.loops = [{ trims, samples: trims.map((t) => this.samples(t, s)) }, ...holes];
        if (!holes.length && (s.type === 'CYLINDRICAL_SURFACE' || s.type === 'CONICAL_SURFACE')) {
            this.ruledCandidates.push({ index, surface: s, trims: face.reversed ? reverseLoop(trims) : trims });
        }
        return true;
    }

    /**
     * A new edge along the surface's meridian at `theta` from vertex `a`
     * (at `m0`) to `b` (at `m1`): straight on a cylinder or a cone, an arc
     * on a sphere or a torus, running toward larger `m` when `up` (round
     * the tube, on a torus). `null` when the two do not lie that way.
     */
    private meridianEdge(s: RevolvedSurface, theta: number, m0: number, m1: number, up: boolean, a: number, b: number): number | null {
        let curve: ShellEdgeCurve;
        if (s.meridian.kind === 'line') {
            if ((m1 > m0) !== up) return null;
            const pa = this.vertices[a], pb = this.vertices[b];
            curve = { domain: [0, 1], pointAt: (u) => vec.add(pa, vec.mul(vec.sub(pb, pa), u)), isLinear: () => true };
        } else {
            let span = m1 - m0;
            if (s.periodicM) span = up ? ((span % TWO_PI) + TWO_PI) % TWO_PI : -(((-span % TWO_PI) + TWO_PI) % TWO_PI);
            if (!(Math.abs(span) > 0) || (span > 0) !== up) return null;
            const f = s.frame;
            const radial = vec.add(vec.mul(f.x, libm.cos(theta)), vec.mul(f.y, libm.sin(theta)));
            const center = vec.add(f.o, vec.mul(radial, s.meridian.rc));
            const normal = vec.cross(radial, f.z);
            const r = s.meridian.a;
            const ccw = conicArc({ o: center, x: radial, y: f.z, z: normal }, r, r, Math.min(m0, m0 + span), Math.abs(span));
            curve = this.curveOf(span > 0 ? ccw : reverseCurve(ccw));
            curve.arc = { center, normal, refAxis: radial, radius: r, startAngle: m0, sweepAngle: span };
        }
        const e = this.edges.push(curve) - 1;
        this.edgeEnds.push([a, b]);
        this.edgeSource[e] = null;
        return e;
    }

    /**
     * A whole conic edge on a vertex no other edge uses, started instead
     * at the point of it at `theta` about the surface's axis: the vertex
     * moved there, the curve the same. Every face's samples of it are
     * taken again. `false` when the edge is not such a one.
     */
    private moveRingVertex(e: number, theta: number, s: RevolvedSurface): boolean {
        const c = this.edges[e], arc = c.arc, n = c.nurbs;
        const [v, w] = this.edgeEnds[e];
        if (!arc || !n || v !== w) return false;
        if (this.edgeEnds.some(([p, q], k) => k !== e && !this.dropped.has(k) && (p === v || q === v))) return false;
        const t0 = ringAngleAt(arc, theta, s);
        if (t0 === null) return false;
        this.edges[e] = ringFrom(arc, n, t0, (x) => this.curveOf(x));
        this.vertices[v] = ringPoint(arc, t0);
        for (const { face } of this.curved) {
            for (const l of face.loops) if (l.trims.some((t) => t.edge === e)) l.samples = l.trims.map((t) => this.samples(t, face.surface));
        }
        return true;
    }

    /** The whole conic `e` cut at its point at `theta` about `s`'s axis ({@link splitRingAt}), in every loop that uses it: the new vertex, or `null`. */
    private splitRing(e: number, theta: number, s: RevolvedSurface): number | null {
        const v = this.edgeEnds[e][0], cut = splitRingAt({ vertices: this.vertices, edges: this.edges, edgeEnds: this.edgeEnds, edgeSource: this.edgeSource, edgeOnTol: this.edgeOnTol, curveOf: (n) => this.curveOf(n) }, e, theta, s);
        if (!cut || cut[1] === e) return cut?.[0] ?? null;
        const [w, e2] = cut, split = (trims: ShellTrim[]) => splitRingTrims(trims, e, e2, v, w);
        for (const f of [...this.faces, ...this.splines.map((x) => x.face)]) for (const l of f.loops) l.trims = split(l.trims);
        for (const r of this.ruledCandidates) r.trims = split(r.trims);
        for (const { face } of this.curved) {
            if (face.cap) face.cap.rim = split(face.cap.rim);
            for (const l of face.loops) if (l.trims.some((t) => t.edge === e)) { l.trims = split(l.trims); l.samples = l.trims.map((t) => this.samples(t, face.surface)); }
        }
        return w;
    }

    /** Is the edge used by any face's loop? */
    private usedAnywhere(e: number): boolean {
        const inLoops = (ls: { trims: ShellTrim[] }[]) => ls.some((l) => l.trims.some((x) => x.edge === e));
        return this.faces.some((f) => inLoops(f.loops)) || this.curved.some(({ face }) => inLoops(face.loops)) || this.splines.some(({ face }) => inLoops(face.loops));
    }

    /**
     * The cylinder and cone walls that come in as the kernel's own ruled
     * faces (ADR-131 D4), each with its loop: one loop of two circles on
     * the surface's axis, square to it, in two planes, and two straight
     * edges along the surface (rulings, or the seam run both ways), so
     * the ruled surface between the circles is the wall exactly. A wall
     * whose circle another curved face uses stays curved, since that
     * face's edge follows its own surface. A cone's point is taken the
     * same way (`tip`): one loop of a circle on the axis, square to it,
     * and two straight edges along the surface to the apex (the seam run
     * both ways), so the cone of lines from the apex to the circle is the
     * face exactly.
     */
    private ruledWalls(fitTol: number, why?: Map<number, string>): Map<number, { trims: ShellTrim[]; tip: boolean }> {
        const coaxial = (s: RevolvedSurface, x: ImportShellArc) => {
            if (x.minor !== undefined) return false;
            const z = s.frame.z, d = vec.sub(x.center, s.frame.o), off = vec.sub(d, vec.mul(z, vec.dot(d, z)));
            return Math.abs(Math.abs(vec.dot(x.normal, z)) - 1) <= ANGULAR_RESOLUTION && Math.hypot(...off) <= fitTol && x.radius > fitTol;
        };
        // A straight edge along the surface: its middle on it (a chord across the wall is not).
        const along = (s: RevolvedSurface, r: ShellTrim) => {
            const [p, q] = this.edgeEnds[r.edge].map((k) => this.vertices[k]);
            const mid = vec.mul(vec.add(p, q), 0.5), l = s.local(mid);
            return dist(s.point(l.theta, l.m), mid) <= fitTol;
        };
        const wall = (c: (typeof this.ruledCandidates)[number]): number[] | null => {
            const s = c.surface, z = s.frame.z, t = c.trims;
            if (t.length === 3 && s.type === 'CONICAL_SURFACE') {
                const a = t.findIndex((r) => this.edges[r.edge].arc);
                const arc = a >= 0 ? this.edges[t[a].edge].arc : undefined;
                const rulings = t.filter((_, k) => k !== a);
                if (!arc || rulings.some((r) => !this.edges[r.edge].isLinear()) || !coaxial(s, arc)) return null;
                // The apex: where the rulings meet, on the axis.
                const apex = this.vertices[t[(a + 2) % 3].sv];
                if (s.local(apex).rho > fitTol || !rulings.every((r) => along(s, r))) return null;
                return [t[a].edge];
            }
            if (t.length !== 4) return null;
            for (const a of [0, 1]) {
                const rails = [t[a], t[a + 2]], rulings = [t[a + 1], t[(a + 3) % 4]];
                const arcs = rails.map((r) => this.edges[r.edge].arc);
                if (arcs.some((x) => !x) || rulings.some((r) => !this.edges[r.edge].isLinear())) continue;
                if (arcs.some((x) => x!.minor !== undefined)) {
                    if (s.type === 'CYLINDRICAL_SURFACE' && rulings.every((r) => along(s, r)) && this.matchedRails(s, rails, fitTol)) return rails.map((r) => r.edge);
                    continue;
                }
                const height = (p: Vec3) => vec.dot(vec.sub(p, s.frame.o), z);
                const square = arcs.every((x) => coaxial(s, x!));
                if (!square || Math.abs(height(arcs[0]!.center) - height(arcs[1]!.center)) <= fitTol) continue;
                if (rulings.every((r) => along(s, r))) return rails.map((r) => r.edge);
            }
            return null;
        };
        const ok = new Map<number, { trims: ShellTrim[]; rails: number[] }>();
        for (const c of this.ruledCandidates) {
            const rails = wall(c);
            if (rails) ok.set(c.index, { trims: c.trims, rails }); else why?.set(c.index, 'shape');
        }
        // Which faces use each edge: a rail beside a curved face that is not ruled stays curved.
        const users = new Map<number, Set<number>>();
        const addUser = (e: number, k: number) => { if (e >= 0) { const u = users.get(e) ?? new Set<number>(); u.add(k); users.set(e, u); } };
        this.faces.forEach((f, k) => { for (const l of f.loops) for (const t of l.trims) addUser(t.edge, k); });
        for (const { index, face } of this.curved) for (const l of face.loops) for (const t of l.trims) addUser(t.edge, index);
        for (const { index, face } of this.splines) for (const l of face.loops) for (const t of l.trims) addUser(t.edge, index);
        for (let changed = true; changed;) {
            changed = false;
            for (const [k, { rails }] of ok) {
                if (rails.every((e) => [...users.get(e)!].every((u) => u === k || this.flat.has(u) || ok.has(u)))) continue;
                ok.delete(k); why?.set(k, 'shared-rim'); changed = true;
            }
        }
        return new Map([...ok].map(([k, { trims }]) => [k, { trims, tip: trims.length === 3 }]));
    }

    /** A curved face's NURBS form, its loops and its trims in the form's `(u, v)`. */
    private curvedInput(face: CurvedFace, fitTol: number): Partial<ShellFaceInput> {
        const s = face.surface;
        const seen = this.faceSeen(face);
        const angTol = seen / (maxRho(face) || 1);
        const mTol = seen / s.meridianScale;
        // At a pole: on the axis as near as the file's points are seen to be (its stated uncertainty can be most of a small sphere's radius).
        const poleTol = seen;
        // A cylinder, or a ring torus, has no pole: a file's loose uncertainty must not make one of its axis.
        const poled = s.meridian.kind === 'line' ? s.meridian.slope !== 0 : s.meridian.rc <= s.meridian.a;
        // m first (a torus's tube unwrapped along each loop), so a pole is known as the top or the bottom of the face.
        for (const l of face.loops) {
            let prev: number | null = null;
            for (const run of l.samples) for (const q of run) {
                q.pole = poled && s.local(q.p).rho <= poleTol;
                if (s.periodicM && prev !== null) q.m = prev + wrapPi(q.m - prev);
                prev = q.m;
            }
        }
        // A torus's loops each within a turn of the tube of the first's (each was unwrapped from its own start).
        const mMid = (l: CurvedFace['loops'][number]) => { const ms = l.samples.flat().map((q) => q.m); return (Math.min(...ms) + Math.max(...ms)) / 2; };
        if (s.periodicM) for (const l of face.loops.slice(1)) { const k = TWO_PI * Math.round((mMid(l) - mMid(face.loops[0])) / TWO_PI); for (const q of l.samples.flat()) q.m -= k; }
        let mLo = Math.min(...face.loops.flatMap((l) => l.samples.flat().map((q) => q.m)));
        let mHi = Math.max(...face.loops.flatMap((l) => l.samples.flat().map((q) => q.m)));
        // θ along each loop, from a trim that does not start at a pole.
        const loops = face.loops.map((l) => unwrapTheta(l, (mLo + mHi) / 2, angTol));
        // Each loop within one turn of the widest's start.
        const extent = loops.map((l) => thetaRange(l));
        const base = extent.reduce((bi, r, i) => (r[1] - r[0] > extent[bi][1] - extent[bi][0] ? i : bi), 0);
        const t0 = extent[base][0];
        loops.forEach((l, i) => {
            if (i === base) return;
            const shift = -TWO_PI * Math.floor((extent[i][0] - t0 + angTol) / TWO_PI);
            for (const run of l.samples) for (const q of run) q.theta += shift;
            extent[i] = [extent[i][0] + shift, extent[i][1] + shift];
        });
        if (s.periodicM) orderElbowBand(loops, extent, angTol);
        const offIso = loops.some((l) => l.samples.some((q) => isoOf(q, angTol, mTol) === null));
        const bulge = offIso ? loops.map((l) => thetaBulge(l, (k, f) => { const c = this.edges[l.trims[k].edge], [a, b] = c.domain, x = s.local(c.pointAt(l.trims[k].rev ? b - (b - a) * f : a + (b - a) * f) as Vec3); return c.isLinear() || x.rho <= poleTol ? null : x.theta; })) : extent;
        let tLo = Math.min(...extent.map((r) => r[0])), tHi = Math.max(...extent.map((r) => r[1])); const [bLo, bHi] = [Math.min(...bulge.map((r) => r[0])), Math.max(...bulge.map((r) => r[1]))];
        // A face round the surface more than once (a helical strip between two helices), or loops that lie
        // either side of the seam however they are turned: the loops are wrapped into one turn, each trim cut
        // where it crosses the seam, its runs jumping across the domain there ({@link fitTrim}); the shell's
        // seam cut parts the face along it (`rhino3dmSeamCut`). Past the samples where a trim turns back ({@link thetaBulge}): the seam where it reaches.
        const wrapped = Math.max(tHi - tLo, bHi - bLo) > TWO_PI + angTol;
        const closedU = wrapped || tHi - tLo >= TWO_PI - angTol || bHi - bLo >= TWO_PI - angTol;
        if (closedU) [tLo, tHi] = [Math.min(tLo, bLo), Math.min(tLo, bLo) + TWO_PI];
        if (!(tHi - tLo > angTol)) throw new StepUnsupported(s.type, sentences(say('step-why.face-no-width')));
        // The meridian's extent: a sphere's to its poles exactly, a torus's tube all the way round when it closes.
        if (s.meridian.kind === 'circle' && s.meridian.rc === 0) { mHi = mHi > Math.PI / 2 - mTol ? Math.PI / 2 : mHi; mLo = mLo < -Math.PI / 2 + mTol ? -Math.PI / 2 : mLo; }
        const closedV = s.periodicM && mHi - mLo >= TWO_PI - mTol;
        // A face round the tube whose loops are not tube circles at the seam's `m`: its trims cut where they cross it ({@link fitTrim}).
        const wrappedM = closedV && mHi - mLo > TWO_PI + mTol, wrap: [number | undefined, number | undefined] = [wrapped ? tLo : undefined, wrappedM ? mLo : undefined];
        if (closedV) mHi = mLo + TWO_PI;
        if (!(mHi - mLo > mTol)) throw new StepUnsupported(s.type, sentences(say('step-why.face-no-height')));
        // A trim off the parameter lines can bulge past its samples: the form then reaches a little beyond the face.
        if (offIso) {
            if (!closedU) {
                const pad = Math.min((tHi - tLo) * EXTENT_PAD, (TWO_PI - (tHi - tLo)) / 2);
                [tLo, tHi] = [tLo - pad, tHi + pad];
            }
            if (!closedV) {
                let pad = (mHi - mLo) * EXTENT_PAD;
                if (s.periodicM) pad = Math.min(pad, (TWO_PI - (mHi - mLo)) / 2);
                [mLo, mHi] = [mLo - pad, mHi + pad];
                if (s.meridian.kind === 'circle' && s.meridian.rc === 0) { mLo = Math.max(mLo, -Math.PI / 2); mHi = Math.min(mHi, Math.PI / 2); }
            }
        }
        [mLo, mHi] = s.toApex(mLo, mHi, (mHi - mLo) * EXTENT_PAD);
        const uArc = arcOf(tLo, tHi - tLo);
        const vArc = s.meridian.kind === 'circle' ? arcOf(mLo, mHi - mLo) : null;
        const toU = (theta: number) => arcParam(uArc, theta);
        const toV = (m: number) => (vArc ? arcParam(vArc, m) : Math.min(mHi, Math.max(mLo, m)));
        const U1 = uArc.n, V0 = vArc ? 0 : mLo, V1 = vArc ? vArc.n : mHi;
        const snapU = (u: number) => (Math.abs(u) <= UNIT_ZERO * U1 ? 0 : Math.abs(u - U1) <= UNIT_ZERO * U1 ? U1 : u);
        const nurbs = bicubic(s.nurbs(uArc, mLo, mHi, vArc, this.poleTol()), this.poleTol());
        const at = (u: number, v: number) => s.point(arcAngle(uArc, u), vArc ? arcAngle(vArc, v) : v);

        // Each trim's chain; poles between trims become singular trims.
        let natural = true, poles = false;
        const outLoops: { outer: boolean; trims: ShellTrim[] }[] = [];
        const chains: TrimChain[][] = [];
        loops.forEach((l, li) => {
            const trims: ShellTrim[] = [], cs: TrimChain[] = [];
            const n = l.trims.length;
            for (let k = 0; k < n; k++) {
                const t = l.trims[k], q = l.samples[k];
                const iso = isoOf(q, angTol, mTol);
                let chain: TrimChain;
                if ((wrapped && iso !== 'theta') || (wrappedM && iso !== 'm')) {
                    natural = false;
                    chain = this.fitTrim(t, s, nurbs, toU, toV, q, fitTol, wrap);
                } else if (iso === 'theta') {
                    const u = snapU(toU(wrapped ? tLo + wrapInto(q[0].theta - tLo, 0, TWO_PI) : q[0].theta));
                    chain = [straight([u, toV(q[0].m)], [u, toV(q[q.length - 1].m)])];
                    if (!(Math.abs(u) <= UNIT_ZERO || Math.abs(u - U1) <= UNIT_ZERO)) natural = false;
                } else if (iso === 'm') {
                    const v = toV(wrappedM ? mLo + wrapInto(q[0].m - mLo, 0, TWO_PI) : q[0].m);
                    chain = [straight([snapU(toU(q[0].theta)), v], [snapU(toU(q[q.length - 1].theta)), v])];
                    if (!(Math.abs(v - V0) <= UNIT_ZERO * Math.max(1, Math.abs(V0)) || Math.abs(v - V1) <= UNIT_ZERO * Math.max(1, Math.abs(V1)))) natural = false;
                } else {
                    natural = false;
                    chain = this.fitTrim(t, s, nurbs, toU, toV, q, fitTol);
                }
                trims.push(t);
                cs.push(chain);
                // A pole between this trim's end and the next's start: a singular trim along it.
                const next = l.samples[(k + 1) % n];
                const end = q[q.length - 1], start = next[0];
                if (end.pole && start.pole && Math.abs(end.theta - start.theta) > angTol) {
                    poles = true;
                    const v = toV(end.m);
                    trims.push({ edge: -1, rev: false, sv: t.ev, ev: t.ev });
                    cs.push([straight([snapU(toU(end.theta)), v], [snapU(toU(start.theta)), v])]);
                } else if (end.pole) {
                    poles = true;
                }
            }
            outLoops.push({ outer: li === base, trims });
            chains.push(cs);
        });
        const out: Partial<ShellFaceInput> = { loops: outLoops, nurbs, closedU, closedV, at };
        this.sideTrims.set(outLoops, chains);
        return natural && !poles ? out : { ...out, trimChains: chains };
    }

    /**
     * A B-spline face's NURBS form (clamped, raised to at least cubic),
     * its loops and its trims in that form's `(u, v)`, which are the
     * file's own parameters. Each trim is its edge's pcurve on this surface
     * where the file gives one (a seam's two pcurves told apart by which
     * meets the loop), else its edge carried onto the surface by inversion
     * (an open surface only). Where two trims meet at a pole, a singular
     * trim runs along it.
     */
    private splineInput(face: SplineFace, fitTol: number): Partial<ShellFaceInput> {
        const type = face.type;
        const nurbs = toClampedExact(face.raw);
        if (Math.max(face.raw.degreeU, face.raw.degreeV) > MAX_IMPORT_DEGREE) throw new StepUnsupported(type, sentences(say('step-why.degree-above', { degree: Math.max(face.raw.degreeU, face.raw.degreeV), max: MAX_IMPORT_DEGREE })));
        if (!nurbs || nurbsSurfaceProblem(nurbs)) throw new StepUnsupported(type, sentences(say('step-why.nurbs-form-not-valid')));
        const [u0, u1, v0, v1] = nurbsDomain(nurbs);
        const gapU = STEP_UV_GAP_REL * (u1 - u0), gapV = STEP_UV_GAP_REL * (v1 - v0);
        const near = this.closureTol(nurbs, fitTol);
        const cv = nurbs.countV, cu = nurbs.countU;
        const ctl = (i: number, j: number) => nurbs.controls[i * cv + j];
        const all = (n: number, f: (k: number) => boolean) => { for (let k = 0; k < n; k++) if (!f(k)) return false; return true; };
        // A strip nowhere wider than that (ABC 0007 00079561: 5 µm across) is neither closed across nor a pole at its ends.
        const thinU = all(cv, (j) => all(cu, (i) => dist(ctl(0, j), ctl(i, j)) <= near)), thinV = all(cu, (i) => all(cv, (j) => dist(ctl(i, 0), ctl(i, j)) <= near));
        const closedU = !thinU && all(cv, (j) => dist(ctl(0, j), ctl(cu - 1, j)) <= near);
        const closedV = !thinV && all(cu, (i) => dist(ctl(i, 0), ctl(i, cv - 1)) <= near);
        // A side that is one point: on a v-side (j fixed) the kernel holds it as a pole, its row one point exactly.
        if (!thinV && [0, cu - 1].some((i) => all(cv, (j) => dist(ctl(i, j), ctl(i, 0)) <= near))) throw new StepUnsupported(type, sentences(say('step-why.pole-u-side')));
        const poleV: boolean[] = [0, cv - 1].map((j) => !thinU && all(cu, (i) => dist(ctl(i, j), ctl(0, j)) <= near));
        [0, cv - 1].forEach((j, k) => { if (poleV[k]) for (let i = 1; i < cu; i++) nurbs.controls[i * cv + j] = ctl(0, j); });
        const at = (u: number, v: number) => nurbsSurfacePoint(nurbs, u, v);
        if (face.whole) {
            if (!closedU || !poleV[0] || !poleV[1]) throw new StepUnsupported('VERTEX_LOOP', sentences(say('step-why.vertex-loop-not-closed', { entity: type })));
            // A seam along u0, from the pole at v0 to the one at v1: the net's first column.
            const col = Array.from({ length: cv }, (_, j) => ctl(0, j));
            const seam = this.curveOf({ degree: nurbs.degreeV, knots: [...nurbs.knotsV], controls: col, weights: col.map((_, j) => nurbs.weights[j]) });
            const south = this.vertices.push(col[0]) - 1, north = this.vertices.push(col[cv - 1]) - 1;
            const e = this.edges.push(seam) - 1;
            this.edgeEnds.push([south, north]);
            this.edgeSource[e] = null;
            const line = (a: [number, number], b: [number, number]): TrimChain => [straight(a, b)];
            return {
                nurbs, closedU: true, closedV: false, at,
                loops: [{ outer: true, trims: [
                    { edge: -1, rev: false, sv: south, ev: south }, { edge: e, rev: false, sv: south, ev: north },
                    { edge: -1, rev: false, sv: north, ev: north }, { edge: e, rev: true, sv: north, ev: south },
                ] }],
                trimChains: [[line([u0, v0], [u1, v0]), line([u1, v0], [u1, v1]), line([u1, v1], [u0, v1]), line([u0, v1], [u0, v0])]],
            };
        }
        const uvDist = (a: [number, number], b: [number, number]) => Math.hypot((a[0] - b[0]) / (u1 - u0), (a[1] - b[1]) / (v1 - v0)); // eslint-disable-line no-restricted-syntax -- file at its size entry; hypot2/hypot3 once it is split
        const onSide = (c: TrimChain) => {
            const pts = c.flatMap((z) => z.controls);
            return pts.every((q) => Math.abs(q[0] - u0) <= gapU) || pts.every((q) => Math.abs(q[0] - u1) <= gapU)
                || pts.every((q) => Math.abs(q[1] - v0) <= gapV) || pts.every((q) => Math.abs(q[1] - v1) <= gapV);
        };
        const poleAt = (q: [number, number]) => (poleV[0] && Math.abs(q[1] - v0) <= gapV) || (poleV[1] && Math.abs(q[1] - v1) <= gapV);
        // A vertex a hair off a pole (within a quarter of the fit tolerance; ABC 00062345) is moved onto it, in place so a
        // straight edge's end moves with it: the kernel joins trims across a pole's collapsed side only at a vertex there.
        const hold = Math.max(this.poleTol(), fitTol / 4);
        for (const l of face.loops) for (const t of l.trims) for (const w of [t.sv, t.ev]) {
            for (const k of [0, 1]) if (w >= 0 && poleV[k] && dist(this.vertices[w], ctl(0, k ? cv - 1 : 0)) <= hold) this.vertices[w].splice(0, 3, ...ctl(0, k ? cv - 1 : 0));
        }

        let natural = face.raw.degreeU <= 3 && face.raw.degreeV <= 3, poles = false;
        const outLoops: { outer: boolean; trims: ShellTrim[] }[] = [];
        const chains: TrimChain[][] = [];
        const areas: number[] = [];
        const uses = new Map<number, number>();
        for (const l of face.loops) for (const t of l.trims) uses.set(t.edge, (uses.get(t.edge) ?? 0) + 1);
        for (const l of face.loops) {
            const cands = l.trims.map((t) => this.uvCandidates(t, face, nurbs, closedU, closedV, fitTol));
            const n = cands.length;
            // A seam's two pcurves: the face lies to the left of each use (right, turned over), so a use running up `v` is
            // on the seam's `u1` side and one running down on its `u0` side (across `u` alike, on `v0` and `v1`).
            // An edge the face runs once (its outline along the surface's seam, ABC 00068522) is placed by the trims either side.
            const bySide = (cs: TrimChain[], t: ShellTrim): TrimChain | null => {
                if (cs.length !== 2 || uses.get(t.edge) !== 2) return null;
                const [a, b] = cs.map((c) => [chainStart(c), chainEnd(c)]);
                const dU = a[1][0] - a[0][0], dV = a[1][1] - a[0][1];
                if (closedU && Math.abs(a[0][0] - b[0][0]) > gapU && Math.abs(dV) > gapV) return ((dV > 0) !== face.reversed) === (a[0][0] > b[0][0]) ? cs[0] : cs[1];
                if (closedV && Math.abs(a[0][1] - b[0][1]) > gapV && Math.abs(dU) > gapU) return ((dU > 0) !== face.reversed) === (a[0][1] < b[0][1]) ? cs[0] : cs[1];
                return null;
            };
            const pick: (TrimChain | null)[] = cands.map((c, k) => (c.length === 1 ? c[0] : bySide(c, l.trims[k])));
            // Any other choice by which meets the trims either side (the one after where it is chosen): at a pole any `u`
            // meets, so from one only the trim after places it (ABC 00062345: a seam trim leaving a pole).
            const meet = (a: [number, number], b: [number, number]) => (poleAt(a) && poleAt(b) && Math.abs(a[1] - b[1]) <= gapV ? 0 : uvDist(a, b));
            const anchor = Math.max(0, pick.findIndex((c) => c !== null));
            pick[anchor] ??= cands[anchor][0];
            for (let i = 1; i < n; i++) {
                const k = (anchor + i) % n, end = chainEnd(pick[(k - 1 + n) % n]!), next = pick[(k + 1) % n];
                const gap = (c: TrimChain) => meet(chainStart(c), end) + (next ? meet(chainEnd(c), chainStart(next)) : 0);
                pick[k] ??= cands[k].reduce((b, c) => (gap(c) < gap(b) ? c : b));
            }
            const trims: ShellTrim[] = [], cs: TrimChain[] = [];
            let area = 0;
            for (let k = 0; k < n; k++) {
                const t = l.trims[k], c = pick[k]!;
                if (!onSide(c)) natural = false;
                trims.push(t);
                cs.push(c);
                for (const z of c) area += z.controls[0][0] * z.controls[3][1] - z.controls[3][0] * z.controls[0][1];
                const end = chainEnd(c), next = chainStart(pick[(k + 1) % n]!);
                if (Math.abs(end[0] - next[0]) <= gapU && Math.abs(end[1] - next[1]) <= gapV) continue;
                if (poleAt(end) && poleAt(next)) {
                    poles = true;
                    trims.push({ edge: -1, rev: false, sv: t.ev, ev: t.ev });
                    cs.push([straight(end, next)]);
                } else if (dist(at(end[0], end[1]), at(next[0], next[1])) > fitTol) {
                    throw new StepUnsupported(type, sentences(say('step-why.trims-not-meet')));
                }
            }
            outLoops.push({ outer: l.outer, trims });
            chains.push(cs);
            areas.push(Math.abs(area));
        }
        if (!outLoops.some((l) => l.outer)) outLoops[areas.indexOf(Math.max(...areas))].outer = true;
        const out: Partial<ShellFaceInput> = { loops: outLoops, nurbs, closedU, closedV, at };
        this.sideTrims.set(outLoops, chains);
        return natural && !poles ? out : { ...out, trimChains: chains };
    }

    /**
     * How near a B-spline surface's ends must come to close it, or a
     * side's points to make a pole: the file's tolerance, but never more
     * than a small part of the surface's own size, so a sliver narrower
     * than the tolerance is neither closed nor pinched to a curve.
     */
    private closureTol(n: ImportNurbsSurface, fitTol: number): number {
        let lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity];
        for (const p of n.controls) { lo = [Math.min(lo[0], p[0]), Math.min(lo[1], p[1]), Math.min(lo[2], p[2])]; hi = [Math.max(hi[0], p[0]), Math.max(hi[1], p[1]), Math.max(hi[2], p[2])]; }
        return Math.min(Math.max(this.poleTol(), fitTol), STEP_CLOSURE_NET_REL * dist(lo, hi));
    }

    /**
     * A B-spline face whose surface has a pole on a `u`-side (a side of
     * one point at fixed `u`) taken with `u` and `v` swapped, so the pole
     * is on a `v`-side, where the kernel holds one: the same surface, its
     * own parameters (the pcurves') mapped across, the face turned over
     * against it (`S_v × S_u` is the other normal) and its loops with it.
     */
    private poleOnV(face: SplineFace, fitTol: number): SplineFace {
        const n = toClampedExact(face.raw);
        if (!n) return face;
        const near = this.closureTol(n, fitTol), cv = n.countV;
        const point = (i: number) => { for (let j = 1; j < cv; j++) if (dist(n.controls[i * cv + j], n.controls[i * cv]) > near) return false; return true; };
        const pointV = (j: number) => { for (let i = 1; i < n.countU; i++) if (dist(n.controls[i * cv + j], n.controls[j]) > near) return false; return true; };
        if (!(point(0) || point(n.countU - 1)) || pointV(0) || pointV(cv - 1)) return face;
        const swap = (x: readonly number[]): [number, number] => [x[1], x[0]];
        const own = face.form;
        const form: FormMap = own
            ? { to: (x) => swap(own.to(x)), from: (y) => own.from(swap(y)), domain: own.domain }
            : { to: swap, from: swap, domain: nurbsDomain(face.raw) };
        return { ...face, raw: transposeNurbsSurface(face.raw), reversed: !face.reversed, loops: face.loops.map((l) => ({ ...l, trims: reverseLoop(l.trims) })), form };
    }

    /** A trim's possible curves in a B-spline face's `(u, v)`, each run as the trim runs. */
    private uvCandidates(t: ShellTrim, face: SplineFace, nurbs: ImportNurbsSurface, closedU: boolean, closedV: boolean, fitTol: number): TrimChain[] {
        const closed = closedU || closedV;
        const src = this.edgeSource[t.edge];
        const out: TrimChain[] = [];
        for (const pc of src ? this.pcurves(src.entity, face.surfaceIds) : []) {
            const c = this.pcurveChain(t, src!.sameSense, pc, nurbs, closed, fitTol, face.form);
            if (c) out.push(c);
        }
        const other = out.length === 1 ? seamOtherSide(out[0], nurbs, closedU, closedV) : null; // a seam's one pcurve: either side
        if (out.length) return other ? [...out, other] : out;
        // A dense walk that fits no trim is walked again at the plain steps (ABC 00069286: an offset surface).
        try { return this.inverseChain(t, face.type, nurbs, closedU, closedV, fitTol); } catch (e) { if (!(e instanceof StepUnsupported) || trimSteps(this.edges[t.edge]) <= STEP_TRIM_SAMPLES) throw e; return this.inverseChain(t, face.type, nurbs, closedU, closedV, fitTol, STEP_TRIM_SAMPLES); }
    }

    /** The pcurves an edge's `SURFACE_CURVE` or `SEAM_CURVE` gives on the face's surface. */
    private pcurves(edge: StepEntity, surfaceIds: number[]): NonNullable<ReturnType<StepGeometry['parameterCurve']>>[] {
        const c = this.g.entity(edge.args[3], 'curve');
        if (c.type !== 'SURFACE_CURVE' && c.type !== 'SEAM_CURVE') return [];
        const out: NonNullable<ReturnType<StepGeometry['parameterCurve']>>[] = [];
        for (const a of listOf(c.args[2])) {
            const pc = this.g.entity(a, 'PCURVE');
            if (pc.type !== 'PCURVE' || !surfaceIds.includes(refId(pc.args[1]) ?? -1)) continue;
            const rep = this.g.entity(pc.args[2], 'DEFINITIONAL_REPRESENTATION');
            const item = listOf(rep.args[1])[0];
            const curve = item ? this.g.parameterCurve(item) : null;
            if (curve) out.push(curve);
        }
        return out;
    }

    /**
     * A pcurve's run between its edge's vertices, as cubic pieces in
     * `(u, v)` (exactly up to degree 3, fitted above), run as the trim runs;
     * `null` when its ends are not on the vertices.
     */
    private pcurveChain(
        t: ShellTrim, sameSense: boolean, pc: NonNullable<ReturnType<StepGeometry['parameterCurve']>>,
        nurbs: ImportNurbsSurface, closed: boolean, fitTol: number, form?: FormMap,
    ): TrimChain | null {
        const [a, b] = this.edgeEnds[t.edge];
        const ring = a === b;
        // The curve's own direction: from its first vertex to its last.
        const P = this.vertices[sameSense ? a : b], Q = this.vertices[sameSense ? b : a];
        // The pcurve is in the surface's own parameters; the NURBS form's are `form.to` of them.
        const to = form ? form.to : (x: readonly number[]): [number, number] => [x[0], x[1]];
        const S = (x: readonly number[]) => { const q = to(x); return nurbsSurfacePoint(nurbs, q[0], q[1]); };
        const invert = (p: Vec3) => { const uv = invertOn(nurbs, p).uv; return form ? form.from(uv) : uv; };
        let chain: TrimChain;
        if ('line' in pc) {
            const { o, d } = pc.line;
            const dd = d[0] * d[0] + d[1] * d[1];
            if (!(dd > 0)) return null;
            const [u0, u1, v0, v1] = form ? form.domain : nurbsDomain(nurbs);
            // A closed edge along a parameter line of a closed surface runs once round it, in the line's direction.
            const turn = Math.abs(d[0]) >= Math.abs(d[1]) ? (u1 - u0) / d[0] : (v1 - v0) / d[1];
            if (ring && !(closed && Math.abs(Math.abs(d[0]) >= Math.abs(d[1]) ? d[1] : d[0]) <= UNIT_ZERO * Math.sqrt(dd))) return null;
            const param = (p: Vec3) => {
                const uv = invert(p);
                // On a closed surface the inversion may land on the seam's other side: each copy, the nearest on the line.
                const shifts = closed ? [[0, 0], [u1 - u0, 0], [u0 - u1, 0], [0, v1 - v0], [0, v0 - v1]] : [[0, 0]];
                let best = 0, bd = Infinity;
                for (const [su, sv] of shifts) {
                    const x = ((uv[0] + su - o[0]) * d[0] + (uv[1] + sv - o[1]) * d[1]) / dd;
                    const q = [o[0] + d[0] * x, o[1] + d[1] * x];
                    const e = dist(S(q), p);
                    if (e < bd) { bd = e; best = x; }
                }
                return best;
            };
            const ta = param(P), tb = ring ? ta + Math.abs(turn) : param(Q);
            chain = [straight([o[0] + d[0] * ta, o[1] + d[1] * ta], [o[0] + d[0] * tb, o[1] + d[1] * tb])];
        } else {
            const c = pc.nurbs;
            const [d0, d1] = nurbsCurveDomain(c);
            const period = d1 - d0;
            const uvClosed = Math.hypot(...vec.sub(nurbsCurvePoint(c, d0), nurbsCurvePoint(c, d1))) <= UNIT_ZERO * Math.max(1, ...c.controls.flat().map(Math.abs));
            let ta = paramNearest(c, (x) => dist(S(x), P)), tb = paramNearest(c, (x) => dist(S(x), Q));
            if (ring && !uvClosed) {
                [ta, tb] = [d0, d1];
            } else if (uvClosed) {
                if (Math.abs(ta - d1) < UNIT_ZERO * period) ta = d0;
                if (tb <= ta + UNIT_ZERO * period) tb += period;
            } else if (tb <= ta) {
                return null;
            }
            const runs: [number, number][] = tb > d1 + UNIT_ZERO * period ? [[ta, d1], [d0, tb - period]] : [[ta, Math.min(tb, d1)]];
            chain = [];
            for (const [r0, r1] of runs) {
                if (r1 - r0 <= UNIT_ZERO * period) continue;
                let part: TrimChain | null = c.degree <= 3 ? nurbsCurveBeziers(c, r0, r1) : null;
                if (!part) {
                    const knots = [...new Set(c.knots)].filter((k) => k > r0 && k < r1).map((k) => (k - r0) / (r1 - r0));
                    const uvAt = (f: number): [number, number] => { const x = nurbsCurvePoint(c, r0 + (r1 - r0) * f); return [x[0], x[1]]; };
                    part = fitUvChain(uvAt, (f) => S(uvAt(f)), nurbs, [0, ...knots, 1], fitTol, this.fitAim());
                }
                if (!part) return null;
                chain.push(...part);
            }
            if (!chain.length) return null;
        }
        // Its ends on the vertices, else it is not this edge's pcurve here.
        if (dist(S(chainStart(chain)), P) > fitTol || dist(S(chainEnd(chain)), Q) > fitTol) return null;
        if (form) {
            // Into the NURBS form's parameters: a parameter line stays one (the map acts on each parameter alone); any other run is fitted.
            const a0 = chainStart(chain), a1 = chainEnd(chain);
            const native = chain;
            if (chain.length === 1 && 'line' in pc && (Math.abs(a0[0] - a1[0]) <= UNIT_ZERO * Math.max(1, Math.abs(a0[0])) || Math.abs(a0[1] - a1[1]) <= UNIT_ZERO * Math.max(1, Math.abs(a0[1])))) {
                chain = [straight(to(a0), to(a1))];
            } else {
                const at = (f: number): [number, number] => {
                    const x = Math.min(native.length - UNIT_ZERO, Math.max(0, f * native.length)), k = Math.floor(x);
                    const q = bezierPoint(native[k], x - k);
                    return [q[0], q[1]];
                };
                const fitted = fitUvChain((f) => to(at(f)), (f) => S(at(f)), nurbs, native.map((_, k) => k / native.length).concat(1), fitTol, this.fitAim());
                if (!fitted) return null;
                chain = fitted;
            }
        }
        const Sf = (x: readonly number[]) => nurbsSurfacePoint(nurbs, x[0], x[1]);
        // A writer's pcurve may stray from its edge by the edge's own tolerance, which STEP does not carry: then
        // the edge itself is carried onto the surface, each point's inversion started from the pcurve's.
        const e = this.edges[t.edge], [d0, d1] = e.domain;
        const edgeAt = (f: number) => e.pointAt(sameSense ? d0 + (d1 - d0) * f : d1 - (d1 - d0) * f) as Vec3;
        const guide = chain;
        const guideAt = (f: number): [number, number] => {
            const x = Math.min(guide.length - UNIT_ZERO, Math.max(0, f * guide.length)), k = Math.floor(x);
            const q = bezierPoint(guide[k], x - k);
            return [q[0], q[1]];
        };
        if (!e.isLinear() && chainOffEdge(chain, Sf, e, fitTol / 2)) {
            const uvAt = (f: number): [number, number] => invertOn(nurbs, edgeAt(f), guideAt(f)).uv;
            const knots = e.nurbs ? [...new Set(e.nurbs.knots)].filter((k) => k > d0 && k < d1).map((k) => (k - d0) / (d1 - d0)) : [];
            const breaks = [0, ...(sameSense ? knots : knots.map((k) => 1 - k).reverse()), 1];
            const fitted = fitUvChain(uvAt, edgeAt, nurbs, breaks, fitTol, this.fitAim());
            if (!fitted) return null;
            chain = fitted;
        }
        // From the curve's direction to the trim's.
        return sameSense === t.rev ? reverseChain(chain) : chain;
    }

    /**
     * A trim with no pcurve: its edge carried onto the surface point by
     * point (each inversion started from the last), fitted as cubic pieces.
     * On a surface that closes, the walk is unwrapped across the seam, and
     * each copy of it that lies in the domain is a candidate (a seam's two
     * sides); one that crosses the seam is cut there ({@link acrossSeam}).
     */
    private inverseChain(t: ShellTrim, type: string, nurbs: ImportNurbsSurface, closedU: boolean, closedV: boolean, fitTol: number, steps?: number): TrimChain[] {
        const c = this.edges[t.edge], [d0, d1] = c.domain;
        const [u0, u1, v0, v1] = nurbsDomain(nurbs);
        const pu = u1 - u0, pv = v1 - v0, gapU = STEP_UV_GAP_REL * pu, gapV = STEP_UV_GAP_REL * pv;
        const tAt = (f: number) => (t.rev ? d1 - (d1 - d0) * f : d0 + (d1 - d0) * f);
        const edgeAt = (f: number) => c.pointAt(tAt(f)) as Vec3;
        /** Into the domain, for an inversion's start (the walk's, from past a seam: the same point's copy, not the seam, ABC 00067529); and back to the copy nearest `ref`; at a pole (any `u` is the point) `ref`'s `u`, the trim's own as it comes in. Beside a pole an edge passing a hair off it swings `u` by up to half a turn: `uvAt` keeps the walk's `u` where it is the same point within `hold` (below). */
        const inDomain = (x: [number, number], wrap = false): [number, number] => [Math.min(u1, Math.max(u0, wrap && closedU ? wrapInto(x[0], u0, u1) : x[0])), Math.min(v1, Math.max(v0, wrap && closedV ? wrapInto(x[1], v0, v1) : x[1]))];
        const poles = poleSides(nurbs), atPole = (x: [number, number]) => poles.some((pv0) => Math.abs(x[1] - pv0) <= PARAM_RESOLUTION * pv);
        const nearest = (x: [number, number], ref: [number, number]): [number, number] => [
            atPole(x) ? ref[0] : closedU ? x[0] + pu * Math.round((ref[0] - x[0]) / pu) : x[0], closedV ? x[1] + pv * Math.round((ref[1] - x[1]) / pv) : x[1],
        ];
        const walkAt = (n: number) => { const w: [number, number][] = []; for (let i = 0; i <= n; i++) {
            const p = edgeAt(i / n), prev = w[i - 1];
            let r = invertOn(nurbs, p, prev && inDomain(prev, true), [closedU, closedV]);
            if (r.d > fitTol && i > 0) r = invertOn(nurbs, p, undefined, [closedU, closedV]);
            if (r.d > this.capTol()) throw new StepUnsupported(type, sentences(say('step-why.edge-off-surface', { distance: r.d })));
            w.push(prev ? nearest(r.uv, prev) : r.uv);
        } return w; };
        // Dense (a helix winds many turns); on a surface with a pole plain first, dense only where that misses turns (ABC 00062345).
        const dn = trimSteps(c), pn = Math.min(dn, STEP_TRIM_SAMPLES), [fa, fb] = steps ? [steps, steps] : poles.length ? [pn, dn] : [dn, pn]; let n = fa, walk: [number, number][]; try { walk = walkAt(n); } catch (e) { if (fb === fa) throw e; walk = walkAt(n = fb); }
        // An end at a pole or a hair off it (ABC 00062345: 1e-7 off an offset surface's pole; a quarter of the fit tolerance) takes its neighbor's `u`.
        const hold = Math.max(this.poleTol(), fitTol / 4), polePts = poles.map((pv0) => nurbsSurfacePoint(nurbs, u0, pv0));
        const byPole = (x: [number, number]) => atPole(x) || polePts.some((q) => dist(q, nurbsSurfacePoint(nurbs, x[0], x[1])) <= hold);
        const dense = !steps && poles.length && n < dn ? (() => { try { return walkAt(dn); } catch { return walk; } })() : walk, travel = (w: [number, number][], k: 0 | 1) => w.reduce((t, x, i) => (i && !byPole(x) && !byPole(w[i - 1]) ? t + x[k] - w[i - 1][k] : t), 0);
        if ((closedU && Math.abs(travel(dense, 0) - travel(walk, 0)) >= pu / 2) || (closedV && Math.abs(travel(dense, 1) - travel(walk, 1)) >= pv / 2)) { walk = dense; n = dn; }
        if (n > 0 && byPole(walk[0])) walk[0] = [walk[1][0], walk[0][1]];
        if (n > 0 && byPole(walk[n])) walk[n] = [walk[n - 1][0], walk[n][1]];
        const shifts: [number, number][] = [];
        for (const su of closedU ? [0, pu, -pu] : [0]) for (const sv of closedV ? [0, pv, -pv] : [0]) shifts.push([su, sv]);
        const fits = shifts.filter(([su, sv]) => walk.every(([u, v]) => u + su >= u0 - gapU && u + su <= u1 + gapU && v + sv >= v0 - gapV && v + sv <= v1 + gapV));
        const knots = c.nurbs ? [...new Set(c.nurbs.knots)].filter((k) => k > d0 && k < d1).map((k) => (k - d0) / (d1 - d0)) : [];
        const breaks = [0, ...(t.rev ? knots.map((k) => 1 - k).reverse() : knots), 1];
        if (!fits.length) return [this.acrossSeam(walk, breaks, edgeAt, nurbs, closedU, closedV, type, fitTol)];
        return fits.map(([su, sv]) => {
            // The walk read between its samples: a line's walk has only its ends and middle, and the
            // nearest of those may be a pole (a cone's apex), where an inversion started can run anywhere.
            const guide = (f: number): [number, number] => {
                const x = Math.min(n, Math.max(0, f * n)), i = Math.min(n - 1, Math.floor(x)), w = x - i, a = walk[i], b = walk[i + 1];
                return [a[0] + (b[0] - a[0]) * w + su, a[1] + (b[1] - a[1]) * w + sv];
            };
            const uvAt = (f: number): [number, number] => {
                const g = guide(f);
                const x = nearest(invertOn(nurbs, edgeAt(f), inDomain(g), [closedU, closedV]).uv, g), held: [number, number] = [g[0], x[1]];
                const uv = poles.length && dist(nurbsSurfacePoint(nurbs, held[0], held[1]), nurbsSurfacePoint(nurbs, x[0], x[1])) <= hold ? held : x;
                return [Math.min(u1, Math.max(u0, uv[0])), Math.min(v1, Math.max(v0, uv[1]))];
            };
            // Fitted to the edge's projection onto the surface: the edge itself may lie off it, within the fit tolerance.
            const out = fitUvChain(uvAt, (f) => { const q = uvAt(f); return nurbsSurfacePoint(nurbs, q[0], q[1]); }, nurbs, breaks, fitTol, this.fitAim());
            if (!out) throw new StepUnsupported(type, sentences(say('step-why.trim-not-fit', { tolerance: fitTol })));
            return out;
        });
    }

    /**
     * A trim with no pcurve that crosses the seam of a surface closed one
     * way (a ring round a band, or a run over the seam): its walk (from
     * {@link inverseChain}) cut where it crosses, each run fitted in the
     * copy of the domain it lies in, so the chain jumps across the domain
     * at the seam, as a pcurve's run round a closed surface does
     * ({@link pcurveChain}); the shell's seam cut parts the face there.
     */
    private acrossSeam(
        walk: readonly [number, number][], breaks: readonly number[], edgeAt: (f: number) => Vec3,
        nurbs: ImportNurbsSurface, closedU: boolean, closedV: boolean, type: string, fitTol: number,
    ): TrimChain {
        if (closedU === closedV) throw new StepUnsupported(type, sentences(say('step-why.trim-across-seam-closed-surface')));
        const [u0, u1, v0, v1] = nurbsDomain(nurbs);
        const k = closedU ? 0 : 1, lo = closedU ? u0 : v0, per = closedU ? u1 - u0 : v1 - v0;
        const n = walk.length - 1;
        /** The trim's `(u, v)` at `f`, unwrapped: the copy nearest the walk there. */
        const unwrapped = (f: number): [number, number] => {
            const x = Math.min(n - UNIT_ZERO, Math.max(0, f * n)), i = Math.floor(x), a = walk[i], b = walk[i + 1], w = x - i;
            const g: [number, number] = [a[0] + (b[0] - a[0]) * w, a[1] + (b[1] - a[1]) * w];
            const start: [number, number] = [Math.min(u1, Math.max(u0, closedU ? wrapInto(g[0], u0, u1) : g[0])), Math.min(v1, Math.max(v0, closedV ? wrapInto(g[1], v0, v1) : g[1]))];
            const uv = invertOn(nurbs, edgeAt(f), start, [closedU, closedV]).uv;
            uv[k] += per * Math.round((g[k] - uv[k]) / per);
            return uv;
        };
        const cell = (x: number) => Math.floor((x - lo) / per);
        // The crossings: each a fraction found by bisection between the samples either side.
        const cuts: number[] = [0];
        for (let i = 0; i < n; i++) {
            const ca = cell(walk[i][k]), cb = cell(walk[i + 1][k]);
            if (ca === cb) continue;
            if (Math.abs(ca - cb) !== 1) throw new StepUnsupported(type, sentences(say('step-why.trim-across-seam-closed-surface')));
            const seam = lo + per * Math.max(ca, cb), rising = cb > ca;
            let a = i / n, b = (i + 1) / n;
            for (let it = 0; it < STEP_SEAM_BISECTIONS; it++) {
                const m = (a + b) / 2;
                if ((unwrapped(m)[k] < seam) === rising) a = m; else b = m;
            }
            cuts.push((a + b) / 2);
        }
        cuts.push(1);
        const chain: TrimChain = [];
        for (let r = 0; r + 1 < cuts.length; r++) {
            const fa = cuts[r], fb = cuts[r + 1];
            if (fb - fa <= UNIT_ZERO) continue;
            const shift = -per * cell(unwrapped((fa + fb) / 2)[k]);
            const at = (g: number): [number, number] => {
                const uv = unwrapped(fa + (fb - fa) * g);
                uv[k] += shift;
                return [Math.min(u1, Math.max(u0, uv[0])), Math.min(v1, Math.max(v0, uv[1]))];
            };
            const inner = breaks.filter((x) => x > fa && x < fb).map((x) => (x - fa) / (fb - fa));
            const part = fitUvChain(at, (g) => { const q = at(g); return nurbsSurfacePoint(nurbs, q[0], q[1]); }, nurbs, [0, ...inner, 1], fitTol, this.fitAim());
            if (!part) throw new StepUnsupported(type, sentences(say('step-why.trim-not-fit', { tolerance: fitTol })));
            chain.push(...part);
        }
        return chain;
    }

    /**
     * A trim that is not a parameter line, fitted as cubic pieces in
     * `(u, v)` (Hermite, the ends and their tangents the trim's own), one
     * or more per knot span of the edge, halved until the surface's image
     * of each lies within a quarter of `fitTol` of the edge.
     */
    private fitTrim(
        t: ShellTrim, s: RevolvedSurface, nurbs: ImportNurbsSurface,
        toU: (theta: number) => number, toV: (m: number) => number, q: Sample[], fitTol: number, wrap: [number | undefined, number | undefined] = [undefined, undefined],
    ): TrimChain {
        const c = this.edges[t.edge], [d0, d1] = c.domain;
        const tAt = (f: number) => (t.rev ? d1 - (d1 - d0) * f : d0 + (d1 - d0) * f);
        /** The trim's θ (unwrapped along the loop) and m at fraction `f`, each taken nearest the loop's sample there. */
        const refAt = (f: number) => q[Math.min(q.length - 1, Math.max(0, Math.round(f * (q.length - 1))))];
        const local = (f: number): [number, number] => {
            const ref = refAt(f), l = s.local(c.pointAt(tAt(f)) as Vec3);
            return [ref.theta + wrapPi(l.theta - ref.theta), s.periodicM ? ref.m + wrapPi(l.m - ref.m) : l.m];
        };
        // Fitted between the edge's own knots: its parameter's speed may jump at one.
        const knots = c.nurbs ? [...new Set(c.nurbs.knots)].filter((k) => k > d0 && k < d1).map((k) => (k - d0) / (d1 - d0)) : [];
        const breaks = [0, ...(t.rev ? knots.map((k) => 1 - k).reverse() : knots), 1];
        // The runs of the trim within one turn each way: the whole of it, or (wrapped, {@link curvedInput}) its pieces
        // between where its θ crosses the seam at `wrap[0]` or its m the tube's seam at `wrap[1]`.
        const runs = seamRuns(q, local, wrap, s.type);
        // Fitted to the edge's projection onto the surface, as {@link inverseChain} is: the edge may lie off it
        // within the body's tolerance cap (ADR-126 D2), and the trim's deviation from it is its edge's tolerance.
        let off = 0;
        const chain: TrimChain = [];
        for (const { fa, fb, shift } of runs) {
            const at = (g: number) => fa + (fb - fa) * g;
            const uvAt = (g: number): [number, number] => { const [theta, m] = local(at(g)); return [toU(theta + shift[0]), toV(m + shift[1])]; };
            const onSurface = (g: number): Vec3 => {
                const x = uvAt(g), p = nurbsSurfacePoint(nurbs, x[0], x[1]);
                off = Math.max(off, dist(p, c.pointAt(tAt(at(g))) as Vec3));
                return p;
            };
            const inner = breaks.filter((x) => x > fa && x < fb).map((x) => (x - fa) / (fb - fa));
            const out = fitUvChain(uvAt, onSurface, nurbs, [0, ...inner, 1], fitTol, this.fitAim());
            if (off > this.capTol()) throw new StepUnsupported(s.type, sentences(say('step-why.edge-off-surface', { distance: off })));
            if (!out) throw new StepUnsupported(s.type, sentences(say('step-why.trim-not-fit', { tolerance: fitTol })));
            chain.push(...out);
        }
        return chain;
    }
}

function maxRho(face: CurvedFace): number {
    let r = 0;
    for (const l of face.loops) for (const run of l.samples) for (const q of run) r = Math.max(r, face.surface.local(q.p).rho);
    return r;
}

/**
 * The two loops of a band round a closed surface ({@link StepBrep}'s
 * `seamBand`): the only two that go once round the axis, the opposite
 * ways; any others are holes in it. `null` for another face.
 */
function windingLoops(face: CurvedFace): [number, number] | null {
    const w = face.loops.map((l, k) => ({ k, t: loopTurn(l) })).filter((x) => Math.abs(x.t) > Math.PI);
    return w.length === 2 && Math.sign(w[0].t) !== Math.sign(w[1].t) ? [w[0].k, w[1].k] : null;
}
