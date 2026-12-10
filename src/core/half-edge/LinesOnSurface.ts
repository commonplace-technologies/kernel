/**
 * A drawing scope whose straight lines are drawn ON a curved wall, by a
 * caller that makes each one the wall's surface trim after (the Line tool
 * drawing on a wall it hovers, a window copied onto a wall). Inside it,
 * `makeFaceEdge` divides a `trimmed-rail` wall along a straight line
 * between two points of its boundary that runs under the wall, so the
 * caller can trim it. Outside it, such a line is a line through space and
 * does not divide the wall, as the same line across the wall before its
 * outline was cut (`ruled`) does not: divided, the wall kept a piece
 * whose boundary is off its surface (validator rule 21, fuzz hunt bucket
 * 20604ae0d6). Until 2026-12-10 the scope ran the other way round (a
 * rectangle's straight sides opted out of the split).
 * @internal
 */
let depth = 0;

/**
 * Run `fn` drawing lines on a curved wall (see the module comment).
 * @internal
 */
export function withLinesOnSurface<T>(fn: () => T): T {
    depth++;
    try {
        return fn();
    } finally {
        depth--;
    }
}

/**
 * Whether a lines-on-surface scope is open.
 * @internal
 */
export function drawingLinesOnSurface(): boolean {
    return depth > 0;
}
