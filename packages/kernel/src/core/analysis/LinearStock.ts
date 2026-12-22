/**
 * ADR-113 D2: linear stock (lumber) as data, and the checks a framing
 * member makes against it: which stock length it is cut from (or how many
 * pieces it is spliced from), whether a curved member can be laminated to
 * its radius, and the twist budget of a member laid along a ruling of a
 * twisted ruled face (ADR-113 D3, "a twist angle per member against a
 * budget").
 *
 * Every length is in model units (meters); sections are actual, not
 * nominal. A project picks from {@link LINEAR_STOCK_LIBRARY} or adds its
 * own, read with {@link validateLinearStock}. The library's numbers are
 * planning values: a supplier's own figures replace them.
 * @module
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { faceModel } from '../math/CurveSurfaceIntersection';
import { cachedFaceModel } from '../math/FaceModelCache';
import { toVector3, type Vec3Out } from '../math/Vec3Like';
import { ANGULAR_RESOLUTION, CENTRAL_DIFFERENCE_STEP, RESOLUTION_REL } from '../math/tolerances/basis';
import type { BendMargin } from './SheetStock';
import { refusalOf, stockFaults, type StockFault } from './Material';
import type { Refusal } from '../kernelShapes';
import { isSaid, say } from '../messages/say';
import * as libm from '../math/fdlibm';

/**
 * One linear material (ADR-113 D2).
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface LinearStock {
    /** The stock's id, unique in its library. */
    readonly id: string;
    /** The name a host shows. */
    readonly name: string;
    /** The actual section: `depth` (the larger side) by `width`. */
    readonly depth: number;
    /** The smaller side of the actual section. */
    readonly width: number;
    /** The lengths it is sold in, shortest first. */
    readonly lengths: readonly number[];
    /** The smallest radius a curved member is laminated to from this stock. */
    readonly minCurveRadiusLaminated: number;
    /**
     * The twist budget of a member: the largest angle, in degrees per
     * unit of its length, its two ends may turn about its axis when it is
     * fixed along a ruling of a twisted face.
     */
    readonly maxTwistRateDegrees: number;
    /** The saw kerf at each cut. */
    readonly kerf: number;
    /** Where the numbers come from, for a host to cite. */
    readonly source?: string;
}

const FT = 0.3048;
const IN = 0.0254;
const MM = 0.001;
const DEG = Math.PI / 180;

/** Laminated radius: 200 laminations of 19 mm (a planning rule for curved softwood glulam). */
const LAMINATED_RADIUS = 200 * 19 * MM;
/** Twist budget: 1° per meter (a planning figure; no published one). */
const TWIST_RATE_DEGREES = 1;
const SOURCE = 'Actual sections; laminated radius 200 × 19 mm laminations; twist 1°/m (planning values)';

function range(from: number, to: number, step: number): number[] {
    const out: number[] = [];
    for (let k = 0; from + k * step <= to + step / 2; k++) out.push(from + k * step);
    return out;
}

const METRIC_LENGTHS = range(2.4, 6.0, 0.3);
const IMPERIAL_LENGTHS = range(8, 20, 2).map((f) => f * FT);

function member(id: string, name: string, depth: number, width: number, lengths: readonly number[], kerf: number): LinearStock {
    return {
        id, name, depth, width, lengths, minCurveRadiusLaminated: LAMINATED_RADIUS, maxTwistRateDegrees: TWIST_RATE_DEGREES, kerf, source: SOURCE,
    };
}

