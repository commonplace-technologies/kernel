/**
 * Which way does a closed loop drawn on a CURVED rail host (`ruled` /
 * `developable-bezier` whose boundary is not planar) run, relative to
 * that host? The curved half of `InscribedLoopOrientation`, kept off
 * first paint in the developed-arc chunk (`DevelopedArcCore`).
 *
 * A rail host's own loop is `(u, v)`-CCW by construction
 * (`S = (1 − v)·A(u) + v·B(1 − u)`: rail A walked forward at `v = 0`,
 * rail B forward at `v = 1` as `u` falls), so a loop facing like the host
 * is `(u, v)`-CCW. This is the signed area of the loop's corners in the
 * host's `(u, v)` — exact for a ring of `uv-line` trims and rulings, which
 * are straight there. On a closed band `u` is unwrapped corner to corner
 * the short way (`|Δu| ≤ ½`), as `surfaceTrimForChord` stores the trims.
 *
 * @internal
 */
import type { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { hasRails } from './FaceSurface';
import { tessellateHalfEdge } from './EdgeTessellation';
import { deviationOf } from './RenderDeviation';

/**
 * `true` when `loop` is `(u, v)`-CCW on `host` (it faces like the host),
 * `false` when clockwise, `null` when a corner does not invert or the
 * ring is degenerate.
 * @internal
 */
export function railLoopRunsWithHost(
    mesh: HalfEdgeMesh,
    host: Face,
    loop: readonly HalfEdge[],
): boolean | null {
    if (!hasRails(host.surface) || loop.length < 3) return null;
    const { railA, railB } = host.surface;
    const closed = railA.twin?.vertex === railA.vertex && railB.twin?.vertex === railB.vertex;
    const uv: Array<[number, number]> = [];
    for (const h of loop) {
        const p = mesh.projectPointToRuledUV(h.vertex.position, host);
        if (!p) return null;
        let u = p.u;
        if (closed && uv.length > 0) u += Math.round(uv[uv.length - 1][0] - u);
        uv.push([u, p.v]);
    }
    let twice = 0;
    for (let i = 0; i < uv.length; i++) {
        const [x0, y0] = uv[i];
        const [x1, y1] = uv[(i + 1) % uv.length];
        twice += x0 * y1 - x1 * y0;
    }
    return twice !== 0 && Number.isFinite(twice) ? twice > 0 : null;
}

/**
 * ADR-026 4c-X — {@link railLoopRunsWithHost} for a loop with curved
 * sides (a circle's arcs on the wall): the signed area of the loop's
 * render tessellation in the host's `(u, v)`, so a two-edge lens (a circle
 * across a window's jamb) and a loop whose corners alone would wind the
 * wrong way are read right.
 * @internal
 */
export function railLoopRunsWithHostDense(
    mesh: HalfEdgeMesh,
    host: Face,
    loop: readonly HalfEdge[],
): boolean | null {
    if (!hasRails(host.surface) || loop.length < 1) return null;
    const { railA, railB } = host.surface;
    const closed = railA.twin?.vertex === railA.vertex && railB.twin?.vertex === railB.vertex;
    const uv: Array<[number, number]> = [];
    for (const h of loop) {
        let pts: Vector3[];
        try {
            pts = tessellateHalfEdge(h, deviationOf(h), mesh);
        } catch {
            return null;
        }
        for (let k = 0; k + 1 < pts.length; k++) {
            const p = mesh.projectPointToRuledUV(pts[k], host);
            if (!p) return null;
            let u = p.u;
            if (closed && uv.length > 0) u += Math.round(uv[uv.length - 1][0] - u);
            uv.push([u, p.v]);
        }
    }
    if (uv.length < 3) return null;
    let twice = 0;
    for (let i = 0; i < uv.length; i++) {
        const [x0, y0] = uv[i];
        const [x1, y1] = uv[(i + 1) % uv.length];
        twice += x0 * y1 - x1 * y0;
    }
    return twice !== 0 && Number.isFinite(twice) ? twice > 0 : null;
}

/**
 * ADR-026 4c-X — is the wall point `p` inside `loop` (read from its
 * tessellation in the host's `(u, v)`, even-odd; on a closed band `p` is
 * also tried a period either way)? `null` when a point does not invert.
 * Where a face's region is rebuilt on a curved wall, this places a hole
 * no wire joins to an outline in the part that holds it.
 * @internal
 */
export function railPointInLoopDense(
    mesh: HalfEdgeMesh,
    host: Face,
    loop: readonly HalfEdge[],
    p: Vector3,
): boolean | null {
    if (!hasRails(host.surface) || loop.length < 1) return null;
    const { railA, railB } = host.surface;
    const closed = railA.twin?.vertex === railA.vertex && railB.twin?.vertex === railB.vertex;
    const uv: Array<[number, number]> = [];
    for (const h of loop) {
        let pts: Vector3[];
        try {
            pts = tessellateHalfEdge(h, deviationOf(h), mesh);
        } catch {
            return null;
        }
        for (let k = 0; k + 1 < pts.length; k++) {
            const q = mesh.projectPointToRuledUV(pts[k], host);
            if (!q) return null;
            let u = q.u;
            if (closed && uv.length > 0) u += Math.round(uv[uv.length - 1][0] - u);
            uv.push([u, q.v]);
        }
    }
    if (uv.length < 3) return null;
    const at = mesh.projectPointToRuledUV(p, host);
    if (!at) return null;
    const inside = (u: number, v: number): boolean => {
        let odd = false;
        for (let i = 0, j = uv.length - 1; i < uv.length; j = i++) {
            const [ui, vi] = uv[i], [uj, vj] = uv[j];
            if ((vi > v) !== (vj > v) && u < ((uj - ui) * (v - vi)) / (vj - vi) + ui) odd = !odd;
        }
        return odd;
    };
    if (!closed) return inside(at.u, at.v);
    // The loop's `u` may sit a period or two from the point's.
    const mid = uv.reduce((s, [u]) => s + u, 0) / uv.length;
    const u0 = at.u + Math.round(mid - at.u);
    return inside(u0, at.v) || inside(u0 - 1, at.v) || inside(u0 + 1, at.v);
}
