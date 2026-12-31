import { type SimplifyMeshOptions } from './simplifyMeshApi';
import type { Model } from '@commonplace-technologies/kernel/step-support';
import type { Refusal } from '@commonplace-technologies/kernel/step-support';
import type { FittedSurface, SurfaceFitPatch } from './surfaceFitApi';
import type { Vector3Like } from '@commonplace-technologies/kernel/step-support';
/**
 * How `paperFit` fits: `gap`, the largest distance a piece may stand from
 * the mesh, in the points' unit; `kinds`, the surfaces a piece may be (all
 * three by default); `sharpDegrees`, the angle in degrees between two
 * triangles' normals past which an edge is always a seam (30 by default);
 * and `seamCost`, a factor on the cost of a seam along each triangle side
 * (three per triangle, side `k` running from corner `k` to corner
 * `k + 1`), 1 where it is left out: below 1 where a seam is wanted (a
 * crease, a valley), above 1 where it is not; and `leaveOff`, which
 * pieces are left off the sheet: `'narrow'` (the default), a piece
 * narrower than the gap, or `'nothing'`, every piece kept; and
 * `simplify`, to fit a simplified copy of the mesh (`simplifyMesh`, with
 * this fit's `sharpDegrees`) to the gap less the copy's measured distance
 * from the mesh: faster on a dense scan, with a few pieces more or fewer
 * (off by default; not with `seamCost`). Where seams go is the caller's
 * to say; the fit seeks few pieces and short seams.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface PaperFitOptions {
    /** The largest distance a piece may stand from the mesh, in the points' unit. */
    readonly gap: number;
    /** The surfaces a piece may be. Default: all three. */
    readonly kinds?: readonly ('plane' | 'cylinder' | 'cone')[];
    /** The angle between two triangles' normals, in degrees, past which an edge is always a seam. Default 30. */
    readonly sharpDegrees?: number;
    /** The earlier name of `sharpDegrees` (also degrees), read until 0.2.0. @deprecated Use `sharpDegrees`. */
    readonly sharpAngle?: number;
    /** A factor on the cost of a seam along each triangle side, three per triangle; 1 where left out. */
    readonly seamCost?: ArrayLike<number>;
    /** Which pieces are left off the sheet: `'narrow'`, those narrower than the gap (the default), or `'nothing'`. */
    readonly leaveOff?: 'narrow' | 'nothing';
    /** Fit a simplified copy of the mesh, within these bounds of it. Default: the mesh as given. */
    readonly simplify?: Omit<SimplifyMeshOptions, 'sharpDegrees'>;
}
/**
 * How far a piece of a paper fit stands from the mesh, measured at every
 * point, not only at the mesh's corners: `fromMesh`, the largest distance
 * from a point of the piece's triangles to the sheet; `fromSheet`, from a
 * point of the piece's faces to the mesh. Each is never under the true
 * distance, and at most the result's `distances.margin` over it.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface PaperFitPieceDistances {
    /** The largest distance from a point of the piece's triangles to the sheet. */
    readonly fromMesh: number;
    /** The largest distance from a point of the piece's faces to the mesh. */
    readonly fromSheet: number;
}
/**
 * How far a paper fit's sheet stands from the mesh, measured at every
 * point. `fromMesh` and `fromSheet` as for a piece, over the whole sheet
 * and the part of the mesh its pieces stand for; `outline`, the largest
 * distance between the sheet's open edges and the open edges of that part
 * of the mesh, either way (the mesh's own, and those beside a piece left
 * off); `seam`, the largest distance between the two sides of a glued
 * seam, up to twice the gap. Each value is never under the true distance
 * (with the sheet as the kernel draws it), and at most `margin` over it.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface PaperFitDistances extends PaperFitPieceDistances {
    /** The largest distance between the sheet's open edges and the mesh's, either way. */
    readonly outline: number;
    /** The largest distance between the two sides of a glued seam. */
    readonly seam: number;
    /** How far over the true distance each value may be. */
    readonly margin: number;
}
/**
 * A piece left off a paper fit's sheet: the input triangles it stands for
 * (a triangle a seam split with a kept piece included), its outline loops
 * on the mesh (the largest first), enough to draw it, and whether leaving
 * it off opens a hole the mesh does not have (no run of left-off pieces
 * joins it to the mesh's open edges).
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface PaperFitLeftOffPiece {
    /** The input triangles the piece stands for. */
    readonly triangles: readonly number[];
    /** Its outline loops on the mesh, the largest first. */
    readonly outline: readonly (readonly Vector3Like[])[];
    /** Whether leaving it off opens a hole the mesh does not have. */
    readonly opensHole: boolean;
}
/**
 * One piece of a paper fit: its surface, the mesh triangles it stands for
 * (indices into the input's `triangles`; a triangle a seam was cut through
 * is counted in each piece it is in), and how far it stands from the
 * mesh, measured at every point (`distances`; `largestDistance` is the
 * larger of the two). A piece with holes is one face with
 * inner loops (one face per outline, where its triangles meet at a corner
 * alone). A piece that could not be one face (its outline crosses itself
 * once its corners move onto the surfaces, it wraps round a cylinder's
 * axis) is drawn as its own triangles, flat, and `asTriangles` says why.
 * Unless `leaveOff` is `'nothing'`, a piece narrower than the gap (no
 * point of it more than half the gap from its own edge, or a sliver with
 * no area) is left off the sheet and is not listed: a triangle only it
 * held is in no piece (the result's `leftOff` lists them).
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface PaperFitPiece {
    /** The piece's surface. */
    readonly surface: Extract<FittedSurface, {
        kind: 'plane' | 'cylinder' | 'cone';
    }>;
    /** The mesh triangles the piece stands for, as indices into the input's `triangles`. */
    readonly triangles: readonly number[];
    /** The larger of `distances.fromMesh` and `distances.fromSheet`. */
    readonly largestDistance: number;
    /** How far the piece stands from the mesh, either way. */
    readonly distances: PaperFitPieceDistances;
    /** Why the piece is drawn as its own triangles rather than one face, when it is. */
    readonly asTriangles?: string;
}
/**
 * What `paperFit` returns. On success, `mesh` is the sheet: one planar or
 * `trimmed-rail` face per piece (a cylinder or cone piece that turns
 * nearly all the way round its axis is split into strips along straight
 * rulings), joined by glued seams whose gap is twice `gap` (each side
 * within `gap` of the mesh), and validated. Where a piece narrower than
 * the gap was left off, its neighbors' sides beside it are open edges of
 * the sheet, and `leftOff` lists the input triangles in the pieces left
 * off (a triangle a straightened seam split with a kept piece included),
 * those pieces' share of the mesh's area, 0 to 1, each piece, and whether
 * leaving them off split the sheet in more parts than the mesh has; it is
 * absent when nothing was left off. `distances` says how far the sheet
 * stands from the mesh, measured at every point, and `largestDistance` is
 * the larger of its `fromMesh` and `fromSheet`. A mesh the
 * fit cannot read (no triangles, an edge shared by more than two, a
 * corner that is not finite) is refused
 * as `'invalid-mesh'`; one whose every piece is narrower than the gap,
 * as `'failed'`.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type PaperFitResult = {
    /** The mesh was fitted. */
    readonly ok: true;
    /** The sheet. */
    readonly model: Model;
    /** The pieces, each with its surface and triangles. */
    readonly pieces: readonly PaperFitPiece[];
    /** How many faces the sheet has. */
    readonly faceCount: number;
    /** The earlier name of `faceCount`, kept until 0.2.0. @deprecated Use `faceCount`. */
    readonly faces: number;
    /** The larger of `distances.fromMesh` and `distances.fromSheet`. */
    readonly largestDistance: number;
    /** How far the sheet stands from the mesh, its outline from the mesh's, and a seam's sides apart. */
    readonly distances: PaperFitDistances;
    /** What was left off, when anything was. */
    readonly leftOff?: {
        /** The input triangles in the pieces left off. */
        readonly triangles: readonly number[];
        /** Those pieces' share of the mesh's area, 0 to 1. */
        readonly area: number;
        /** Each piece left off. */
        readonly pieces: readonly PaperFitLeftOffPiece[];
        /** Whether leaving them off split the sheet into more parts than the mesh has. */
        readonly splitsSheet: boolean;
    };
} | {
    /** The mesh could not be fitted. */
    readonly ok: false;
    /** Why: its code and the sentence a host may show. */
    readonly error: Refusal<'invalid-mesh' | 'failed'>;
};
/**
 * Fit a triangle mesh with paper pieces (planes, cylinders and cones) each
 * within `options.gap` of it, joined into one sheet by glued seams,
 * seeking few pieces: the count is kept low, not proven least. The method
 * follows D-Charts (Julius, Kraevoy and Sheffer, 2005): charts are grown
 * by greedy merging of neighbors while their union fits one surface within
 * the gap at its corners (the minimax fit, by the Pólya algorithm), their
 * borders are then shortened over the whole mesh at once by
 * alpha-expansion graph cut (Boykov, Veksler and Zabih, 2001), seams are
 * cut straight through the triangles they cross where both sides stay
 * within the gap, and a chart that wraps round its axis is slit along one
 * straight generator. Each piece is then held to the gap at every point of
 * its triangles, found by branch and bound on a Lipschitz bound
 * (the bound of Piyavskii's method), refit by Remez's first algorithm where it is past,
 * and drawn as its triangles where no surface holds it. Pieces are fitted
 * to 90% of the gap (then 80% and 70%) so that the sheet as drawn, its
 * corners moved to meet at seams, measures within the gap; where none
 * does, `distances` says by how much it stands past. With `simplify`,
 * the pieces are fitted to the simplified copy, each input triangle is
 * given the pieces of the copy's triangle nearest its centroid, and each
 * distance adds the copy's measured distance from the mesh (the margin
 * twice), so the result's distances still bound the sheet against the
 * mesh given. Triangles share corners by index; a triangle soup is welded
 * at corners that are equal.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export declare function paperFit(patch: SurfaceFitPatch, options: PaperFitOptions): PaperFitResult;