/**
 * The shipped linear stock (ADR-113 Q3): regularized C24 and CLS
 * softwood, and North American dimensional lumber.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export const LINEAR_STOCK_LIBRARY: readonly LinearStock[] = [
    member('c24-47x100', 'C24 47 × 100 mm', 100 * MM, 47 * MM, METRIC_LENGTHS, 3 * MM),
    member('c24-47x150', 'C24 47 × 150 mm', 150 * MM, 47 * MM, METRIC_LENGTHS, 3 * MM),
    member('c24-47x200', 'C24 47 × 200 mm', 200 * MM, 47 * MM, METRIC_LENGTHS, 3 * MM),
    member('cls-38x89', 'CLS 38 × 89 mm', 89 * MM, 38 * MM, METRIC_LENGTHS, 3 * MM),
    member('cls-38x140', 'CLS 38 × 140 mm', 140 * MM, 38 * MM, METRIC_LENGTHS, 3 * MM),
    member('lumber-2x4', '2 × 4 (1-1/2 × 3-1/2 in)', 3.5 * IN, 1.5 * IN, IMPERIAL_LENGTHS, 0.125 * IN),
    member('lumber-2x6', '2 × 6 (1-1/2 × 5-1/2 in)', 5.5 * IN, 1.5 * IN, IMPERIAL_LENGTHS, 0.125 * IN),
    member('lumber-2x8', '2 × 8 (1-1/2 × 7-1/4 in)', 7.25 * IN, 1.5 * IN, IMPERIAL_LENGTHS, 0.125 * IN),
    member('lumber-2x10', '2 × 10 (1-1/2 × 9-1/4 in)', 9.25 * IN, 1.5 * IN, IMPERIAL_LENGTHS, 0.125 * IN),
];

/**
 * The stock in {@link LINEAR_STOCK_LIBRARY} with this `id`, or `undefined`.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function linearStockById(id: string): LinearStock | undefined {
    return LINEAR_STOCK_LIBRARY.find((s) => s.id === id);
}

/**
 * `value` read as a {@link LinearStock} (a project's own, from JSON), or
 * a refusal saying what stops it: `not-an-object`, `missing-field`,
 * `invalid-field` or `inconsistent-fields`, as {@link validateMaterial}.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function validateLinearStock(value: unknown):
    | {
        /** The value is a linear stock. */
        readonly ok: true;
        /** The linear stock. */
        readonly stock: LinearStock;
    }
    | {
        /** It is not. */
        readonly ok: false;
        /** Why: the field that stops it, as a code and a sentence. */
        readonly error: Refusal<'not-an-object' | 'missing-field' | 'invalid-field' | 'inconsistent-fields'>;
    } {
    const s = readLinearStock(value);
    return isSaid(s) ? refusalOf(s) : { ok: true, stock: s };
}

function readLinearStock(value: unknown): LinearStock | StockFault {
    const fault = stockFaults('linear-stock');
    if (typeof value !== 'object' || value === null) return fault.notAnObject();
    const o = value as Record<string, unknown>;
    if (typeof o.id !== 'string' || o.id === '') return fault.noId();
    const id = o.id;
    if (typeof o.name !== 'string' || o.name === '') return fault.missing(id, 'name');
    const pos = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x) && x > 0;
    for (const k of ['depth', 'width', 'minCurveRadiusLaminated', 'maxTwistRateDegrees'] as const) {
        if (!pos(o[k])) return fault.invalid(id, k, 'term.rule-positive');
    }
    if ((o.width as number) > (o.depth as number)) return say('inconsistent-fields#depth', { id });
    if (!(typeof o.kerf === 'number' && Number.isFinite(o.kerf) && o.kerf >= 0)) return fault.invalid(id, 'kerf', 'term.rule-length-or-zero');
    const lengths = o.lengths;
    if (!Array.isArray(lengths) || lengths.length === 0 || !lengths.every(pos)) return fault.invalid(id, 'lengths', 'term.rule-lengths');
    for (let k = 1; k < lengths.length; k++) {
        if (!((lengths[k] as number) > (lengths[k - 1] as number))) return say('inconsistent-fields#lengths-order', { id });
    }
    if ((lengths[0] as number) <= (o.kerf as number)) return say('inconsistent-fields#kerf', { kind: 'term.linear-stock', id });
    if (o.source !== undefined && typeof o.source !== 'string') return fault.invalid(id, 'source', 'term.rule-text');
    return {
        id, name: o.name, depth: o.depth as number, width: o.width as number,
        lengths: lengths as number[], minCurveRadiusLaminated: o.minCurveRadiusLaminated as number,
        maxTwistRateDegrees: o.maxTwistRateDegrees as number, kerf: o.kerf as number,
        ...(typeof o.source === 'string' ? { source: o.source } : {}),
    };
}

/**
 * The stock length a member is cut from, and how many of that length are
 * spliced: one when the member fits a single length.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface StockLength {
    /** The stock length, in model units. */
    readonly stockLength: number;
    /** How many pieces of that length make the member. */
    readonly pieceCount: number;
}

