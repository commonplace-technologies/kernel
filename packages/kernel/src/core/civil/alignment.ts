/**
 * An alignment built from IFC 4.3 design parameters (or, through the IFC
 * reader, from its curve segments): the horizontal layout evaluated by
 * distance along, with stationing and the inverse, the station and offset
 * of a point.
 */
import { headingRadians } from './segment';
import { toDegrees } from '../math/Degrees';
import type { Point3 } from '../half-edge/KernelQuery';
import { civilRefusal, finite } from './refusal';
import { say } from '../messages/say';
import { horizontalSegments, transitionReadAs, type CantAngles, type HorizontalSegment } from './horizontal';
import type { LedgerEntry } from '../io/generated-import/ledger';
import { sentences } from '../messages/say';
import type { PlanePoint, Segment } from './segment';
import type { Point2 } from '../analysis/Unfolding';
import { Locator, type Located } from './locate';
import { verticalPiece, type ProfilePiece, type ProfilePoint, type VerticalSegment } from './vertical';
import { cantPiece, type CantInput, type CantPiece, type CantPoint } from './cant';
import { APPROXIMATION_REL, REFERENCE_SIZE } from '../math/tolerances/basis';
import * as libm from '../math/fdlibm';

/**
 * A station equation: from `distanceAlong` on, stations count from `station` (`incomingStation` is the station the run before reached there).
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface StationEquation {
    /** The distance along the alignment, in meters, from which the new stationing holds. */
    readonly distanceAlong: number;
    /** The station the run before reached at `distanceAlong`, when the file states it. */
    readonly incomingStation?: number;
    /** The station at `distanceAlong`, from which stations count on. */
    readonly station: number;
}

/**
 * An alignment's design parameters, as `IfcAlignment` states them: the horizontal layout, and optionally the stationing, the profile and the cant.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface AlignmentInput {
    /** The horizontal layout: its segments, in order. */
    readonly horizontal: readonly HorizontalSegment[];
    /** The station at distance 0 (IFC: the stationing referent at the start). Default 0. */
    readonly startStation?: number;
    /** Where the stationing restarts, in order of distance along. */
    readonly stationEquations?: readonly StationEquation[];
    /** The profile: heights over distance along. */
    readonly vertical?: readonly VerticalSegment[];
    /** Cant (superelevation): rail or edge heights left and right. */
    readonly cant?: CantInput;
    /**
     * Cant angles for each horizontal Viennese bend (by segment index). By
     * default they come from `cant` at the bend's two ends, as
     * (right − left)/railHeadDistance (IfcOpenShell 0.9's reading).
     */
    readonly vienneseCant?: (index: number) => CantAngles | undefined;
}

/**
 * A frame on the alignment: origin, unit tangent (with the grade), and left and up turned by the cant.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface Frame {
    /** The point on the alignment, in meters. */
    readonly origin: Point3;
    /** The unit tangent, rising with the grade. */
    readonly tangent: Point3;
    /** The unit vector to the left, turned by the cant. */
    readonly left: Point3;
    /** The unit vector up, turned by the cant. */
    readonly up: Point3;
}

/**
 * Where consecutive profile or cant segments disagree at a join (height or grade; left or right cant): reported, never closed.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface ProfileGap {
    /** Which layout the gap is in: the profile or the cant. */
    readonly layout: 'vertical' | 'cant';
    /** The index of the segment before the gap. */
    readonly after: number;
    /** Where the next segment starts, in meters along the alignment. */
    readonly distanceAlong: number;
    /** The largest disagreement at the join: in position, height or grade for the profile, in left or right cant for the cant. */
    readonly jump: number;
}

/**
 * Where one segment ends and the next starts more than `tolerance` apart: reported, never closed.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface Gap {
    /** The index of the segment before the gap. */
    readonly after: number;
    /** How far apart the two ends are, in meters. */
    readonly distance: number;
    /** How far the direction turns across the gap, in radians. */
    readonly turn: number;
}

interface Piece { from: number; segment: Segment; source: number }

