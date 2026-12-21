/**
 * The paper fit as the STL package exports it: a scanned or sculpted
 * triangle mesh to one sheet of developable pieces (planes, cylinders and
 * cones) joined by glued seams, for `unfold` and `paperModel`. Declared
 * here under the names the package gives them.
 */
import { runPaperFit, type PaperFitRun } from './paper/paperFit';
import { simplifyTriMesh, type SimplifyRun } from './paper/meshSimplify';
import { checkSimplifyOptions, type SimplifyMeshOptions } from './simplifyMeshApi';
import type { Developable } from './paper/paperSurface';
import { cross, len, perpendicular, scale, type V3 } from './stlMath';
import type { Model } from '@commonplace-technologies/kernel/step-support';
import { modelOf, say, sentences } from '@commonplace-technologies/kernel/step-support';
import type { Refusal } from '@commonplace-technologies/kernel/step-support';
import { toDegrees, withDeprecatedNames, withEarlierValues } from '@commonplace-technologies/kernel/step-support';
import type { FittedSurface, SurfaceFitPatch } from './surfaceFitApi';
import type { Vec3Like } from '@commonplace-technologies/kernel/step-support';
import { markFaceSources } from '@commonplace-technologies/kernel/step-support';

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
    readonly outline: readonly (readonly Vec3Like[])[];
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
    readonly surface: Extract<FittedSurface, { kind: 'plane' | 'cylinder' | 'cone' }>;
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
export type PaperFitResult =
    | {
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
    }
    | {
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
 * alpha-expansion graph cut (Boykov, Veksler and Zabih, 2001). A mesh
 * turned about an axis (a sphere, a torus, a vase), found by the
 * line-complex fit of Pottmann and Randrup (1998), is laid out instead as
 * rings of bands about that axis, each a cone, cylinder or flat annulus,
 * when they are fewer than the grown charts. Each seam is then moved onto
 * the curve where its two pieces' surfaces cross (the zero set of the
 * difference of their signed distances, traced through the triangles by
 * marching triangles), so its two sides meet; one that cannot be is cut
 * straight through the triangles it crosses where both sides stay within
 * the gap. A chart that wraps round its axis is slit along one straight
 * generator. Each piece is then held to the gap at every point of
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
export function paperFit(patch: SurfaceFitPatch, options: PaperFitOptions): PaperFitResult {
    const refuse = (message: string): PaperFitResult => ({ ok: false, error: { code: 'invalid-mesh', message, kind: 'geometry' } });
    if (!(options.gap > 0) || !Number.isFinite(options.gap)) throw new RangeError('paperFit: gap must be a positive number');
    if (options.sharpDegrees !== undefined && options.sharpAngle !== undefined) throw new RangeError('paperFit: give sharpDegrees, not also its earlier name sharpAngle');
    if (options.leaveOff !== undefined && options.leaveOff !== 'narrow' && options.leaveOff !== 'nothing') throw new RangeError("paperFit: leaveOff must be 'narrow' or 'nothing'");
    if (options.simplify) {
        checkSimplifyOptions(options.simplify, 'paperFit: simplify');
        if (!(options.simplify.maxDeviation < options.gap)) throw new RangeError('paperFit: simplify.maxDeviation must be under the gap');
        if (options.seamCost) throw new RangeError('paperFit: give seamCost or simplify, not both');
    }
    // Weld equal corners, so a soup reads as one surface.
    const index = new Map<string, number>(), at: number[] = [], pos: number[] = [];
    for (let i = 0; i < patch.points.length; i++) {
        const p = patch.points[i];
        if (!Number.isFinite(p.x) || !Number.isFinite(p.y) || !Number.isFinite(p.z)) return refuse(sentences(say('invalid-mesh#point-not-finite', { index: i })));
        const key = `${p.x},${p.y},${p.z}`;
        let j = index.get(key);
        if (j === undefined) { j = pos.length / 3; index.set(key, j); pos.push(p.x, p.y, p.z); }
        at.push(j);
    }
    const tri: number[] = [];
    for (const t of patch.triangles) {
        for (const k of t) if (!(Number.isInteger(k) && k >= 0 && k < at.length)) return refuse(sentences(say('invalid-mesh#triangle-index', { index: String(k) })));
        tri.push(at[t[0]], at[t[1]], at[t[2]]);
    }
    const seamCost = options.seamCost ? Float64Array.from(options.seamCost) : undefined;
    if (seamCost && seamCost.length !== tri.length) return refuse(sentences(say('invalid-mesh#seam-cost', { given: seamCost.length, sides: tri.length })));
    const sharpAngle = options.sharpDegrees ?? options.sharpAngle ?? 30;
    const welded = { pos: Float64Array.from(pos), tri: Uint32Array.from(tri) };
    const simplified = options.simplify ? simplifyTriMesh(welded, { ...options.simplify, sharpAngle }) : null;
    const fitted = runPaperFit(simplified?.mesh ?? welded, {
        gap: options.gap - (simplified?.largestDistance ?? 0),
        sharpAngle,
        kinds: options.kinds ?? ['plane', 'cylinder', 'cone'],
        seamCost,
        leaveOff: options.leaveOff ?? 'narrow',
    });
    if (!fitted.ok) return { ok: false, error: { code: fitted.code, message: fitted.message, kind: 'geometry' } };
    const run = simplified ? onInput(fitted, simplified, welded) : fitted;
    // The sheet's faces are fitted, and say within what, so a writer does not call them exact.
    markFaceSources(run.mesh, { kind: 'fitted', gap: run.largestDistance });
    const fit = {
        ok: true as const, model: modelOf(run.mesh), faceCount: run.faces, largestDistance: run.largestDistance, distances: run.distances,
        ...(run.leftOff ? {
            leftOff: {
                triangles: run.leftOff.triangles, area: run.leftOff.area, splitsSheet: run.leftOff.splitsSheet,
                pieces: run.leftOff.pieces.map((p) => ({ triangles: p.triangles, outline: p.outline.map((l) => l.map(([x, y, z]) => ({ x, y, z }))), opensHole: p.opensHole })),
            },
        } : {}),
        pieces: run.pieces.map((p) => ({
            surface: toFitted(p.surface), triangles: p.triangles, largestDistance: p.largestDistance, distances: p.distances,
            ...(p.asTriangles ? { asTriangles: p.asTriangles } : {}),
        })),
    };
    return withDeprecatedNames(fit, { faces: 'faceCount' });
}

