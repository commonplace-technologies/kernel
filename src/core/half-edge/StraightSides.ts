/**
 * A drawing scope whose straight edges are the sides of a flat polygon
 * (the Rectangle's), not lines drawn on a surface. Inside it,
 * `makeFaceEdge` does not divide a curved wall along a side that runs
 * under the wall between two points of its boundary: the side is a
 * straight edge in the polygon's plane. Outside it, such a line divides
 * the wall and its caller makes it the wall's surface trim (the Line tool
 * drawing on a wall it hovers).
 * @internal
 */
let depth = 0;

/**
 * Run `fn` with straight polygon sides (see the module comment).
 * @internal
 */
export function withStraightSides<T>(fn: () => T): T {
    depth++;
    try {
        return fn();
    } finally {
        depth--;
    }
}

/**
 * Whether a straight-sides scope is open.
 * @internal
 */
export function drawingStraightSides(): boolean {
    return depth > 0;
}
