/**
 * A sheet with a curved side, for the folding tests.
 */
import { Vector3 } from '../math/linear';
import type { HalfEdgeMesh, Vertex } from '../half-edge/HalfEdgeMesh';
import { arcFromThreePoints } from '../math/ArcMath';

/**
 * A 4 × 2 sheet, [−2, 2] × [−1, 1], whose right side is a half circle
 * bulging to (3, 0), creased along x = 0, drawn into `mesh`. Returns its
 * vertices: a (−2, −1), b (0, −1), c (2, −1), d (2, 1), e (0, 1), f (−2, 1).
 * With `curvedCrease`, the crease is instead an arc from b to e through
 * (0.5, 0).
 * @internal
 */
export function drawBulgingSheet(mesh: HalfEdgeMesh, curvedCrease = false): Record<'a' | 'b' | 'c' | 'd' | 'e' | 'f', Vertex> {
    const at = (x: number, y: number) => mesh.addVertex(new Vector3(x, y, 0));
    const a = at(-2, -1), b = at(0, -1), c = at(2, -1), d = at(2, 1), e = at(0, 1), f = at(-2, 1);
    mesh.makeFaceEdge(a, b);
    mesh.makeFaceEdge(b, c);
    mesh.makeArcEdge(c, d, arcFromThreePoints(new Vector3(2, -1, 0), new Vector3(3, 0, 0), new Vector3(2, 1, 0)));
    mesh.makeFaceEdge(d, e);
    mesh.makeFaceEdge(e, f);
    mesh.makeFaceEdge(f, a);
    if (curvedCrease) mesh.makeArcEdge(b, e, arcFromThreePoints(new Vector3(0, -1, 0), new Vector3(0.5, 0, 0), new Vector3(0, 1, 0)));
    else mesh.makeFaceEdge(b, e);
    return { a, b, c, d, e, f };
}
