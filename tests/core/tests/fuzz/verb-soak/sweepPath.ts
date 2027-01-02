/**
 * Paths for the verb fuzzer's `sweep-path` step (`moreSteps.ts`), and the
 * volume each sweep must hold, worked out from the step's numbers alone.
 *
 * The grid sweep (`VerbFuzzer.ts`) draws polylines of whole grid steps, so
 * it never draws an arc, and its smallest bend is about 9.5°. These paths
 * fill that gap:
 *
 * - kind 0: one arc, in a plane that may stand upright, start pointing up,
 *   or lie tilted, so the path can end pointing along the frame's up axis;
 * - kind 1: a line, an arc joined tangent to it, and (`lead` > 0) a line
 *   leaving the arc tangent;
 * - kind 2: `legs` lines, each turned from the one before by a very slight
 *   angle (0.1 to 0.0001 radians) in the same plane, then (`lead` 1) a
 *   right-angle corner, or (`lead` 2) closed round a ring.
 *
 * A profile swept centered on a path whose corners are mitered or smooth
 * holds its area times the path's length: Pappus's centroid theorem for
 * the arcs, and for a miter the wedge the outside of a corner gains is the
 * wedge its inside loses. That holds only while no wall folds over
 * another, so every line is at least 2.5 times the profile's reach from
 * its center, every arc's radius is too, and no path turns back on itself
 * (arcs of at most 180°, bends of at most 0.1 radians). Where a run is
 * shorter than that, the grid sweep's bound applies instead.
 * @internal
 */

type P3 = [number, number, number];

const unit = (v: P3): P3 => { const l = Math.hypot(v[0], v[1], v[2]); return [v[0] / l, v[1] / l, v[2] / l]; };
const dot = (a: P3, b: P3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: P3, b: P3): P3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const along = (o: P3, d: P3, k: number): P3 => [o[0] + d[0] * k, o[1] + d[1] * k, o[2] + d[2] * k];

/** Where the path starts heading: level, straight up, or tilted. */
const TANGENTS: P3[] = [[1, 0, 0], [0, 0, 1], unit([1, 0, 1]), unit([1, 1, 1]), [0, -1, 0]];
/** Which way it turns, before it is made square to the tangent. */
const SIDES: P3[] = [[0, 1, 0], [0, 0, 1], [1, 0, 0], [0, 0, -1]];

/**
 * A piece of the path, in lengths from the document's origin.
 * @internal
 */
export type SweepPiece =
    | { kind: 'line'; points: P3[] }
    /** A closed polyline, its face erased so that only the wire is left. */
    | { kind: 'ring'; points: P3[] }
    | { kind: 'arc'; center: P3; start: P3; normal: P3; degrees: number };

/**
 * What the `sweep-path` step draws, and the volume its sweep must hold.
 * @internal
 */
export interface SweepPathPlan {
    /** Half the profile's width (its radius, for a circle). */
    half: number;
    pieces: SweepPiece[];
    /** The profile's area times the path's length. */
    volume: number;
    /** The path, in words, for a failure's message. */
    what: string;
}

/**
 * The operands of a `sweep-path` step.
 * @internal
 */
export interface SweepPathStep { size: number; circle: boolean; kind: number; tangent: number; side: number; radius: number; degrees: number; lead: number; bend: number; legs: number }

/**
 * The path a `sweep-path` step draws, on a grid of step `G`, and the volume its sweep must hold.
 * @internal
 */
