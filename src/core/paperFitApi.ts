/**
 * The paper fit as the STL package exports it: a scanned or sculpted
 * triangle mesh to one sheet of developable pieces (planes, cylinders and
 * cones) joined by glued seams, for `unfold` and `paperModel`. Declared
 * here under the names the package gives them.
 */
import { runPaperFit, type PaperFitRun } from './io/stl/paper/paperFit';
import { runPaperFitOnWorkers, servePaperFitsOn } from './io/stl/paper/paperFitWorkers';
import type { ReadWorkers, ReadWorkerScope } from './stlApi';
import type { Developable } from './io/stl/paper/paperSurface';
import { cross, perpendicular, scale } from './io/stl/stlMath';
import type { HalfEdgeMesh } from './half-edge/HalfEdgeMesh';
import type { Refusal } from './kernelShapes';
import { toDegrees, withDeprecatedNames, withEarlierValues } from './deprecatedNames';
import type { FittedSurface, SurfaceFitPatch } from './surfaceFitApi';

/**
 * How `paperFit` fits: `gap`, the largest distance a piece may stand from
 * the mesh, in the points' unit; `kinds`, the surfaces a piece may be (all
 * three by default); `sharpDegrees`, the angle in degrees between two
 * triangles' normals past which an edge is always a seam (30 by default);
 * and `seamCost`, a factor on the cost of a seam along each triangle side
 * (three per triangle, side `k` running from corner `k` to corner
 * `k + 1`), 1 where it is left out: below 1 where a seam is wanted (a
 * crease, a valley), above 1 where it is not. Where seams go is the
 * caller's to say; the fit keeps the pieces fewest and the seams short.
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
    /**
     * Workers to share the chart fits with (each made to run `servePaperFits()`): the fit then
     * returns a Promise of the same result it gives without them.
     */
    readonly workers?: ReadWorkers;
}

/**
 * One piece of a paper fit: its surface, the mesh triangles it stands for
 * (indices into the input's `triangles`; a triangle a seam was cut through
 * is counted in each piece it is in), and the largest distance of those
 * triangles' corners from the sheet. A piece with holes is one face with
 * inner loops (one face per outline, where its triangles meet at a corner
 * alone). A piece that could not be one face (its outline crosses itself
 * once its corners move onto the surfaces, it wraps round a cylinder's
 * axis) is drawn as its own triangles, flat, and `asTriangles` says why.
 * A piece narrower than the gap (no point of it more than half the gap
 * from its own edge, or a sliver with no area) is left off the sheet and
 * is not listed: a triangle only it held is in no piece (the result's
 * `leftOff` lists them).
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
    /** The largest distance of those triangles' corners from the sheet. */
    readonly largestDistance: number;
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
 * off (a triangle a straightened seam split with a kept piece included)
 * and those pieces' share of the mesh's area, 0 to 1; it is absent when
 * nothing was left off. `largestDistance` is the largest over the pieces. A mesh the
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
        readonly mesh: HalfEdgeMesh;
        /** The pieces, each with its surface and triangles. */
        readonly pieces: readonly PaperFitPiece[];
        /** How many faces the sheet has. */
        readonly faceCount: number;
        /** The earlier name of `faceCount`, kept until 0.2.0. @deprecated Use `faceCount`. */
        readonly faces: number;
        /** The largest distance over the pieces. */
        readonly largestDistance: number;
        /** What was left off, when anything was. */
        readonly leftOff?: {
            /** The input triangles in the pieces left off. */
            readonly triangles: readonly number[];
            /** Those pieces' share of the mesh's area, 0 to 1. */
            readonly area: number;
        };
    }
    | {
        /** The mesh could not be fitted. */
        readonly ok: false;
        /** Why: its code and the sentence a host may show. */
        readonly error: Refusal<'invalid-mesh' | 'failed'>;
    };

