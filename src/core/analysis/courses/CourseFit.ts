/**
 * Course fitting, slice 3 (plan 113 §3): cover a skin
 * region with paper courses within a deviation bound.
 *
 * Each course touches the skin along a plane section and flares off it
 * along the skin's conjugate rulings (`CourseDevelopable.ts`). Its width
 * is the most the bound allows, `sqrt(2·bound/|κₙ|)` across the course,
 * as an estimate that seeds the search; the width is then shrunk until
 * the MEASURED deviation (every sample of every piece projected onto the
 * skin) is at or under the bound. The next section plane goes where this
 * course's flare, less the lap, ends. Nothing is returned over the bound.
 *
 * Which way a course flares is set once for the region, from the sign of
 * the skin's curvature across the courses: where the skin is convex
 * across (the flare stands in front of it), courses hang DOWN from their
 * edge and lap over the course below, like shingles; where it is concave
 * (the flare passes behind), they stand UP from their edge and tuck behind
 * the course above. Either way the upper course is in front at a lap. A
 * region that is convex in one place and concave in another by more than
 * the lap can absorb is refused (`course-fit.lap-clash`).
 *
 * Pure geometry: the verb builds the faces.
 * @internal
 */
import { Vector3 } from '../../math/linear';
import type { Face, HalfEdgeMesh } from '../../half-edge/HalfEdgeMesh';
import { tessellateFaceBoundary } from '../../half-edge/EdgeTessellation';
import {
    COURSE_DEVIATION_SAMPLES_T,
    COURSE_CLASH_SHARE,
    COURSE_DRIFT_SHARES,
    COURSE_END_BLEND_REL,
    COURSE_DEVIATION_SAMPLES_V,
    COURSE_MAX_COURSES,
    COURSE_WIDTH_SEARCH_STEPS,
    NORMAL_OFFSET_COS,
    PARAM_BORDER_REL,
    SECTION_FIT_REL,
} from '../../math/tolerances/courses';
import { fitSectionEdge, projectToSkinNear, readSkin, sectionPolylines, skinNormal, type CourseEdge, type Skin, type SkinPoint } from './CourseSection';
import { closingCourse } from './CourseClose';
import { courseChain, piecePoint, ruleEdge, type CourseChain, type CourseNode, type CourseRefusal, type RuledEdge } from './CourseDevelopable';

/**
 * What the fit takes (plan §1). Lengths in model units.
 * @internal
 */
export interface CourseFitOptions {
    /** Normal of the section planes; courses run across it. Default `+Z`. */
    up?: Vector3;
    /** Largest distance from any point of a course to the skin. */
    bound: number;
    /** Narrowest course worth building, along its rulings. */
    minWidth?: number;
    /** Overlap of neighboring courses along `up`. Default `bound`. */
    lap?: number;
    /** Widest course the stock gives (`SheetStock.maxCourseSize(...).width`). */
    maxWidth?: number;
}

/**
 * One stretch of a course: the course's section may cross the region more than once.
 * @internal
 */
export interface CourseStretch {
    ruled: RuledEdge;
    chain: CourseChain;
    maxDeviation: number;
    /** How far the stretch reaches past the skin's outline (its ends overhang the region's sides). */
    overhang: number;
}

/**
 * A course's report (plan §1).
 * @internal
 */
export interface CourseReport {
    index: number;
    /** The section plane, along `up`. */
    planeOffset: number;
    hang: 'down' | 'up';
    width: { min: number; max: number };
    maxDeviation: number;
    /** How far the course reaches past the skin's outline at the region's sides. */
    overhang: number;
    pieces: { cones: number; cylinders: number; planes: number };
    /** Panels the course is cut into (1 where the skin does not twist). */
    panels: number;
}

/**
 * One fitted course.
 * @internal
 */
export interface FittedCourse {
    stretches: CourseStretch[];
    report: CourseReport;
}

/**
 * The refusal codes of the fit (plan §1).
 * @internal
 */
export type CourseFitCode =
    | CourseRefusal['code']
    | 'course-fit.not-a-surface'
    | 'course-fit.too-curved'
    | 'course-fit.bound-exceeded'
    | 'course-fit.lap-clash'
    | 'course-fit.no-section';

/**
 * A refusal: the skin is not covered, and why.
 * @internal
 */