/**
 * A fit of the simplified copy read back onto the input: each input
 * triangle in the pieces of the copy's triangle nearest its centroid, the
 * left-off area as a share of the input's, and each distance plus the
 * copy's distance from the input (the margin plus twice it).
 */
function onInput(run: Extract<PaperFitRun, { ok: true }>, s: SimplifyRun, input: { pos: Float64Array; tri: Uint32Array }): Extract<PaperFitRun, { ok: true }> {
    const d = s.largestDistance, of: number[][] = [];
    s.triangles.forEach((st, t) => { (of[st] ??= []).push(t); });
    const back = (tris: readonly number[]): number[] => [...new Set(tris.flatMap((st) => of[st] ?? []))].sort((a, b) => a - b);
    const area = (t: number): number => {
        const p = (k: number): V3 => { const v = input.tri[3 * t + k]; return [input.pos[3 * v], input.pos[3 * v + 1], input.pos[3 * v + 2]]; };
        const [a, b, c] = [p(0), p(1), p(2)];
        const n = cross([b[0] - a[0], b[1] - a[1], b[2] - a[2]], [c[0] - a[0], c[1] - a[1], c[2] - a[2]]);
        return len(n) / 2;
    };
    let whole = 0;
    for (let t = 0; t < input.tri.length / 3; t++) whole += area(t);
    const leftOff = run.leftOff && (() => {
        const triangles = back(run.leftOff!.triangles);
        const off = triangles.reduce((sum, t) => sum + area(t), 0);
        return { ...run.leftOff!, triangles, area: whole > 0 ? off / whole : 0, pieces: run.leftOff!.pieces.map((p) => ({ ...p, triangles: back(p.triangles) })) };
    })();
    return {
        ...run,
        ...(leftOff ? { leftOff } : {}),
        largestDistance: run.largestDistance + d,
        distances: { ...run.distances, fromMesh: run.distances.fromMesh + d, fromSheet: run.distances.fromSheet + d, outline: run.distances.outline + d, margin: run.distances.margin + 2 * d },
        pieces: run.pieces.map((p) => ({
            ...p, triangles: back(p.triangles), largestDistance: p.largestDistance + d,
            distances: { fromMesh: p.distances.fromMesh + d, fromSheet: p.distances.fromSheet + d },
        })),
    };
}

function toFitted(s: Developable): PaperFitPiece['surface'] {
    if (s.kind === 'plane') {
        const uAxis = perpendicular(s.normal);
        return { kind: 'plane', origin: scale(s.normal, s.d), normal: s.normal, uAxis, vAxis: cross(s.normal, uAxis) };
    }
    if (s.kind === 'cylinder') return { kind: 'cylinder', origin: s.center, axis: s.axis, radius: s.radius };
    return withEarlierValues({ kind: 'cone' as const, apex: s.apex, axis: s.axis, halfAngleDegrees: toDegrees(s.halfAngle) }, { halfAngle: s.halfAngle });
}
