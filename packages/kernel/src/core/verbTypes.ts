/**
 * The operands and values of the kernel's verbs, each under the name the
 * package gives it: `<Verb>Params` for what a verb takes and
 * `<Verb>Value` for what it resolves to (`draw.circle` is
 * `DrawCircleParams` and `DrawCircleValue`). A verb whose ids in
 * `created` say all it made has no value (`undefined`), and no value
 * type. Inputs are read-only: a caller may pass `as const` data.
 *
 * Each type is written out here, not derived from the verb's schema, so
 * the published declarations carry no schema types;
 * `kernelApi.types.test.ts` keeps each equal to its verb, and `kernelApi.ts`
 * types each verb by them. `check:api` (scripts/kernel/named-types.mjs)
 * refuses a verb whose operands or value have no exported name.
 */
import type { Point3 } from './half-edge/KernelQuery';
import type { Mat4Like, Vec3Like } from './math/Vec3Like';
import type { CombineParams as CombineParamsImpl, CombineValue as CombineValueImpl } from './verbs/combineVerb';
import type { TransformParams } from './verbs/transformEntitiesVerb';

// --- Drawing -----------------------------------------------------------------

/**
 * The operands of `draw.line`: a polyline through `points`, in the mesh's
 * local frame. A point on a vertex welds to it; a point on an edge splits
 * it. Consecutive points differ.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface DrawLineParams {
    /** The vertices in order, at least two. */
    readonly points: readonly Point3[];
    /** Draw a last segment back to the first point (at least three points). Default false. */
    readonly closed?: boolean;
    /**
     * A ruled face with rails, or a trimmed-rail wall, the polyline is drawn
     * on (the points lie on it): its bent segments become trims on that face.
     */
    readonly surfaceHostFaceId?: string;
}

/**
 * What `draw.line` drew.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface DrawLineValue {
    /** The polyline's vertex ids in order (a closed polyline's first is not repeated). */
    readonly vertexIds: readonly string[];
    /** The half-edges the segments made, one per edge piece. */
    readonly halfEdgeIds: readonly string[];
}

/**
 * The operands of `draw.rectangle`: its four `corners` in order (the sides
 * square), or `origin`, `xAxis`, `normal`, `width` and `depth`.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface DrawRectangleParams {
    /** The four corners in order around the rectangle, in the mesh's local frame. */
    readonly corners?: readonly [Point3, Point3, Point3, Point3];
    /** The first corner. */
    readonly origin?: Point3;
    /** The first side's direction from `origin` (need not be unit length; its part along `normal` is ignored). */
    readonly xAxis?: Point3;
    /** The rectangle's plane normal (need not be unit length). */
    readonly normal?: Point3;
    /** The first side's length along `xAxis`; negative runs the other way; not 0. */
    readonly width?: number;
    /** The second side's length along `normal × xAxis`; negative runs the other way; not 0. */
    readonly depth?: number;
}

/**
 * The operands of `draw.points`: free point marks, one at each of `points`,
 * even where a vertex already stands.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface DrawPointsParams {
    /** Where to plot, in the mesh's local frame; at least one. */
    readonly points: readonly Point3[];
}

/**
 * What `draw.points` made.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface DrawPointsValue {
    /** The new point vertices' ids, in the order given. */
    readonly vertexIds: readonly string[];
}

/**
 * The operands of `draw.circle`.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface DrawCircleParams {
    /** The center, in the mesh's local frame; on a curved wall, a point on the wall. */
    readonly center: Point3;
    /** The radius (at least 1000 × the weld); on a curved wall, measured on the surface. */
    readonly radius: number;
    /** The circle's plane normal (need not be unit length). Default: the host face's, else +Z. */
    readonly normal?: Point3;
    /** A face to draw on: the circle takes its plane, or follows the wall, and imprints. */
    readonly hostFaceId?: string;
}

/**
 * What `draw.circle` and `draw.ellipse` drew.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface DrawCircleValue {
    /** What was drawn: an ellipse with equal semi-axes is a circle. */
    readonly shape: 'circle' | 'ellipse';
    /** The half-edges drawn. */
    readonly edgeIds: readonly string[];
    /** Drawn on a curved wall (an on-surface circle). */
    readonly onCurvedWall: boolean;
}