export interface CourseFitRefusal {
    ok: false;
    code: CourseFitCode;
    reason: string;
    course?: number;
    at?: Vector3;
}

/**
 * A covered skin.
 * @internal
 */
export interface CourseFitResult {
    ok: true;
    courses: FittedCourse[];
    up: Vector3;
    bound: number;
}

/** The skin's extent along `up`, from its faces' outlines. */
function extentAlong(mesh: HalfEdgeMesh, faces: readonly Face[], up: Vector3): { lo: number; hi: number } {
    let lo = Infinity, hi = -Infinity;
    for (const f of faces) {
        for (const p of tessellateFaceBoundary(mesh, f).points) {
            const h = p.dot(up);
            lo = Math.min(lo, h);
            hi = Math.max(hi, h);
        }
    }
    return { lo, hi };
}

/** The skin's outline as segments, for the direction of the outline where a course ends. */
function outlineSegments(mesh: HalfEdgeMesh, faces: readonly Face[]): Array<[Vector3, Vector3]> {
    const segs: Array<[Vector3, Vector3]> = [];
    for (const f of faces) {
        const pts = tessellateFaceBoundary(mesh, f).points;
        for (let i = 0; i < pts.length; i++) segs.push([pts[i], pts[(i + 1) % pts.length]]);
    }
    return segs;
}

/** The outline's unit direction nearest `p`. */
function outlineDirectionAt(segs: ReadonlyArray<[Vector3, Vector3]>, p: Vector3): Vector3 | null {
    let best: Vector3 | null = null, bestD = Infinity;
    const tmp = new Vector3();
    for (const [a, b] of segs) {
        const ab = b.clone().sub(a);
        const L2 = ab.lengthSq();
        if (!(L2 > 0)) continue;
        const t = Math.min(1, Math.max(0, tmp.subVectors(p, a).dot(ab) / L2));
        const d = a.clone().addScaledVector(ab, t).distanceTo(p);
        if (d < bestD) { bestD = d; best = ab.normalize(); }
    }
    return best;
}

/**
 * A course's measured distance to the skin: `deviation`, the largest over
 * its samples that lie over the skin (their nearest skin point is inside
 * the skin's domain, or the offset is along the skin's normal), and
 * `overhang`, the largest distance a sample reaches past the skin's
 * outline (its nearest point is on the domain's border, off the normal).
 * @internal
 */
export interface CourseDistance {
    deviation: number;
    overhang: number;
}

/** Whether a projection landed on its surface's domain border with the offset off the normal. */
function pastOutline(q: Vector3, r: SkinPoint & { dist: number }): boolean {
    const s = r.face.surf;
    const eu = PARAM_BORDER_REL * (s.u1 - s.u0), ev = PARAM_BORDER_REL * (s.v1 - s.v0);
    const onBorder = (!s.closedU && (r.u <= s.u0 + eu || r.u >= s.u1 - eu)) || r.v <= s.v0 + ev || r.v >= s.v1 - ev;
    if (!onBorder || !(r.dist > 0)) return false;
    const off = q.clone().sub(r.p);
    return Math.abs(off.dot(skinNormal(r))) < NORMAL_OFFSET_COS * off.length();
}

/**
 * The stretch's measured distance to the skin.
 * @internal
 */
export function measureDistance(skin: Skin, ruled: RuledEdge, chain: CourseChain): CourseDistance {
    let deviation = 0, overhang = 0;
    chain.pieces.forEach((p, i) => {
        let rowSeed: SkinPoint = ruled.nodes[i].at;
        for (let b = 0; b <= COURSE_DEVIATION_SAMPLES_V; b++) {
            let seed = rowSeed;
            for (let a = 0; a <= COURSE_DEVIATION_SAMPLES_T; a++) {
                const q = piecePoint(p, a / COURSE_DEVIATION_SAMPLES_T, b / COURSE_DEVIATION_SAMPLES_V);
                const r = projectToSkinNear(skin, q, seed);
                seed = r;
                if (a === 0) rowSeed = r;
                if (pastOutline(q, r)) overhang = Math.max(overhang, r.dist);
                else deviation = Math.max(deviation, r.dist);
            }
        }
    });
    return { deviation, overhang };
}

/**
 * The stretch's largest measured deviation over the skin.
 * @internal
 */
