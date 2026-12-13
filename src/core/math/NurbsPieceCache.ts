/**
 * A NURBS surface's Bézier pieces, worked out once per surface record and
 * kept beside it: a surface record is never written once a face holds it
 * (`EdgeCurveCopy.ts`), so the record's identity names its pieces. A record
 * may also carry its own (`cachedPatches`, as a builder left it).
 */
const NURBS_PIECES = new WeakMap<object, unknown>();

/**
 * The pieces kept for `g`, if any.
 * @internal
 */
export function cachedNurbsPieces<T>(g: object): T | undefined {
    return ((g as { cachedPatches?: T }).cachedPatches ?? NURBS_PIECES.get(g)) as T | undefined;
}

/**
 * Keep `pieces` for `g` (see {@link cachedNurbsPieces}).
 * @internal
 */
export function rememberNurbsPieces(g: object, pieces: unknown): void {
    NURBS_PIECES.set(g, pieces);
}

/**
 * Forget the pieces kept for `g`, whose controls are about to move.
 * @internal
 */
export function forgetNurbsPieces(g: object): void {
    NURBS_PIECES.delete(g);
    if (!Object.isFrozen(g)) delete (g as { cachedPatches?: unknown }).cachedPatches;
}