/**
 * The operands of `draw.ellipse`.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface DrawEllipseParams {
    /** The center, in the mesh's local frame. */
    readonly center: Point3;
    /** The first semi-axis, a vector from the center; its part in the ellipse's plane is used. */
    readonly axis: Point3;
    /** The second semi-axis length, square to `axis` in the plane. Equal to `axis` makes a circle. */
    readonly secondRadius: number;
    /** The ellipse's plane normal (need not be unit length). */
    readonly normal?: Point3;
    /** A planar face to draw on: the ellipse takes its plane and imprints. A curved wall is refused. */
    readonly hostFaceId?: string;
}

/**
 * What `draw.ellipse` drew.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type DrawEllipseValue = DrawCircleValue;

/**
 * The operands of `draw.arc`: an arc through three points.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface DrawArcParams {
    /** Where the arc starts. */
    readonly start: Point3;
    /** A point the arc passes through between its ends. */
    readonly through: Point3;
    /** Where the arc ends. */
    readonly end: Point3;
}

/**
 * What `draw.arc`, `draw.arcTwoPoint` and `draw.arcCenterRadius` drew.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface DrawArcValue {
    /** The half-edges drawn, one per piece between crossings. */
    readonly edgeIds: readonly string[];
    /** Drawn on a curved wall (a surface trim), not as a 3D arc. */
    readonly onCurvedWall: boolean;
}

/**
 * The operands of `draw.arcTwoPoint`: an arc from its chord's two ends and
 * a bulge point.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface DrawArcTwoPointParams {
    /** The chord's first end. */
    readonly start: Point3;
    /** The chord's second end. */
    readonly end: Point3;
    /** The bulge (sagitta) point the arc passes through, off the chord. */
    readonly bulge: Point3;
}

/**
 * The operands of `draw.arcCenterRadius`: an arc from its center, a start
 * and a signed sweep.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type DrawArcCenterRadiusParams = {
    /** The arc's center. */
    readonly center: Point3;
    /** Where the arc starts; its distance from `center` is the radius. It lies in the plane square to `normal`. */
    readonly start: Point3;
    /** The arc plane's normal (need not be unit length). Default +Z. */
    readonly normal?: Point3;
} & (
    | {
        /** The sweep from `start`, in degrees, signed about `normal` (right hand); 0 < |sweepDegrees| < 360. */
        readonly sweepDegrees: number;
    }
    | {
        /** The earlier name of `sweepDegrees`, in radians, read until 0.2.0. @deprecated Use `sweepDegrees`. */
        readonly sweep: number;
    }
);

/**
 * The operands of `draw.curve`: a cubic Bézier curve.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface DrawCurveParams {
    /** Start, first handle, second handle, end. The ends weld to vertices or edges already there. */
    readonly controls: readonly [Point3, Point3, Point3, Point3];
}

/**
 * What `draw.curve` drew.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface DrawCurveValue {
    /** The half-edges the curve made (more than one where it crossed an edge). */
    readonly edgeIds: readonly string[];
}

/**
 * A rectangle base of `draw.cuboid`: four corners in order, the sides square.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface CuboidRectangleBase {
    /** Which base this is. Give `kind` (or the deprecated `shape`); required from 0.2.0. */
    readonly kind?: 'rectangle';
    /** The same name as `kind`. @deprecated Use `kind`. Removed in 0.2.0. */
    readonly shape?: 'rectangle';
    /** The four corners in order around the rectangle. */
    readonly corners: readonly [Point3, Point3, Point3, Point3];
}

/**
 * A sector base of `draw.cuboid`: a disc, or a part of one.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type CuboidSectorBase = {
    /** Which base this is. Give `kind` (or the deprecated `shape`); required from 0.2.0. */
    readonly kind?: 'sector';
    /** The same name as `kind`. @deprecated Use `kind`. Removed in 0.2.0. */
    readonly shape?: 'sector';
    /** The disc's center. */
    readonly center: Point3;
    /** Where the arc starts; its distance from `center` is the radius. It lies in the base plane. */
    readonly rim: Point3;
    /** The base plane's normal (need not be unit length); the arc turns right-handed about it. */
    readonly normal: Point3;
} & (
    | {
        /** How far the arc turns from `rim`, in degrees, in (0, 360]; 360 is a whole disc (a cylinder). */
        readonly sweepDegrees: number;
    }
    | {
        /** The earlier name of `sweepDegrees`, in radians, read until 0.2.0. @deprecated Use `sweepDegrees`. */
        readonly sweep: number;
    }
);