export function measureDeviation(skin: Skin, ruled: RuledEdge, chain: CourseChain): number {
    return measureDistance(skin, ruled, chain).deviation;
}

/**
 * One course's stretch at a plane: rulings, then the widest chain within
 * the bound. Where the skin twists, the share of the budget a panel may
 * drift trades the course's width against its panels' length: each share
 * of `COURSE_DRIFT_SHARES` is tried and the one with the fewest panels for
 * the rise it covers kept (plan §3.5).
 */
function fitStretch(
    skin: Skin,
    ruled: RuledEdge,
    side: number,
    up: Vector3,
    room: number,
    opts: Required<Pick<CourseFitOptions, 'bound'>> & CourseFitOptions,
): CourseStretch | CourseFitRefusal {
    let best: { s: CourseStretch; score: number } | undefined;
    let first: CourseFitRefusal | undefined;
    for (const share of COURSE_DRIFT_SHARES) {
        const s = fitStretchAt(skin, ruled, side, up, room, opts, share);
        if ('ok' in s) { first ??= s; continue; }
        let rise = Infinity;
        s.chain.widths.forEach((w, i) => { rise = Math.min(rise, w * Math.abs(s.chain.rulings[i].dot(up))); });
        const score = s.chain.chains.length / rise;
        if (!best || score < best.score) best = { s, score };
        // No panel joint: the skin does not twist here, and the share does not matter.
        if (s.chain.chains.length === 1) break;
    }
    return best?.s ?? first!;
}

/** {@link fitStretch} at one drift share. */
function fitStretchAt(
    skin: Skin,
    ruled: RuledEdge,
    side: number,
    up: Vector3,
    room: number,
    opts: Required<Pick<CourseFitOptions, 'bound'>> & CourseFitOptions,
    share: number,
): CourseStretch | CourseFitRefusal {
    const budget = opts.bound * (1 - SECTION_FIT_REL);
    // A panel joint where the course's ruling drifts off the skin's by this
    // much at its far edge (only where the skin twists, plan §3.5).
    const drift = share * budget;
    // The width profile is linear in the start width: read it at 1.
    const unit = courseChain(ruled, 1, drift);
    let w0 = Infinity;
    if (unit.ok) {
        ruled.nodes.forEach((n, i) => {
            const rho = unit.widths[i];
            const k = Math.abs(n.kappa);
            if (k > 0) w0 = Math.min(w0, Math.sqrt((2 * budget) / k) / rho);
            // Where the skin curves the other way across (the flare passes to
            // the far side of its neighbor), keep the flare within the clash
            // allowance there.
            const wrong = side < 0 ? n.kappa > 0 : n.kappa < 0;
            if (wrong && k > 0) w0 = Math.min(w0, Math.sqrt((2 * COURSE_CLASH_SHARE * opts.bound) / k) / rho);
            if (opts.maxWidth !== undefined) w0 = Math.min(w0, opts.maxWidth / rho);
            // Keep the flare on the skin: its rise may not pass the region's end.
            const rise = side * unit.rulings[i].dot(up);
            if (rise > 0) w0 = Math.min(w0, room / (rise * rho));
        });
    } else {
        // The rulings meet within a unit width already: start below it.
        w0 = Math.min(1, room);
    }
    if (!Number.isFinite(w0)) w0 = room;
    let chain: CourseChain | CourseRefusal = courseChain(ruled, w0, drift);
    // Shrink past an edge of regression, then to the measured bound.
    for (let step = 0; step < COURSE_WIDTH_SEARCH_STEPS && !chain.ok; step++) {
        w0 /= 2;
        chain = courseChain(ruled, w0, drift);
    }
    if (!chain.ok) return chain;
    let dist = measureDistance(skin, ruled, chain);
    let dev = dist.deviation;
    for (let step = 0; step < COURSE_WIDTH_SEARCH_STEPS && dev > opts.bound; step++) {
        // Stand-off grows as the square of the width.
        w0 *= Math.sqrt(budget / dev);
        const next = courseChain(ruled, w0, drift);
        if (!next.ok) return next;
        chain = next;
        dist = measureDistance(skin, ruled, chain);
        dev = dist.deviation;
    }
    if (dev > opts.bound) {
        return { ok: false, code: 'course-fit.bound-exceeded', reason: `The course stands ${fmtLen(dev)} off the skin at its narrowest width; the bound is ${fmtLen(opts.bound)}.`, at: ruled.nodes[0].at.p.clone() };
    }
    return { ruled, chain, maxDeviation: dev, overhang: dist.overhang };
}

