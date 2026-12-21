/** @internal */
export type V3 = [number, number, number];
/** @internal */
export declare const add: (a: V3, b: V3) => V3;
/** @internal */
export declare const sub: (a: V3, b: V3) => V3;
/** @internal */
export declare const scale: (a: V3, s: number) => V3;
/** @internal */
export declare const dot: (a: V3, b: V3) => number;
/** @internal */
export declare const cross: (a: V3, b: V3) => V3;
/** @internal */
export declare const len: (a: V3) => number;
/** @internal */
export declare const dist: (a: V3, b: V3) => number;
/** @internal */
export declare function unit(a: V3): V3;
/**
 * `p` with its component along unit `a` taken out.
 * @internal
 */
export declare const reject: (p: V3, a: V3) => V3;
/**

 * A unit vector square to unit `a`.

 * @internal

 */
export declare function perpendicular(a: V3): V3;
/**
 * Eigenvalues (ascending) and unit eigenvectors of the symmetric `n × n`
 * matrix `m` (row-major, not changed), by the cyclic Jacobi eigenvalue
 * method: plane rotations zero each off-diagonal entry in turn until the
 * off-diagonal part vanishes to the matrix's own scale.
 * @internal
 */
export declare function symmetricEigen(m: ArrayLike<number>, n: number): {
    values: number[];
    vectors: number[][];
};
/**

 * The eigenvector of the 3 × 3 symmetric `m` with the least (`'min'`) or greatest eigenvalue.

 * @internal

 */
export declare function eigenVector3(m: ArrayLike<number>, which: 'min' | 'max'): {
    value: number;
    vector: V3;
};
/**
 * Solve `A x = b` (`A` row-major `n × n`) by Gaussian elimination with
 * partial pivoting, or null when `A` is singular to its own scale.
 * @internal
 */
export declare function solveDense(A: ArrayLike<number>, b: ArrayLike<number>, n: number): number[] | null;
/**
 * The point nearest, in least squares, to the lines through `points[i]`
 * along unit `dirs[i]` (each weighted): solves
 * `Σ w (I − d dᵀ) x = Σ w (I − d dᵀ) p`. Null when the lines are all
 * parallel.
 * @internal
 */
export declare function nearestToLines(points: V3[], dirs: V3[], weights?: number[]): V3 | null;
/**
 * The circle nearest, in algebraic least squares, to the 2D points (the
 * Kåsa circle fit: `x² + y² + D x + E y + F = 0` solved linearly), or
 * null when they are collinear.
 * @internal
 */
export declare function fitCircle2(xs: number[], ys: number[]): {
    cx: number;
    cy: number;
    r: number;
} | null;