/**
 * The operands of `draw.cuboid`: a prism raised from a base outline.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface DrawCuboidParams {
    /** The outline the prism is raised from. */
    readonly base: CuboidRectangleBase | CuboidSectorBase;
    /** How far the base is raised, signed: positive along the base's normal. */
    readonly height: number;
}

// --- Verbs on existing geometry ---------------------------------------------

/**
 * The operands of `loft`.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface LoftParams {
    /** The source profile face: no holes, at least three corners (one with a curved edge). It stays as the bottom cap. */
    readonly sourceFaceId: string;
    /**
     * The target profile faces in order; each is consumed. Two or more need
     * the source's corner count on every profile and straight edges only.
     */
    readonly targetFaceIds: readonly string[];
    /** Guide rails: loose edges running from a source corner to the matching corner of the last target. Consumed. */
    readonly railEdgeIds?: readonly string[];
    /** A vertex on the source's outline that anchors the correspondence. Default: its first corner. */
    readonly sourceCornerId?: string;
    /** One target only: the target corner that pairs with the source anchor. Default: the least twist. */
    readonly targetCornerId?: string;
}

/**
 * The profile `revolve` turns: one face, or an open chain of free wire edges.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type RevolveProfile =
    | {
        /** The profile is a face. */
        readonly kind: 'face';
        /** The face to turn. */
        readonly faceId: string;
    }
    | {
        /** The profile is an open chain of free wire edges. */
        readonly kind: 'wire';
        /** The chain's edges, in order. */
        readonly edgeIds: readonly string[];
    };

/**
 * The operands of `revolve`.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface RevolveParams {
    /** What to turn: a face, or a chain of wire edges. */
    readonly profile: RevolveProfile;
    /** The axis, through two distinct points; the sweep turns right-handed about `from` → `to`. */
    readonly axis: {
        /** A point on the axis. */
        readonly from: Point3;
        /** A second point on the axis, which gives its direction from `from`. */
        readonly to: Point3;
    };
    /** The sweep angle in degrees, in (0, 360]; 360 is a full turn. */
    readonly degrees: number;
}

/**
 * The operands of `skin`: a ruled surface between two rails.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type SkinParams =
    | {
        /** A half-edge id of the first rail; its direction is the skin's. */
        readonly firstRailEdgeId: string;
        /** A half-edge id of a different edge: the second rail. */
        readonly secondRailEdgeId: string;
    }
    | {
        /** The earlier name of `firstRailEdgeId`, read until 0.2.0. @deprecated Use `firstRailEdgeId`. */
        readonly railAId: string;
        /** The earlier name of `secondRailEdgeId`, read until 0.2.0. @deprecated Use `secondRailEdgeId`. */
        readonly railBId: string;
    };

/**
 * What `skin` made.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface SkinValue {
    /** The ruled face. */
    readonly faceId: string;
}

/**
 * The operands of `sweep`.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface SweepParams {
    /** The profile face; it becomes the solid's start. */
    readonly profileFaceId: string;
    /** Half-edge ids of one open chain of free wire edges, in any order; consumed. */
    readonly pathEdgeIds: readonly string[];
    /** `'follow'` (the default) turns the profile with the path; `'keep'` keeps its orientation. @deprecated Give it in the options, the third argument; read here until 0.2.0. */
    readonly orientation?: 'follow' | 'keep';
}

/**
 * The operands of `imprint`: two faces whose crossing is imprinted on both.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type ImprintParams =
    | {
        /** One of the two faces. */
        readonly firstFaceId: string;
        /** A face other than `firstFaceId`. */
        readonly secondFaceId: string;
    }
    | {
        /** The earlier name of `firstFaceId`, read until 0.2.0. @deprecated Use `firstFaceId`. */
        readonly faceA: string;
        /** The earlier name of `secondFaceId`, read until 0.2.0. @deprecated Use `secondFaceId`. */
        readonly faceB: string;
    };

/**
 * What `imprint` did.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface ImprintValue {
    /** Faces divided by the curve. */
    readonly cut: number;
    /** Faces the curve stops inside, where it is drawn as a line. */
    readonly drawn: number;
    /** The pieces of the divided faces. */
    readonly pieces: readonly string[];
    /** Why a face was not cut, when one was not. */
    readonly notCut: readonly {
        /** The face not cut. */
        readonly faceId: string;
        /** Why, as a code. */
        readonly reason: string;
        /** Why, in a sentence. */
        readonly message: string;
    }[];
}