function fmtLen(x: number): string {
    return x.toPrecision(3);
}

/**
 * Cover the skin `faces` with courses (plan §3). A refusal leaves nothing
 * fitted; it names the course and the point that set it.
 * @internal
 */
export function fitCourses(mesh: HalfEdgeMesh, faces: readonly Face[], options: CourseFitOptions): CourseFitResult | CourseFitRefusal {
    const up = (options.up ?? new Vector3(0, 0, 1)).clone().normalize();
    const bound = options.bound;
    const lap = options.lap ?? bound;
    if (!(bound > 0)) return { ok: false, code: 'course-fit.bound-exceeded', reason: 'The deviation bound must be positive.' };
    const skin = readSkin(mesh, faces);
    if (typeof skin === 'string') return { ok: false, code: 'course-fit.not-a-surface', reason: skin };
    const { lo, hi } = extentAlong(mesh, faces, up);
    const outline = outlineSegments(mesh, faces);
    const inset = SECTION_FIT_REL * bound;
    const sectionAt = (h: number) => {
        const plane = { point: up.clone().multiplyScalar(h), normal: up.clone() };
        const polys = sectionPolylines(mesh, skin, plane);
        if (typeof polys === 'string') return polys;
        const edges = [];
        for (const poly of polys) {
            const e = fitSectionEdge(skin, poly, plane, SECTION_FIT_REL * bound);
            if (typeof e === 'string') return e;
            edges.push(e);
        }
        return edges;
    };

    // Which way the courses flare: read the curvature across at the middle section.
    const midEdges = sectionAt((lo + hi) / 2);
    if (typeof midEdges === 'string') return { ok: false, code: 'course-fit.no-section', reason: midEdges };
    if (midEdges.length === 0) return { ok: false, code: 'course-fit.no-section', reason: 'The section planes miss the skin; check the course direction.' };
    let kSum = 0;
    for (const e of midEdges) {
        const r = ruleEdge(skin, e, up.clone().negate());
        if ('ok' in r) return { ok: false, code: r.code, reason: r.reason, at: r.at };
        for (const n of r.nodes) kSum += n.kappa;
    }
    // κ < 0 (against the front): the skin curves away from its front, the
    // flare stands in front: hang down. Otherwise stand up.
    const hang: 'down' | 'up' = kSum <= 0 ? 'down' : 'up';
    const side = hang === 'down' ? -1 : 1;
    const sideVec = up.clone().multiplyScalar(side);

    // The closing course over the region's last stretch: one per near
    // edge, paired with the far section's edge nearest it, each within the
    // bound and the stock's width; `null` where any is not.
    const closeRegion = (near: readonly CourseEdge[], farH: number): CourseStretch[] | null => {
        const far = sectionAt(farH);
        if (typeof far === 'string' || far.length !== near.length) return null;
        const mid = (e: CourseEdge) => e.nodes[e.nodes.length >> 1].p;
        const out: CourseStretch[] = [];
        for (const e of near) {
            const f = far.reduce((b, c) => (mid(c).distanceTo(mid(e)) < mid(b).distanceTo(mid(e)) ? c : b));
            const closed = closingCourse(skin, e, f, lap, (r, c) => measureDistance(skin, r, c).deviation, bound);
            if (!closed) return null;
            if (options.maxWidth !== undefined && closed.chain.widths.some((w) => w > options.maxWidth!)) return null;
            const { ruled, chain } = closed;
            const { overhang } = measureDistance(skin, ruled, chain);
            if (overhang > bound) return null;
            out.push({ ruled, chain, maxDeviation: closed.deviation, overhang });
        }
        return out;
    };

    const courses: FittedCourse[] = [];
    let lastRise = 0;
    let h = hang === 'down' ? hi - inset : lo + inset;
    const end = hang === 'down' ? lo : hi;
    while (courses.length < COURSE_MAX_COURSES) {
        const edges = sectionAt(h);
        if (typeof edges === 'string') return { ok: false, code: 'course-fit.no-section', reason: edges, course: courses.length };
        if (edges.length === 0) break;
        const room = Math.abs(h - end);
        // Near the end, a course touching the skin along both its edges
        // (`CourseClose.ts`) closes the region onto its outline.
        const closing = courses.length > 0 && room <= 2 * lastRise ? closeRegion(edges, end - side * inset) : null;
        const stretches: CourseStretch[] = closing ?? [];
        for (const e of closing ? [] : edges) {
            const ends = e.closed ? undefined : {
                start: outlineDirectionAt(outline, e.nodes[0].p),
                end: outlineDirectionAt(outline, e.nodes[e.nodes.length - 1].p),
                blend: COURSE_END_BLEND_REL * skin.scale,
            };
            const ruled = ruleEdge(skin, e, sideVec, ends);
            if ('ok' in ruled) return { ok: false, code: ruled.code, reason: ruled.reason, course: courses.length, at: ruled.at };
            const s = fitStretch(skin, ruled, side, up, room, { ...options, bound });
            if ('ok' in s) return { ...s, course: courses.length };
            // Lap clash: where the skin curves the other way across, the
            // flare there goes to the other side of the neighbor.
            for (let i = 0; i < ruled.nodes.length; i++) {
                const n = ruled.nodes[i];
                const wrong = hang === 'down' ? n.kappa > 0 : n.kappa < 0;
                const standOff = 0.5 * Math.abs(n.kappa) * s.chain.widths[i] ** 2;
                if (wrong && standOff > COURSE_CLASH_SHARE * bound * (1 + SECTION_FIT_REL)) {
                    return {
                        ok: false, code: 'course-fit.lap-clash', course: courses.length, at: n.at.p.clone(),
                        reason: 'The skin is convex across the courses in one place and concave in another; select the two parts separately.',
                    };
                }
            }
            stretches.push(s);
        }
        // How far this course reaches along `up`: its least rise.
        let rise = Infinity;
        let minW = Infinity, maxW = 0, dev = 0, overhang = 0;
        const counts = { cones: 0, cylinders: 0, planes: 0 };
        let panels = 0;
        let narrowAt: Vector3 | undefined;
        let narrowNode: CourseNode | undefined;
        for (const s of stretches) {
            s.chain.widths.forEach((w, i) => {
                rise = Math.min(rise, w * Math.abs(s.chain.rulings[i].dot(up)));
                if (w < minW) { minW = w; narrowAt = s.ruled.nodes[i].at.p; narrowNode = s.ruled.nodes[i]; }
                maxW = Math.max(maxW, w);
            });
            dev = Math.max(dev, s.maxDeviation);
            overhang = Math.max(overhang, s.overhang);
            panels += s.chain.chains.length;
            for (const p of s.chain.pieces) {
                if (p.strip.pieceClass === 'plane') counts.planes++;
                else if (p.apex) counts.cones++;
                else counts.cylinders++;
            }
        }
        const minWidth = options.minWidth ?? 0;
        // The last course: what it leaves uncovered at the far end is under the lap.
        const reachesEnd = closing !== null || rise >= room - lap;
        if (minW < minWidth || (!reachesEnd && rise <= 2 * lap)) {
            const why = narrowNode && !narrowNode.conjugate
                ? 'the section runs close to a direction in which the skin does not bend (a saddle’s straight row), so no course touches it there; try another course direction'
                : 'the skin bends too sharply across the course';
            return {
                ok: false, code: 'course-fit.too-curved', course: courses.length, at: narrowAt?.clone(),
                reason: `Within ${fmtLen(bound)} a course can be only ${fmtLen(minW)} wide here${minWidth > 0 ? `, under the ${fmtLen(minWidth)} minimum` : `, too narrow to lap by ${fmtLen(lap)}`}: ${why}.`,
            };
        }
        courses.push({
            stretches,
            report: { index: courses.length, planeOffset: h, hang, width: { min: minW, max: maxW }, maxDeviation: dev, overhang, pieces: counts, panels },
        });
        if (reachesEnd) break;
        lastRise = rise;
        h += side * (rise - lap);
    }
    if (courses.length === 0) return { ok: false, code: 'course-fit.no-section', reason: 'No section plane meets the skin.' };
    // Number the courses bottom to top.
    if (hang === 'down') courses.reverse();
    courses.forEach((c, i) => { c.report.index = i; });
    return { ok: true, courses, up, bound };
}