/**
 * The stock length a member of `length` is cut from: the shortest that
 * holds it plus a kerf, as one piece. A member longer than the longest
 * stock is spliced (ADR-113 D5): `pieceCount` pieces of the longest length, splice
 * laps not counted.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function pickStockLength(stock: LinearStock, length: number): StockLength {
    for (const l of stock.lengths) if (length + stock.kerf <= l * (1 + RESOLUTION_REL)) return { stockLength: l, pieceCount: 1 };
    const longest = stock.lengths[stock.lengths.length - 1];
    return { stockLength: longest, pieceCount: Math.ceil(length / (longest - stock.kerf)) };
}

/**
 * A curved member of `radius` against `stock`'s laminated radius, as a
 * {@link BendMargin}: `margin = radius / required − 1`.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function checkMemberCurve(stock: LinearStock, radius: number): BendMargin {
    const required = stock.minCurveRadiusLaminated;
    const margin = radius === Infinity ? Infinity : radius / required - 1;
    return { radius, required, margin, ok: margin >= -RESOLUTION_REL };
}

/**
 * The twist of the member along a face's worst ruling, against the
 * stock's budget: the angle between the face's normals at the ruling's
 * two ends, its length, the rate (`twist / length`) and the budget
 * `allowedDegrees = maxTwistRateDegrees · length`. `margin = allowedDegrees / twistDegrees − 1`
 * (`Infinity` for no twist).
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface MemberTwistCheck {
    /** The face checked. */
    readonly faceId: string;
    /** The angle between the face's normals at the worst ruling's two ends, in degrees. */
    readonly twistDegrees: number;
    /** The worst ruling's length. */
    readonly length: number;
    /** The twist the stock allows over that length, `maxTwistRateDegrees · length`, in degrees. */
    readonly allowedDegrees: number;
    /** `allowedDegrees / twistDegrees − 1`: negative when the member twists past its budget, `Infinity` for no twist. */
    readonly margin: number;
    /** Is the twist within the budget? */
    readonly ok: boolean;
    /** The worst ruling's two ends; `null` when no ruling twists. */
    readonly ruling: readonly [Vec3Out, Vec3Out] | null;
}

/**
 * Rulings across a face the member-twist check reads.
 * @internal
 */
const MEMBER_TWIST_RULINGS = 17;

/**
 * {@link MemberTwistCheck} of members laid along the rulings of `face`, a
 * rail-pair face (a twisted ruled face, or a developable one, whose
 * members do not twist); `null` for any other face. The rulings are read
 * at {@link MEMBER_TWIST_RULINGS} even steps of the rail parameter.
 * @internal
 */
export function memberTwistOf(mesh: HalfEdgeMesh, face: Face, stock: LinearStock): MemberTwistCheck | null {
    const model = cachedFaceModel(face, { faces: mesh.faces }, faceModel);
    if (typeof model === 'string' || !model.rails || !model.surf) return null;
    const { a, b } = model.rails;
    const u0 = model.surf.u0, u1 = model.surf.u1;
    const h = CENTRAL_DIFFERENCE_STEP * (u1 - u0);
    let worst: { twist: number; length: number; rate: number; ends: [Vector3, Vector3] } | null = null;
    let any = false;
    for (let k = 0; k < MEMBER_TWIST_RULINGS; k++) {
        const u = u0 + (u1 - u0) * (k / (MEMBER_TWIST_RULINGS - 1));
        const ua = Math.max(u0, u - h), ub = Math.min(u1, u + h);
        const pa = toVector3(a(u)), pb = toVector3(b(u));
        const ruling = pb.clone().sub(pa);
        const length = ruling.length();
        if (!(length > 0)) continue;
        // S = a + t(b − a): the normal at each end is the rail's tangent there across the ruling.
        const ta = toVector3(a(ub)).clone().sub(toVector3(a(ua)));
        const tb = toVector3(b(ub)).clone().sub(toVector3(b(ua)));
        const na = ta.cross(ruling), nb = tb.cross(ruling);
        const la = na.length(), lb = nb.length();
        if (!(la > ANGULAR_RESOLUTION * ta.length() * length) || !(lb > ANGULAR_RESOLUTION * tb.length() * length)) continue;
        any = true;
        const twist = libm.acos(Math.max(-1, Math.min(1, na.dot(nb) / (la * lb))));
        const rate = twist / length;
        if (!worst || rate > worst.rate) worst = { twist, length, rate, ends: [pa.clone(), pb.clone()] };
    }
    if (!any || !worst) return null;
    const allowed = stock.maxTwistRateDegrees * DEG * worst.length;
    const angles = { twistDegrees: worst.twist / DEG, length: worst.length, allowedDegrees: allowed / DEG };
    if (worst.twist <= ANGULAR_RESOLUTION) return { faceId: face.id, ...angles, margin: Infinity, ok: true, ruling: null };
    const margin = allowed / worst.twist - 1;
    return { faceId: face.id, ...angles, margin, ok: margin >= -RESOLUTION_REL, ruling: worst.ends };
}