/**
 * The tolerance (meters, radians) under which consecutive segments are taken to meet.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export const JOIN_TOLERANCE = APPROXIMATION_REL * REFERENCE_SIZE;

/**
 * An alignment ready to evaluate: points, frames, stations and offsets by distance along its horizontal layout.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export class Alignment {
    /** The length of the horizontal layout, in meters. */
    readonly length: number;
    /** The station at distance 0. */
    readonly startStation: number;
    /** Where consecutive horizontal segments do not meet. Reported, never closed. */
    readonly gaps: readonly Gap[];
    private readonly pieces: Piece[];
    private readonly equations: StationEquation[];
    private locator: Locator | undefined;
    private readonly profile: ProfilePiece[];
    private readonly cantPieces: CantPiece[];
    /** The distance between the rail heads the cant is given over, in meters, or `undefined` without cant. */
    readonly railHeadDistance: number | undefined;
    /** Where consecutive profile or cant segments disagree at a join. Reported, never closed. */
    readonly profileGaps: readonly ProfileGap[];
    /**
     * What was read other than as the input names it: a clothoid or cubic
     * parabola with the same radius at both ends, which no such curve can
     * hold, is read as a circular arc of that radius (or a straight where
     * both radii are infinite), one entry a segment.
     */
    readonly ledger: readonly LedgerEntry[];

    constructor(input: AlignmentInput) {
        if (!Array.isArray(input.horizontal) || input.horizontal.length === 0) throw civilRefusal('bad-input', say('civil.no-horizontal'));
        this.pieces = [];
        const pgaps: ProfileGap[] = [];
        this.profile = (input.vertical ?? []).map((v, i) => verticalPiece(v, i)).sort((a, b) => a.from - b.from);
        this.cantPieces = (input.cant?.segments ?? []).map((c, i) => cantPiece(c, i)).sort((a, b) => a.from - b.from);
        this.railHeadDistance = input.cant ? finite(input.cant.railHeadDistance, 'cant.railHeadDistance') : undefined;
        if (this.railHeadDistance !== undefined && !(this.railHeadDistance > 0)) throw civilRefusal('bad-input', say('civil.rail-head-distance'));
        for (let k = 1; k < this.profile.length; k++) {
            const a = this.profile[k - 1], b = this.profile[k];
            const pa = a.at(a.length), pb = b.at(0);
            const jump = Math.max(Math.abs(a.from + a.length - b.from), Math.abs(pa.height - pb.height), Math.abs(pa.grade - pb.grade));
            if (jump > JOIN_TOLERANCE) pgaps.push({ layout: 'vertical', after: k - 1, distanceAlong: b.from, jump });
        }
        for (let k = 1; k < this.cantPieces.length; k++) {
            const a = this.cantPieces[k - 1], b = this.cantPieces[k];
            const pa = a.at(a.length), pb = b.at(0);
            const jump = Math.max(Math.abs(a.from + a.length - b.from), Math.abs(pa.left - pb.left), Math.abs(pa.right - pb.right));
            if (jump > JOIN_TOLERANCE) pgaps.push({ layout: 'cant', after: k - 1, distanceAlong: b.from, jump });
        }
        this.profileGaps = pgaps;
        const cantSide = (d: number, before: boolean): number => {
            const c = Alignment.pick(this.cantPieces, d, before);
            if (!c || this.railHeadDistance === undefined) return 0;
            const v = c.at(d - c.from);
            return (v.right - v.left) / this.railHeadDistance;
        };
        let from = 0;
        const ledger: LedgerEntry[] = [];
        input.horizontal.forEach((h, i) => {
            const readAs = transitionReadAs(h);
            if (readAs) {
                ledger.push({
                    stage: 'build', effect: 'assumed', subject: 'segments', count: 1, reversible: 'from-source',
                    detail: sentences(say('civil.constant-radius', { segment: i, named: h.kind === 'CLOTHOID' ? 'clothoid' : 'cubic parabola', as: readAs === 'CIRCULARARC' ? 'arc' : 'line' })),
                });
            }
            const cant = h.kind !== 'VIENNESEBEND' ? undefined
                : input.vienneseCant ? input.vienneseCant(i)
                : this.cantPieces.length ? { start: cantSide(from, false), end: cantSide(from + h.length, true) } : undefined;
            for (const segment of horizontalSegments(h, i, cant)) {
                this.pieces.push({ from, segment, source: i });
                from += segment.length;
            }
        });
        if (!this.pieces.length) throw civilRefusal('bad-input', say('civil.zero-length'));
        this.ledger = ledger;
        this.length = from;
        this.startStation = input.startStation === undefined ? 0 : finite(input.startStation, 'startStation');
        this.equations = [...(input.stationEquations ?? [])].map((e, i) => ({ distanceAlong: finite(e.distanceAlong, `stationEquations[${i}].distanceAlong`), incomingStation: e.incomingStation, station: finite(e.station, `stationEquations[${i}].station`) }));
        this.equations.sort((a, b) => a.distanceAlong - b.distanceAlong);
        const gaps: Gap[] = [];
        for (let k = 1; k < this.pieces.length; k++) {
            const a = this.pieces[k - 1].segment.at(this.pieces[k - 1].segment.length), b = this.pieces[k].segment.at(0);
            const ex = a.point[0] - b.point[0], ey = a.point[1] - b.point[1];
            const distance = Math.sqrt(ex * ex + ey * ey);
            const turn = Math.abs(libm.atan2(libm.sin(headingRadians(b) - headingRadians(a)), libm.cos(headingRadians(b) - headingRadians(a))));
            if (distance > JOIN_TOLERANCE || turn > JOIN_TOLERANCE) gaps.push({ after: this.pieces[k - 1].source, distance, turn });
        }
        this.gaps = gaps;
    }

    /** The piece of a layout holding `d` (at a join, the later one, or the earlier with `before`); undefined outside them all. */
    private static pick<T extends { from: number; length: number }>(pieces: readonly T[], d: number, before = false): T | undefined {
        const slack = JOIN_TOLERANCE * Math.max(1, Math.abs(d));
        const holding = pieces.filter((p) => d >= p.from - slack && d <= p.from + p.length + slack);
        return before ? holding[0] : holding[holding.length - 1];
    }

    /** The piece `d` along falls in; where two meet, the later one (so a segment's start is its own). */
    private find(d: number): { piece: Piece; s: number } {
        const slack = JOIN_TOLERANCE * Math.max(1, this.length);
        if (!(d >= -slack && d <= this.length + slack)) throw civilRefusal('outside', say('civil.outside', { distance: d, length: this.length }));
        let lo = 0, hi = this.pieces.length - 1;
        while (lo < hi) {
            const mid = (lo + hi + 1) >> 1;
            if (this.pieces[mid].from <= d) lo = mid; else hi = mid - 1;
        }
        const piece = this.pieces[lo];
        return { piece, s: Math.min(Math.max(0, d - piece.from), piece.segment.length) };
    }

    /** The point, heading and curvature `d` along the horizontal alignment. */
    at(d: number): PlanePoint {
        const { piece, s } = this.find(finite(d, 'distanceAlong'));
        return piece.segment.at(s);
    }

    /** The profile's height, grade and curvature `d` along. */
    heightAt(d: number): ProfilePoint {
        finite(d, 'distanceAlong');
        const p = Alignment.pick(this.profile, d);
        if (!p) throw civilRefusal('outside', this.profile.length ? say('civil.outside-vertical', { distance: d }) : say('civil.no-vertical'));
        return p.at(Math.min(Math.max(0, d - p.from), p.length));
    }

    /** The cant `d` along: left and right heights and the angle, asin((right − left)/railHeadDistance), + raising the right. Zero where there is no cant layout or it does not reach. */
    cantAt(d: number): CantPoint {
        const { left, right, angle } = this.cantRadians(d);
        return { left, right, degrees: toDegrees(angle) };
    }

    /** {@link cantAt} with the angle in radians. */
    private cantRadians(d: number): { left: number; right: number; angle: number } {
        finite(d, 'distanceAlong');
        const p = Alignment.pick(this.cantPieces, d);
        if (!p || this.railHeadDistance === undefined) return { left: 0, right: 0, angle: 0 };
        const v = p.at(Math.min(Math.max(0, d - p.from), p.length));
        const r = (v.right - v.left) / this.railHeadDistance;
        if (Math.abs(r) > 1) throw civilRefusal('bad-input', say('civil.cant-too-large', { distance: d }));
        return { left: v.left, right: v.right, angle: libm.asin(r) };
    }

    /**
     * The frame `d` along: origin on the alignment (height 0 without a
     * profile), tangent along the 3D curve, and left and up turned about the
     * tangent by the cant angle (up leans toward the low side).
     */
    frameAt(d: number): Frame {
        const q = this.at(d);
        const v = this.profile.length ? this.heightAt(d) : { height: 0, grade: 0 };
        const c = libm.cos(headingRadians(q)), s = libm.sin(headingRadians(q));
        const n = Math.sqrt(1 + v.grade * v.grade);
        const tangent: [number, number, number] = [c / n, s / n, v.grade / n];
        const left0: [number, number, number] = [-s, c, 0];
        // up0 = tangent × left0, square to both, pointing up.
        const up0: [number, number, number] = [tangent[1] * left0[2] - tangent[2] * left0[1], tangent[2] * left0[0] - tangent[0] * left0[2], tangent[0] * left0[1] - tangent[1] * left0[0]];
        const phi = this.cantRadians(d).angle, cp = libm.cos(phi), sp = libm.sin(phi);
        // Raising the right side tilts up toward the left: up = up0·cos φ + left0·sin φ.
        const up: [number, number, number] = [0, 1, 2].map((k) => up0[k] * cp + left0[k] * sp) as [number, number, number];
        const left: [number, number, number] = [0, 1, 2].map((k) => left0[k] * cp - up0[k] * sp) as [number, number, number];
        return { origin: [q.point[0], q.point[1], v.height], tangent, left, up };
    }

    /** Which design segment (by index) `d` along falls in. */
    segmentIndexAt(d: number): number {
        return this.find(finite(d, 'distanceAlong')).piece.source;
    }

    /** The station `d` along, after any station equations at or before it. */
    stationAt(d: number): number {
        finite(d, 'distanceAlong');
        let base = this.startStation, from = 0;
        for (const e of this.equations) {
            if (e.distanceAlong > d) break;
            base = e.station;
            from = e.distanceAlong;
        }
        return base + (d - from);
    }

    /** Every distance along that carries `station` (more than one where an equation makes stations repeat). */
    distancesAt(station: number): number[] {
        finite(station, 'station');
        const runs: { from: number; to: number; base: number }[] = [];
        let base = this.startStation, from = 0;
        for (const e of this.equations) {
            runs.push({ from, to: e.distanceAlong, base });
            base = e.station;
            from = e.distanceAlong;
        }
        runs.push({ from, to: this.length, base });
        const out: number[] = [];
        for (const [k, run] of runs.entries()) {
            // A run is cut to the alignment, and one starting past its end
            // has no stations on it. A run of no length before another (an
            // equation at 0, or two at one distance) carries no station of
            // its own: the later equation's station holds there.
            if (run.from > this.length) continue;
            const r = { from: run.from, to: Math.min(run.to, this.length), base: run.base };
            if (r.to <= r.from && k < runs.length - 1) continue;
            const d = r.from + (station - r.base);
            if (d >= r.from - JOIN_TOLERANCE && d <= r.to + JOIN_TOLERANCE && !out.some((x) => Math.abs(x - d) <= JOIN_TOLERANCE)) out.push(Math.min(Math.max(d, 0), this.length));
        }
        return out;
    }

    private get index(): Locator {
        return (this.locator ??= new Locator(this.pieces, this.length));
    }

    /**
     * The distance along, station and offset (+ left) of `point` on the
     * horizontal alignment: every foot of a perpendicular within `within`
     * meters (all of them by default), nearest first. Where there is none
     * (the point lies past both ends) the nearer end, with `beyond` set.
     */
    locate(point: Point2, within = Infinity): Located[] {
        const x: Point2 = [finite(point?.[0], 'point[0]'), finite(point?.[1], 'point[1]')];
        return this.index.all(x, within).map((h) => ({ ...h, station: this.stationAt(h.distanceAlong) }));
    }

    /** The nearest foot of a perpendicular from `point` (or the nearer end, with `beyond` set): fast for long alignments. */
    nearest(point: Point2): Located {
        const x: Point2 = [finite(point?.[0], 'point[0]'), finite(point?.[1], 'point[1]')];
        const h = this.index.nearest(x);
        return { ...h, station: this.stationAt(h.distanceAlong) };
    }
}

/**
 * Build an alignment from its design parameters. Throws a {@link CivilRefusal} when the input cannot be built.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function alignmentFromDesign(input: AlignmentInput): Alignment {
    return new Alignment(input);
}