/**
 * Fit a triangle mesh with the fewest paper pieces (planes, cylinders and
 * cones) each within `options.gap` of it, joined into one sheet by glued
 * seams. The method follows D-Charts (Julius, Kraevoy and Sheffer, 2005):
 * charts are grown by merging neighbors while their union fits one
 * surface within the gap (the minimax fit, by the Pólya algorithm), their
 * borders are then shortened over the whole mesh at once by alpha-expansion
 * graph cut (Boykov, Veksler and Zabih, 2001), seams are cut straight
 * through the triangles they cross where both sides stay within the gap,
 * and a chart that wraps round its axis is slit along one straight
 * generator. Triangles share corners by index; a triangle soup is welded
 * at corners that are equal.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function paperFit(patch: SurfaceFitPatch, options: PaperFitOptions & {
    /** Workers to share the chart fits with: the fit returns a Promise. */
    readonly workers: ReadWorkers;
}): Promise<PaperFitResult>;
export function paperFit(patch: SurfaceFitPatch, options: PaperFitOptions & {
    /** No workers: the fit runs in place and returns its result. */
    readonly workers?: undefined;
}): PaperFitResult;
export function paperFit(patch: SurfaceFitPatch, options: PaperFitOptions): PaperFitResult | Promise<PaperFitResult>;
export function paperFit(patch: SurfaceFitPatch, options: PaperFitOptions): PaperFitResult | Promise<PaperFitResult> {
    const refuse = (message: string): PaperFitResult => ({ ok: false, error: { code: 'invalid-mesh', message } });
    const settle = options.workers
        ? (r: PaperFitResult): Promise<PaperFitResult> => Promise.resolve(r)
        : (r: PaperFitResult): PaperFitResult => r;
    if (!(options.gap > 0) || !Number.isFinite(options.gap)) throw new RangeError('paperFit: gap must be a positive number');
    if (options.sharpDegrees !== undefined && options.sharpAngle !== undefined) throw new RangeError('paperFit: give sharpDegrees, not also its earlier name sharpAngle');
    // Weld equal corners, so a soup reads as one surface.
    const index = new Map<string, number>(), at: number[] = [], pos: number[] = [];
    for (let i = 0; i < patch.points.length; i++) {
        const p = patch.points[i];
        if (!Number.isFinite(p.x) || !Number.isFinite(p.y) || !Number.isFinite(p.z)) return settle(refuse(`Point ${i} is not finite.`));
        const key = `${p.x},${p.y},${p.z}`;
        let j = index.get(key);
        if (j === undefined) { j = pos.length / 3; index.set(key, j); pos.push(p.x, p.y, p.z); }
        at.push(j);
    }
    const tri: number[] = [];
    for (const t of patch.triangles) {
        for (const k of t) if (!(Number.isInteger(k) && k >= 0 && k < at.length)) return settle(refuse(`Triangle index ${k} is outside the points.`));
        tri.push(at[t[0]], at[t[1]], at[t[2]]);
    }
    const seamCost = options.seamCost ? Float64Array.from(options.seamCost) : undefined;
    if (seamCost && seamCost.length !== tri.length) return settle(refuse(`seamCost has ${seamCost.length} entries; the mesh has ${tri.length} triangle sides.`));
    const input = { pos: Float64Array.from(pos), tri: Uint32Array.from(tri) };
    const settings = {
        gap: options.gap,
        sharpAngle: options.sharpDegrees ?? options.sharpAngle ?? 30,
        kinds: options.kinds ?? ['plane', 'cylinder', 'cone'] as const,
        seamCost,
    };
    if (options.workers) return runPaperFitOnWorkers(input, settings, options.workers).then(toResult);
    return toResult(runPaperFit(input, settings));
}

/**
 * Serve `paperFit`'s chart fits on a worker (see `ReadWorkers`). Run in a
 * worker script, it answers the fits a `paperFit` given `workers` sends
 * it: one script, `servePaperFits()` and nothing else, and
 * `workers: { count, create: () => new Worker(url, { type: 'module' }) }`
 * on the page, `url` the script's own (your bundler resolves it). `scope`
 * is where it listens and answers: the worker's own global scope unless
 * given (a Node `worker_threads` worker passes one around its
 * `parentPort`).
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function servePaperFits(scope: ReadWorkerScope = globalThis as unknown as ReadWorkerScope): void {
    servePaperFitsOn(scope);
}

/** The fit's run as `paperFit` returns it. */
function toResult(run: PaperFitRun): PaperFitResult {
    if (!run.ok) return { ok: false, error: { code: run.message.startsWith('The mesh') ? 'invalid-mesh' : 'failed', message: run.message } };
    const fit = {
        ok: true as const, mesh: run.mesh, faceCount: run.faces, largestDistance: run.largestDistance,
        ...(run.leftOff ? { leftOff: run.leftOff } : {}),
        pieces: run.pieces.map((p) => ({
            surface: toFitted(p.surface), triangles: p.triangles, largestDistance: p.largestDistance,
            ...(p.asTriangles ? { asTriangles: p.asTriangles } : {}),
        })),
    };
    return withDeprecatedNames(fit, { faces: 'faceCount' });
}

function toFitted(s: Developable): PaperFitPiece['surface'] {
    if (s.kind === 'plane') {
        const uAxis = perpendicular(s.normal);
        return { kind: 'plane', origin: scale(s.normal, s.d), normal: s.normal, uAxis, vAxis: cross(s.normal, uAxis) };
    }
    if (s.kind === 'cylinder') return { kind: 'cylinder', origin: s.center, axis: s.axis, radius: s.radius };
    return withEarlierValues({ kind: 'cone' as const, apex: s.apex, axis: s.axis, halfAngleDegrees: toDegrees(s.halfAngle) }, { halfAngle: s.halfAngle });
}
