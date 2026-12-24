/**
 * What the routes of one draw share (plan 080 A1): state that was module
 * globals in `ArrangementFaceSync.ts`, now one object per top-level draw,
 * passed down the route and into the speculative routes it tries on copies.
 *
 * @internal
 */
export interface DrawSession {
    /** Inside `routeAfterReorienting`: no second reorientation. */
    reorienting: boolean;
    /** Straight draws no route took (`drawPlainLine`), counted for `crossingSplitRoutes` and `routeAfterReorienting`. */
    plainDraws: number;
}

/** @internal */
export function newDrawSession(): DrawSession {
    return { reorienting: false, plainDraws: 0 };
}