/**
 * The operands of `merge`: every edge between two triangles among
 * `entityIds` is dissolved.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type MergeParams =
    | {
        /** Face or edge ids; an edge id counts both its faces. */
        readonly entityIds: readonly string[];
    }
    | {
        /** The earlier name of `entityIds`, read until 0.2.0. @deprecated Use `entityIds`. */
        readonly ids: readonly string[];
    };

/**
 * What `merge` did.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface MergeValue {
    /** How many edges were dissolved. */
    readonly dissolvedEdgeCount: number;
    /** The ruled quads made. */
    readonly mergedFaceIds: readonly string[];
    /** Of those, the ones that are not developable. */
    readonly nonDevelopableFaceIds: readonly string[];
}

/**
 * The operands of `move`: a rotation and a translation of the whole mesh.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface MoveParams {
    /** A rigid map; a scale, a mirror or a projective row is refused (`not-rigid`). */
    readonly matrix: Mat4Like;
}

/**
 * The operands of `transformEntities`: `TransformParams`, and whether the
 * moved geometry imprints where it lands.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type TransformEntitiesParams = TransformParams & {
    /** Whether what moved imprints where it now crosses other faces. Default `true`. @deprecated Give it in the options, the third argument; read here until 0.2.0. */
    readonly imprint?: boolean;
};

/**
 * The operands of `offset`: what `mode` it is, the ids it works on and
 * how far. Each mode takes the operands its own sentence names; the verb
 * refuses the rest with `invalid-operands`. Equal to the verb's schema
 * (`kernelApi.types.test.ts`), which stays internal (plan 132 W3).
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface OffsetParams {
    /** What to offset, and how. */
    readonly mode: 'push' | 'move' | 'wall' | 'inset' | 'chain' | 'group' | 'ladder';
    /** `push` and `inset`: exactly one face; `move` and `wall`: the faces (one or more). */
    readonly faceIds?: readonly string[];
    /** `chain`: the chain's edges, in any order; `group`: loose edges; `ladder`: one edge. Either half-edge id. */
    readonly edgeIds?: readonly string[];
    /** `group`: loose vertices; `ladder`: one vertex. */
    readonly vertexIds?: readonly string[];
    /** Model units, for `push`, `move`, `wall`, `inset` and `chain`. */
    readonly distance?: number;
    /** `group` and `ladder`: the offset, in the edited mesh's frame and units. */
    readonly vector?: Point3;
    /** `push` only: a slant; the moved face is also translated by this vector in its own plane. */
    readonly shear?: Point3;
    /** `chain` only: a point on the side to offset to, in the chain's plane. */
    readonly toward?: Point3;
    /** `ladder` on an arc moved in its own plane: the concentric distance. */
    readonly arcDistance?: number;
}

/**
 * The old name of {@link OffsetParams}.
 *
 * @deprecated Use `OffsetParams`; this name goes in 0.2.0.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type OffsetOperands = OffsetParams;

/**
 * The operands of `unite`, `subtract` and `intersect`:
 * the other solid, and whether to refuse rather than fall back to the
 * faceted engine (`exactOnly`).
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type CombineParams = CombineParamsImpl;

/**
 * What `unite`, `subtract` and `intersect` did: the
 * engine that made the result, and how many faces of it are flat facets
 * of a curved wall.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type CombineValue = CombineValueImpl;

/**
 * What `offset` made or moved.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface OffsetValue {
    /** The ids it made or moved: faces, or for `group` and `ladder` what the group or rung made. */
    readonly ids: readonly string[];
}

/**
 * The operands of `develop` with `rail`: the developable face one cubic
 * rail and its ruling family make.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface DevelopRailParams {
    /** Which form of `develop` this is; inferred from the fields when left out, required from 0.2.0. */
    readonly kind?: 'rail';
    /** The rail's four cubic Bézier control points. */
    readonly rail: readonly [Point3, Point3, Point3, Point3];
    /** Parallel rulings (`cylindrical`, the partner rail moved by `offset`) or rulings through `apex` (`conic`). */
    readonly family:
        | {
            /** Parallel rulings. */
            readonly kind: 'cylindrical';
            /** The move that takes the rail to its partner. */
            readonly offset: Point3;
        }
        | {
            /** Rulings through one apex. */
            readonly kind: 'conic';
            /** The apex, not on a control point of the rail. */
            readonly apex: Point3;
            /** The scale about `apex` that takes the rail to its partner; not 0 or 1. */
            readonly scale: number;
        };
}