export function sweepPathPlan(step: SweepPathStep, G: number): SweepPathPlan {
    const half = (step.size * G) / 2;
    const reach = step.circle ? half : half * Math.SQRT2;
    const area = step.circle ? Math.PI * half * half : 4 * half * half;
    const t = TANGENTS[step.tangent % TANGENTS.length];
    let n: P3 = [0, 0, 0];
    for (let k = 0; k < SIDES.length; k++) {
        const ref = SIDES[(step.side + k) % SIDES.length];
        const off: P3 = [ref[0] - dot(ref, t) * t[0], ref[1] - dot(ref, t) * t[1], ref[2] - dot(ref, t) * t[2]];
        if (Math.hypot(...off) > 0.5) { n = unit(off); break; }
    }
    const r = Math.max(step.radius * G, 2.5 * reach);
    const L = Math.max((step.lead + 2) * G, 2.5 * reach);
    const start: P3 = [0, 0, 0];
    const pieces: SweepPiece[] = [];
    let length = 0;
    let what: string;
    /** An arc from `from`, heading `d` and turning toward `toward`, by `degrees`; returns its end and the heading there. */
    const arc = (from: P3, d: P3, toward: P3, degrees: number): [P3, P3] => {
        const theta = (degrees * Math.PI) / 180;
        pieces.push({ kind: 'arc', center: along(from, toward, r), start: from, normal: cross(d, toward), degrees });
        length += r * theta;
        const end = along(along(from, toward, r * (1 - Math.cos(theta))), d, r * Math.sin(theta));
        const heading: P3 = [d[0] * Math.cos(theta) + toward[0] * Math.sin(theta), d[1] * Math.cos(theta) + toward[1] * Math.sin(theta), d[2] * Math.cos(theta) + toward[2] * Math.sin(theta)];
        return [end, heading];
    };
    const line = (from: P3, d: P3): P3 => {
        const to = along(from, d, L);
        pieces.push({ kind: 'line', points: [from, to] });
        length += L;
        return to;
    };
    if (step.kind % 3 === 0) {
        arc(start, t, n, step.degrees);
        what = `an arc of ${step.degrees}° (radius ${r}, heading [${t.map((v) => v.toFixed(3))}], turning to [${n.map((v) => v.toFixed(3))}])`;
    } else if (step.kind % 3 === 1) {
        const [end, heading] = arc(line(start, t), t, n, step.degrees);
        if (step.lead > 0) line(end, heading);
        what = `a line, an arc of ${step.degrees}° (radius ${r})${step.lead > 0 ? ' and a line' : ''}, joined tangent`;
    } else {
        const eps = (step.bend < 0 ? -1 : 1) * 10 ** -(1 + (Math.abs(step.bend) % 4));
        const points: P3[] = [start];
        let at = start;
        for (let k = 0; k < step.legs; k++) {
            const a = k * eps;
            const d: P3 = [t[0] * Math.cos(a) + n[0] * Math.sin(a), t[1] * Math.cos(a) + n[1] * Math.sin(a), t[2] * Math.cos(a) + n[2] * Math.sin(a)];
            at = along(at, d, L);
            points.push(at);
            length += L;
        }
        // `lead` 1: a right-angle corner after the slight bends; 2: on round a rectangle back to the start.
        const last = (step.legs - 1) * eps;
        const d: P3 = [t[0] * Math.cos(last) + n[0] * Math.sin(last), t[1] * Math.cos(last) + n[1] * Math.sin(last), t[2] * Math.cos(last) + n[2] * Math.sin(last)];
        const side = cross(cross(t, n), d);
        if (step.lead > 0) { at = along(at, side, L); points.push(at); length += L; }
        if (step.lead > 1) {
            const back = along(start, side, L);
            length += Math.hypot(back[0] - at[0], back[1] - at[1], back[2] - at[2]) + L;
            points.push(back);
        }
        pieces.push({ kind: step.lead > 1 ? 'ring' : 'line', points });
        what = `${step.legs} lines, each turned ${eps} radians from the last${['', ', then a right angle', ', closed round a ring'][Math.min(step.lead, 2)]}`;
    }
    // Lift the path clear of the profile drawn about the origin: no point of it is further from its start than its length.
    const lift = (q: P3): P3 => [q[0], q[1], q[2] + 2 * G + 2 * reach + length];
    const lifted = pieces.map((piece): SweepPiece => (piece.kind === 'arc'
        ? { ...piece, center: lift(piece.center), start: lift(piece.start) }
        : { ...piece, points: piece.points.map(lift) }));
    return { half, pieces: lifted, volume: area * length, what };
}
