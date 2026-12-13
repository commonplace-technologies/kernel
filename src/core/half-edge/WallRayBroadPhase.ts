/**
 * The broad phase of Sweep's wall-distance check (`maxInwardOffset`):
 * which faces a wall-sample ray can meet, nearest first.
 *
 * The check casts a ray from each of up to ~70 samples of the pushed face
 * at every other face, and a curved face's pick is an exact curve-surface
 * subdivision. On a part with thousands of curved faces that is most of a
 * push (ABC 0007 00076995 ran past the corpus's 1800 s ceiling). A
 * bounding sphere rejects little there: a thread's faces wrap its axis,
 * so the sphere round one turn holds the axis and the turns beside it.
 * Boxes of the face's surface, one per Bézier piece of a grid surface,
 * hug a helix far closer, and ordering the faces by where the ray enters
 * their boxes lets a cast stop once the nearest wall found is nearer than
 * every box left.
 *
 * Every box here holds the part of the surface it stands for, so a face
 * left out is one the ray cannot meet nearer than the wall already found:
 * the check's answer is the brute-force answer (`WallRayBroadPhase.test.ts`).
 * A face this module cannot bound has no boxes and is always picked.
 */
import type { Ray, Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import type { FaceSurface } from './FaceSurface';
import { growBox, growBoxByEdge, growBoxByRailHull, MAX_BOUNDARY_WALK_STEPS, paddedCurveBox } from './FaceBounds';
import type { GridSurfaceValue } from '../math/GridSurface';
import { decomposeNurbsSurfaceToBezierPatches } from '../math/NurbsSurfaceMath';
import { RESOLUTION_REL } from '../math/tolerances/basis';
import { TRIM_EDGE_SAG_REL } from '../math/tolerances/halfEdge';
import { editLane } from './EditLane';
import { cachedNurbsPieces } from '../math/NurbsPieceCache';

/**
 * A face a wall ray may meet: its outer corners (for `raycastFace`) and
 * boxes whose union holds its surface, or `null` when it has no bound.
 * @internal
 */
export interface WallCandidate {
    readonly face: Face;
    readonly verts: Vertex[];
    readonly boxes: readonly Float64Array[] | null;
}

/**
 * Every face of `mesh` but `face` with a non-empty outer loop, each with
 * the boxes of {@link faceSurfaceBoxes}.
 * @internal
 */
export function wallCandidates(mesh: HalfEdgeMesh, face: Face): WallCandidate[] {
    const out: WallCandidate[] = [];
    for (const other of mesh.faces.values()) {
        if (other.id === face.id) continue;
        // No corner-count floor: `raycastFace` picks monogon / digon
        // faces by their densified boundary, and a cylinder's
        // bottom cap IS the opposing wall of its top cap.
        const verts = mesh.getFaceVertices(other, 'outer');
        if (verts.length === 0) continue;
        out.push({ face: other, verts, boxes: faceSurfaceBoxes(other) });
    }
    return out;
}

const emptyBox = () => new Float64Array([Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]);

/**
 * Boxes whose union holds every point of `face`, each padded by
 * {@link RESOLUTION_REL} of its size and place so a rounding tie is never
 * rejected; `null` when this module cannot bound the face:
 *
 *  - a flat face (or one with no surface) lies in the hull of its outer
 *    boundary, when every edge of it is a curve whose hull is known;
 *  - a `ruled` or `developable-bezier` face lies in the hull of its two
 *    rails, and a `ruled-chain` face in the hull of its straight boundary;
 *  - a `trimmed-rail` region lies in its rail pair's hull, and in its
 *    boundary's box grown by the chord sagitta (as `computeFaceBoundingSphere`
 *    reads it): the box both hold;
 *  - a grid surface, whole or trimmed, lies in the union of its Bézier
 *    pieces' control-net hulls (positive weights): one box a piece;
 *  - anything else (a tangent developable, a host patch) has no bound.
 * @internal
 */
export function faceSurfaceBoxes(face: Face): Float64Array[] | null {
    const boxes = rawBoxes(face);
    if (!boxes || boxes.length === 0) return null;
    for (const box of boxes) {
        if (!(box[3] >= box[0] && box[4] >= box[1] && box[5] >= box[2])) return null;
        let size = 0;
        for (let i = 0; i < 3; i++) size = Math.max(size, box[i + 3] - box[i], Math.abs(box[i]), Math.abs(box[i + 3]));
        if (!Number.isFinite(size)) return null;
        const pad = RESOLUTION_REL * size;
        for (let i = 0; i < 3; i++) { box[i] -= pad; box[i + 3] += pad; }
    }
    return boxes;
}

function rawBoxes(face: Face): Float64Array[] | null {
    const s = face.surface;
    const box = emptyBox();
    switch (s?.kind) {
        case undefined:
        case 'planar':
        case 'ruled-chain':
            return growByOuterLoop(box, face.outerLoop) ? [box] : null;
        case 'ruled':
        case 'developable-bezier':
            return growByEdge(box, s.railA) && growByEdge(box, s.railB) ? [box] : null;
        case 'trimmed-rail': {
            if (!growBoxByRailHull(box, s.rails)) return null;
            const rim = emptyBox();
            if (!growByOuterLoop(rim, face.outerLoop)) return [box];
            const pad = TRIM_EDGE_SAG_REL * editLane().railPairScale(s.rails);
            if (!Number.isFinite(pad)) return [box];
            for (let i = 0; i < 3; i++) {
                const lo = Math.max(box[i], rim[i] - pad), hi = Math.min(box[i + 3], rim[i + 3] + pad);
                // Both hold the face; rounding alone can cross them.
                box[i] = Math.min(lo, hi);
                box[i + 3] = Math.max(lo, hi);
            }
            return [box];
        }
        case 'trimmed-patch':
            return gridBoxes(s.patch);
        case 'rational-bezier-bicubic-patch':
        case 'nurbs-surface-bicubic':
            return gridBoxes(s);
        default:
            return null;
    }
}

/** One box per Bézier piece of a grid surface's net; `null` for a tangent developable or a non-positive weight. */
function gridBoxes(g: GridSurfaceValue | Extract<FaceSurface, { kind: 'trimmed-patch' }>['patch']): Float64Array[] | null {
    let nets: readonly { controls: readonly Vector3[]; weights: readonly number[] }[];
    if (g.kind === 'rational-bezier-bicubic-patch') {
        nets = [g];
    } else if (g.kind === 'nurbs-surface-bicubic' || g.kind === 'nurbs-surface') {
        try {
            nets = (cachedNurbsPieces<typeof g.cachedPatches>(g) ?? decomposeNurbsSurfaceToBezierPatches(g.surface)).flat();
        } catch {
            nets = [g.surface];
        }
    } else {
        return null;
    }
    const out: Float64Array[] = [];
    for (const net of nets) {
        for (const w of net.weights) if (!(w > 0)) return null;
        const box = emptyBox();
        for (const p of net.controls) growBox(box, p);
        out.push(box);
    }
    return out;
}

/** Grow `box` by a boundary edge whose curve's hull is known; `false` for any other curve. */
function growByEdge(box: Float64Array, h: HalfEdge): boolean {
    if (h.curve.type === 'line') return growBoxByEdge(box, h);
    const b = paddedCurveBox(h, 0);
    if (!b) return false;
    for (let i = 0; i < 3; i++) {
        if (b[i] < box[i]) box[i] = b[i];
        if (b[i + 3] > box[i + 3]) box[i + 3] = b[i + 3];
    }
    return true;
}

function growByOuterLoop(box: Float64Array, start: HalfEdge | null): boolean {
    if (!start) return false;
    let h: HalfEdge = start;
    let steps = 0;
    do {
        if (!growByEdge(box, h)) return false;
        if (!h.next || ++steps > MAX_BOUNDARY_WALK_STEPS) return false;
        h = h.next;
    } while (h !== start);
    return true;
}

/**
 * Where `ray` (origin, direction) enters `box`, clamped to 0 at the
 * origin; `Infinity` when it misses the box or the box is behind it.
 * @internal
 */
export function rayEntersBox(ray: Ray, box: Float64Array): number {
    const o = ray.origin, d = ray.direction;
    let lo = 0, hi = Infinity;
    for (let i = 0; i < 3; i++) {
        const oi = i === 0 ? o.x : i === 1 ? o.y : o.z;
        const di = i === 0 ? d.x : i === 1 ? d.y : d.z;
        if (di === 0) {
            if (oi < box[i] || oi > box[i + 3]) return Infinity;
            continue;
        }
        let t0 = (box[i] - oi) / di, t1 = (box[i + 3] - oi) / di;
        if (t0 > t1) { const t = t0; t0 = t1; t1 = t; }
        if (t0 > lo) lo = t0;
        if (t1 < hi) hi = t1;
        if (lo > hi) return Infinity;
    }
    return lo;
}

/**
 * Visit the faces of `candidates` not in `skip` whose boxes `ray` enters,
 * nearest entry first, with that entry (0 for a face with no boxes), until
 * `visit` returns `false`. Equal entries keep the mesh's face order.
 * @internal
 */
export function walkWallCandidates(
    candidates: readonly WallCandidate[],
    ray: Ray,
    skip: ReadonlySet<Face> | null,
    visit: (c: WallCandidate, enter: number) => boolean,
): void {
    const met: { c: WallCandidate; t: number }[] = [];
    for (const c of candidates) {
        if (skip && skip.has(c.face)) continue;
        let t = c.boxes ? Infinity : 0;
        if (c.boxes) for (const b of c.boxes) t = Math.min(t, rayEntersBox(ray, b));
        if (t < Infinity) met.push({ c, t });
    }
    met.sort((a, b) => a.t - b.t);
    for (const { c, t } of met) if (!visit(c, t)) return;
}
