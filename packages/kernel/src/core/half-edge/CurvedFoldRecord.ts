/**
 * ADR-123 D10 (slice C4b) — a folded curved sheet's flat state,
 * kept on its crease. Developing the fitted pieces back reaches the drawn
 * crease only to the fit (about 1e-7 of the sheet), so the exact flat
 * sheet is stored, not derived: Fold Curved Crease writes this record on
 * every piece of the folded crease (both halves; `ground` says which half
 * lies on the held panel's side), and its fold back to flat reads it.
 * Nothing else reads it.
 *
 * Everything is in the sheet's own frame (origin at the crease's start on
 * the held half, x along the crease's chord, z the held face's front), so
 * the record holds wherever the sheet is moved: the fold back finds the
 * sheet's placement from where its corners are now.
 *
 * Saved omit-when-absent on both halves; an edit that retires the crease
 * drops it with the edge.
 * @internal
 */
import type { EdgeCurveJSON } from './EdgeCurve';

/** A point of the sheet's plane, in its own frame. */
type P2 = [number, number];

/**
 * The planner's request, kept whole so the fold back re-plans exactly the
 * fold that was made (`planGraphCreaseFold` / `planArcCreaseFold`).
 * @internal
 */
export type CurvedFoldRecordPlan =
    | {
        /** A crease drawn as a cubic Bézier curve. */
        readonly kind: 'cubic';
        /** The crease's four Bézier control points, in the sheet's frame. */
        readonly crease: readonly [P2, P2, P2, P2];
        /** The direction of the rulings, in the sheet's frame. */
        readonly rulingDirection: Readonly<P2>;
        /** The distance within which the folded pieces were fitted. */
        readonly tolerance: number;
    }
    | {
        /** A crease drawn as a circular arc. */
        readonly kind: 'arc';
        /** The arc's center, in the sheet's frame. */
        readonly center: Readonly<P2>;
        /** The arc's radius. */
        readonly radius: number;
        /** The angle at the arc's start, in radians. */
        readonly startAngle: number;
        /** The signed angle the arc sweeps, in radians. */
        readonly sweepAngle: number;
        /** Which side of the arc is held still: inside or outside. */
        readonly ground: 'inside' | 'outside';
    };

/**
 * A folded curved sheet's flat state.
 * @internal
 */
export interface CurvedFoldRecord {
    /** The fold the sheet was given, degrees (positive a mountain). */
    readonly degrees: number;
    /** Whether this half lies on the held panel's side (the record is otherwise the same on both). */
    readonly ground: boolean;
    /** The planner's request, kept whole so folding back re-plans exactly the fold that was made. */
    readonly plan: CurvedFoldRecordPlan;
    /**
     * The flat corners: the crease's start and end (as the held half runs),
     * then the held panel's far corner at the end and at the start, then
     * the other panel's at the end and at the start.
     */
    readonly corners: readonly [P2, P2, P2, P2, P2, P2];
    /** The drawn crease, and each panel's edge across (when curved), lifted to z = 0 of the frame. */
    readonly curves: {
        /** The drawn crease. */
        readonly crease: EdgeCurveJSON;
        /** The held panel's edge across the sheet, when it is curved. */
        readonly groundEdge?: EdgeCurveJSON;
        /** The other panel's edge across the sheet, when it is curved. */
        readonly otherEdge?: EdgeCurveJSON;
    };
    /** What each panel's face was before the fold. */
    readonly surfaces: {
        /** The held panel's face before the fold. */
        readonly ground: 'planar' | 'ruled';
        /** The other panel's face before the fold. */
        readonly other: 'planar' | 'ruled';
    };
}

const isNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const isP2 = (x: unknown): x is P2 => Array.isArray(x) && x.length === 2 && isNum(x[0]) && isNum(x[1]);
const isCurve = (x: unknown): x is EdgeCurveJSON => !!x && typeof x === 'object' && typeof (x as { type?: unknown }).type === 'string';
const isKind = (x: unknown): x is 'planar' | 'ruled' => x === 'planar' || x === 'ruled';

function parsePlan(x: unknown): CurvedFoldRecordPlan | undefined {
    if (!x || typeof x !== 'object') return undefined;
    const p = x as Record<string, unknown>;
    if (p.kind === 'cubic') {
        if (!Array.isArray(p.crease) || p.crease.length !== 4 || !p.crease.every(isP2) || !isP2(p.rulingDirection) || !isNum(p.tolerance)) return undefined;
        return { kind: 'cubic', crease: p.crease.map((q) => [q[0], q[1]]) as [P2, P2, P2, P2], rulingDirection: [p.rulingDirection[0], p.rulingDirection[1]], tolerance: p.tolerance };
    }
    if (p.kind === 'arc') {
        if (!isP2(p.center) || !isNum(p.radius) || !isNum(p.startAngle) || !isNum(p.sweepAngle) || (p.ground !== 'inside' && p.ground !== 'outside')) return undefined;
        return { kind: 'arc', center: [p.center[0], p.center[1]], radius: p.radius, startAngle: p.startAngle, sweepAngle: p.sweepAngle, ground: p.ground };
    }
    return undefined;
}

/**
 * The record `value` holds, or `undefined` for anything that is not one,
 * so an older or foreign file loads without it.
 * @internal
 */
export function parseCurvedFoldRecord(value: unknown): CurvedFoldRecord | undefined {
    if (!value || typeof value !== 'object') return undefined;
    const r = value as Record<string, unknown>;
    const plan = parsePlan(r.plan);
    if (!plan || !isNum(r.degrees) || typeof r.ground !== 'boolean') return undefined;
    if (!Array.isArray(r.corners) || r.corners.length !== 6 || !r.corners.every(isP2)) return undefined;
    const curves = r.curves as Record<string, unknown> | undefined;
    if (!curves || !isCurve(curves.crease)) return undefined;
    if (curves.groundEdge !== undefined && !isCurve(curves.groundEdge)) return undefined;
    if (curves.otherEdge !== undefined && !isCurve(curves.otherEdge)) return undefined;
    const surfaces = r.surfaces as Record<string, unknown> | undefined;
    if (!surfaces || !isKind(surfaces.ground) || !isKind(surfaces.other)) return undefined;
    return cloneCurvedFoldRecord({
        degrees: r.degrees, ground: r.ground, plan,
        corners: r.corners as readonly P2[] as CurvedFoldRecord['corners'],
        curves: { crease: curves.crease, ...(curves.groundEdge ? { groundEdge: curves.groundEdge as EdgeCurveJSON } : {}), ...(curves.otherEdge ? { otherEdge: curves.otherEdge as EdgeCurveJSON } : {}) },
        surfaces: { ground: surfaces.ground, other: surfaces.other },
    });
}

/**
 * A deep copy (the record is plain data).
 * @internal
 */
export function cloneCurvedFoldRecord(r: CurvedFoldRecord): CurvedFoldRecord {
    return JSON.parse(JSON.stringify(r)) as CurvedFoldRecord;
}
