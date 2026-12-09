/**
 * The fixture shared by the inscribed through-cut regressions: a
 * 3 × 3 × 1 box (times the frame's scale) with a 0.6 × 0.4 window drawn
 * on its top cap, off-center, in each of the three frames of
 * `ConcavePrismFixtures.testutil`. Not shipped (`*.testutil.ts`).
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { addPolygonPrismShell } from './CuboidBuilder';
import { computeEulerPoincareCounts } from './MeshValidator';
import type { Frame } from './ConcavePrismFixtures.testutil';

/** The window's footprint on the cap (unit scale). */
const WINDOW: readonly (readonly [number, number])[] = [[1.2, 0.3], [1.8, 0.3], [1.8, 0.7], [1.2, 0.7]];

/**
 * Volume of the box less the window's column, at `frame`'s scale.
 * @internal
 */
export function tunneledVolume(frame: Frame): number {
    return (9 - 0.6 * 0.4) * frame.scale ** 3;
}

/**
 * A point given in the box's own coordinates (unit scale), in `frame`.
 * @internal
 */
export function inFrame(frame: Frame, x: number, y: number, z: number): Vector3 {
    return new Vector3(x * frame.scale, y * frame.scale, z * frame.scale).applyMatrix4(frame.matrix);
}

/**
 * Build the box in `mesh` and draw the window on its top cap.
 * @internal
 */
export function buildWindowedBox(
    mesh: HalfEdgeMesh,
    frame: Frame,
): { cap: Face; inner: HalfEdge; pane: Face } {
    addPolygonPrismShell(
        mesh,
        [inFrame(frame, 0, 0, 0), inFrame(frame, 3, 0, 0), inFrame(frame, 3, 3, 0), inFrame(frame, 0, 3, 0)],
        frame.scale,
    );
    const [p0, p1, p2, p3] = WINDOW.map(([x, y]) => inFrame(frame, x, y, 1));
    const v0 = mesh.addVertex(p0);
    const v1 = mesh.makeEdgeVertex(v0, p1).vertex;
    const v2 = mesh.makeEdgeVertex(v1, p2).vertex;
    const v3 = mesh.makeEdgeVertex(v2, p3).vertex;
    const closing = mesh.makeFaceEdge(v3, v0);
    const cap = [...mesh.faces.values()].find((f) => f.innerLoops.length > 0);
    if (!cap) throw new Error('buildWindowedBox: the window was not routed as a hole');
    const inner = closing.face === cap ? closing : closing.twin!;
    const pane = inner.twin?.face;
    if (!pane) throw new Error('buildWindowedBox: the window has no pane');
    return { cap, inner, pane };
}

/**
 * `V E F H C G` as one comparable string.
 * @internal
 */
export function counts(mesh: HalfEdgeMesh): string {
    const c = computeEulerPoincareCounts(mesh);
    return `V${c.V} E${c.E} F${c.F} H${c.H} C${c.C} G${c.G}`;
}

/**
 * The box with one rectangular tunnel through it: 8 + 8 vertices, 12 + 12
 * edges, four walls + four tunnel walls + two holed caps.
 * @internal
 */
export const TUNNELED_BOX = 'V16 E24 F10 H2 C1 G1';

/**
 * The extent of the mesh along the box's own z (unit scale): `[0, 1]`
 * for anything that stays inside the box.
 * @internal
 */
export function heightRange(mesh: HalfEdgeMesh, frame: Frame): [number, number] {
    const origin = inFrame(frame, 0, 0, 0);
    const up = new Vector3(0, 0, 1).transformDirection(frame.matrix);
    let lo = Infinity;
    let hi = -Infinity;
    for (const v of mesh.vertices.values()) {
        const h = v.position.clone().sub(origin).dot(up) / frame.scale;
        lo = Math.min(lo, h);
        hi = Math.max(hi, h);
    }
    return [lo, hi];
}