/**
 * The operands of `develop` with `directrix`: the tangent developable of a
 * cubic curve, `c(t) + s·c′(t)` for `s` from `nearDistance` to
 * `farDistance`.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type DevelopTangentParams =
    | {
        /** Which form of `develop` this is; inferred from the fields when left out, required from 0.2.0. */
        readonly kind?: 'tangent';
        /** The directrix's four cubic Bézier control points. */
        readonly directrix: readonly [Point3, Point3, Point3, Point3];
        /** How far the strip runs along each tangent; positive. */
        readonly farDistance: number;
        /** Where the strip starts along each tangent; below `farDistance`. Default 0. */
        readonly nearDistance?: number;
    }
    | {
        /** Which form of `develop` this is; inferred from the fields when left out, required from 0.2.0. */
        readonly kind?: 'tangent';
        /** The directrix's four cubic Bézier control points. */
        readonly directrix: readonly [Point3, Point3, Point3, Point3];
        /** The earlier name of `farDistance`, read until 0.2.0. @deprecated Use `farDistance`. */
        readonly sMax: number;
        /** The earlier name of `nearDistance`, read until 0.2.0. @deprecated Use `nearDistance`. */
        readonly sMin?: number;
    };

/**
 * The operands of `develop`.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type DevelopParams = DevelopRailParams | DevelopTangentParams;

/**
 * What `develop` made.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface DevelopValue {
    /** The developable face. */
    readonly faceId: string;
}

/**
 * The operands of `regrain`: flip `faceIds` (`kind: 'flip'`); carry
 * `faceId`'s grain across its neighbors (`'propagate'`); or make every
 * ruled quad agree with `heldFaceIds` (`'all'`). `kind` is inferred from
 * the fields when left out, and required from 0.2.0.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type RegrainParams =
    | {
        /** Which form: flip the faces given. */
        readonly kind?: 'flip';
        /** The faces whose grain to flip. */
        readonly faceIds: readonly string[];
    }
    | {
        /** Which form: carry one face's grain across its neighbors. */
        readonly kind?: 'propagate';
        /** The face whose grain to carry across its neighbors. */
        readonly faceId: string;
    }
    | {
        /** Which form: make every ruled quad agree with the held faces. */
        readonly kind?: 'all';
        /** The faces whose grain the other ruled quads are made to agree with. */
        readonly heldFaceIds?: readonly string[];
    };

/**
 * What `regrain` with `faceIds` did.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface RegrainFlipValue {
    /** Which form of `regrain` ran. */
    readonly kind: 'flip';
    /** How many faces were flipped. */
    readonly flippedFaceCount: number;
}

/**
 * What `regrain` with `faceId` did.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface RegrainPropagateValue {
    /** Which form of `regrain` ran. */
    readonly kind: 'propagate';
    /** The aligned region around the seed, the seed included. */
    readonly propagatedFaceIds: readonly string[];
    /** Of those, the faces this call flipped. */
    readonly flippedFaceIds: readonly string[];
    /** Faces reached whose grain was too ambiguous to classify; not flipped. */
    readonly singularityFaceIds: readonly string[];
    /** Faces reached that are not ruled quads; not flipped. */
    readonly skippedFaceIds: readonly string[];
}

/**
 * What `regrain` with `heldFaceIds` did.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface RegrainAllValue {
    /** Which form of `regrain` ran. */
    readonly kind: 'all';
    /** Ruled quads the labeling covered. */
    readonly faceIds: readonly string[];
    /** Of those, the ones held at their grain. */
    readonly heldFaceIds: readonly string[];
    /** Faces this call flipped. */
    readonly flippedFaceIds: readonly string[];
    /** Shared edges between two of the faces. */
    readonly sharedEdgeCount: number;
    /** Σ misalignment, in degrees, over shared edges, before. */
    readonly misalignmentBeforeDegrees: number;
    /** Σ misalignment, in degrees, over shared edges, after. */
    readonly misalignmentAfterDegrees: number;
    /** The earlier name of `misalignmentBeforeDegrees`, in radians, kept until 0.2.0. @deprecated Use `misalignmentBeforeDegrees`. */
    readonly misalignmentBefore: number;
    /** The earlier name of `misalignmentAfterDegrees`, in radians, kept until 0.2.0. @deprecated Use `misalignmentAfterDegrees`. */
    readonly misalignmentAfter: number;
    /** Whether the solver proved the result least. */
    readonly optimal: boolean;
}

/**
 * What `regrain` did: one of the three, as its operands chose.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type RegrainValue = RegrainFlipValue | RegrainPropagateValue | RegrainAllValue;

/**
 * What `markCrease` did.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface MarkCreaseValue {
    /** How many edges were marked. */
    readonly markedEdgeCount: number;
}

/**
 * The operands of `fillet` with `edgeId`: round the straight edge between
 * two flat faces of a solid.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface FilletEdgeParams {
    /** Which form of `fillet` this is; inferred from the fields when left out, required from 0.2.0. */
    readonly kind?: 'edge';
    /** A half-edge id (either half); each end a corner where three edges meet. */
    readonly edgeId: string;
    /** The radius; it must fit on the faces beside the edge. */
    readonly radius: number;
}

/**
 * The operands of `fillet` with `firstEdgeId` and `secondEdgeId`: round
 * the corner two straight edges make.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface FilletCornerParams {
    /** Which form of `fillet` this is; inferred from the fields when left out, required from 0.2.0. */
    readonly kind?: 'corner';
    /** The first edge. */
    readonly firstEdgeId: string;
    /** The second edge; the two lines meet and are not parallel. */
    readonly secondEdgeId: string;
    /** The radius; its tangent points fall on both edges. */
    readonly radius: number;
    /** A point on the first line on the side the fillet keeps. Default: the end of the first edge farther from the second line. */
    readonly firstSide?: Vec3Like;
    /** A point on the second line on the side the fillet keeps. Default: the end farther from the first line. */
    readonly secondSide?: Vec3Like;
}

/**
 * The operands of `fillet`.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type FilletParams = FilletEdgeParams | FilletCornerParams;

/**
 * What `fillet` made: the round face (an edge fillet) or the arcs (a corner fillet).
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface FilletValue {
    /** An edge fillet: the round face. */
    readonly faceId?: string;
    /** A corner fillet: the arcs. */
    readonly arcIds?: readonly string[];
}

/**
 * The operands of `patch` with `edgeIds`: fill the four-sided opening
 * those edges frame.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface PatchFrameParams {
    /** Which form of `patch` this is; inferred from the fields when left out, required from 0.2.0. */
    readonly kind?: 'frame';
    /** Four half-edge ids, the whole boundary of one opening, no face on that side. */
    readonly edgeIds: readonly string[];
    /** Divide a frame too deep for one patch into two. Default false. */
    readonly divide?: boolean;
    /** Make the frame exactly the more buildable row it is close to before filling it. */
    readonly nudge?: boolean;
}

/**
 * The operands of `patch` with `controls`: one rational bicubic patch.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface PatchBicubicParams {
    /** Which form of `patch` this is; inferred from the fields when left out, required from 0.2.0. */
    readonly kind?: 'bicubic';
    /** The 4×4 control net, row-major: entry i·4 + j is P(i, j). */
    readonly controls: readonly Point3[];
    /** The 16 weights, positive, in the order of `controls`. */
    readonly weights: readonly number[];
}

/**
 * The operands of `patch`.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type PatchParams = PatchFrameParams | PatchBicubicParams;

/**
 * What `patch` with `edgeIds` made: the new face, the class it was filled
 * as, and how it is built.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface PatchFrameValue {
    /** The new face. */
    readonly faceId: string;
    /** The class of surface the opening was filled as. */
    readonly fill: 'planar' | 'ruled' | 'translation' | 'doubly-curved';
    /** How the face is built: a `ruled` fill is `developable` (one bent sheet) or `twisted-ruled` (strips). */
    readonly build: 'planar' | 'developable' | 'twisted-ruled' | 'doubly-curved' | null;
    /** A `doubly-curved` fill: the fewest gores within the default 0.1 % strain, and whether that count reaches it. */
    readonly gores?: {
        /** The fewest gores. */
        readonly count: number;
        /** Whether that many gores keep within the strain. */
        readonly withinTolerance: boolean;
    };
    /** A divided fill: every piece, the first of which is also `faceId`, `fill` and `gores`. */
    readonly pieces?: ReadonlyArray<Omit<PatchFrameValue, 'pieces'>>;
    /** With `nudge`: the row it made exact, and the edges whose curves changed. */
    readonly nudged?: {
        /** The row the frame was made exact for. */
        readonly row: 'ruled' | 'translation';
        /** The edges whose curves changed. */
        readonly edgeIds: readonly string[];
    };
}

/**
 * What `patch` made: with `edgeIds`, a {@link PatchFrameValue}; with
 * `controls`, the new face's id.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type PatchValue = PatchFrameValue | string;
