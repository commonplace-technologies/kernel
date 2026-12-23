/**
 * A frame inset at exactly the distance where its inner outline closes:
 * the frame alone. A square inset by half its side is four triangles
 * meeting at its center; a rectangle inset by half its short side is two
 * triangles and two trapezoids meeting along a ridge; an L-shaped face
 * inset by half its narrow arm's width fills that arm, and the inner face
 * is what remains of the other arm.
 *
 * The distance is read off the inset's sides: each side of the inset
 * outline shortens linearly with the distance (until the first side goes
 * to nothing, which is the closing distance), so one inset at the asked
 * distance gives every side's rate. The frame is drawn on the face as
 * lines (the Line tool's commit, `drawLineSegment`): a spoke from each
 * corner to its inset point, then each side of the inset outline that
 * keeps a length, once. Drawing divides the face as any lines drawn on it
 * do, so a solid's face divides in place. The result is accepted only
 * when it is one frame piece per side of the face plus inner pieces, and
 * the pieces' areas add up to the face's.
 */
import { Vector3 } from '../math/linear';
import { APPROXIMATION_REL } from '../math/tolerances/basis';
import { scaleFor } from '../math/ScaleRelativeTolerance';
import { computeFrameInsetPositions } from '../half-edge/FrameInsetMath';
import { newellNormal } from '../half-edge/ShortCurvedLoop';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from '../half-edge/HalfEdgeMesh';
import { drawLineSegment } from '../controller/LineDraw';
import { collectVertexFans, isRingCorruption } from '../half-edge/RadialRingCore';

/**
 * The distance at which a frame inset of the outline `positions` closes:
 * where its first side goes to nothing, read off the inset by `distance`
 * (any inward distance: each side shortens linearly with it), and the
 * rate that side shortens at per unit of distance. `at` is `Infinity`
 * when no side shortens.
 * @internal
 */
export function frameInsetCloseAt(positions: readonly Vector3[], normal: Vector3, distance: number): { at: number; rate: number } {
    const n = positions.length;
    const none = { at: Infinity, rate: 0 };
    if (n < 3 || !(distance > 0)) return none;
    const extent = scaleFor(positions);
    const inset = computeFrameInsetPositions([...positions], normal, distance);
    let closing = none;
    for (let i = 0; i < n; i++) {
        const side = new Vector3().subVectors(positions[(i + 1) % n], positions[i]);
        const length = side.length();
        if (length <= APPROXIMATION_REL * extent) continue;
        const along = new Vector3().subVectors(inset[(i + 1) % n], inset[i]).dot(side) / length;
        const rate = (length - along) / distance;
        if (rate > 0 && length / rate < closing.at) closing = { at: length / rate, rate };
    }
    return closing;
}

/**
 * The closing distance ({@link frameInsetCloseAt}) when `distance` is
 * that distance within `APPROXIMATION_REL` of the outline's extent; else
 * `null`.
 * @internal
 */
export function frameInsetClosingDistance(positions: readonly Vector3[], normal: Vector3, distance: number): number | null {
    const { at } = frameInsetCloseAt(positions, normal, distance);
    return Number.isFinite(at) && Math.abs(distance - at) <= APPROXIMATION_REL * scaleFor(positions) ? at : null;
}

/**
 * Divide `face` into its frame at the closing distance `closing`
 * ({@link frameInsetClosingDistance}). Returns the inner face left inside
 * the frame (the largest, when the inner outline closes into several),
 * `null` when the frame fills the face, or `undefined` when the frame
 * could not be drawn as one piece per side: the mesh may then be changed,
 * and the caller restores it.
 * @internal
 */
export function drawClosedFrame(mesh: HalfEdgeMesh, face: Face, closing: number): Face | null | undefined {
    const corners = mesh.getFaceVertices(face);
    const positions = corners.map((v) => v.position.clone());
    const n = corners.length;
    const normal = mesh.computePathNormal(corners);
    const extent = scaleFor(positions);
    const near = APPROXIMATION_REL * extent;
    const area = newellNormal(positions).length();

    // Inset points that meet are one point (the corners a closed side ran between).
    const inset = computeFrameInsetPositions(positions, normal, closing);
    const group = inset.map((_, i) => i);
    const root = (i: number): number => (group[i] === i ? i : (group[i] = root(group[i])));
    for (let i = 0; i < n; i++) {
        for (let j = i + 1; j < n; j++) {
            if (inset[i].distanceTo(inset[j]) <= near) group[root(j)] = root(i);
        }
    }
    const at = new Map<number, Vertex>();
    const draw = (from: { position: Vector3; vertex?: Vertex }, to: number): boolean => {
        const known = at.get(to);
        const drawn = drawLineSegment(
            mesh,
            { position: from.position, vertexId: from.vertex?.id },
            known && mesh.vertices.has(known.id) ? { position: known.position, vertexId: known.id } : insetEnd(mesh, face, corners, inset[to]),
        );
        if (!drawn) return false;
        at.set(to, drawn.vertex);
        return true;
    };

    // The spokes, then each side of the inner outline that keeps a length, once.
    for (let i = 0; i < n; i++) {
        if (!mesh.vertices.has(corners[i].id) || !draw({ position: positions[i], vertex: corners[i] }, root(i))) return undefined;
    }
    const drawnSides = new Set<string>();
    for (let i = 0; i < n; i++) {
        const a = root(i), b = root((i + 1) % n);
        const key = a < b ? `${a}:${b}` : `${b}:${a}`;
        if (a === b || drawnSides.has(key)) continue;
        drawnSides.add(key);
        const start = at.get(a);
        if (!start || !draw({ position: start.position, vertex: start }, b)) return undefined;
    }

    // One frame piece per side, inner pieces holding no corner, areas adding up.
    const reached = new Set(at.values());
    const pieces = new Set<Face>();
    for (const h of mesh.halfEdges.values()) {
        if (h.face && reached.has(h.vertex)) pieces.add(h.face);
    }
    const cornerIds = new Set(corners.map((v) => v.id));
    let frames = 0, total = 0;
    let inner: Face | null = null, innerArea = 0;
    for (const f of pieces) {
        const verts = mesh.getFaceVertices(f);
        const pieceArea = newellNormal(verts.map((v) => v.position)).length();
        total += pieceArea;
        if (verts.some((v) => cornerIds.has(v.id))) frames++;
        else if (pieceArea > innerArea) { inner = f; innerArea = pieceArea; }
    }
    if (frames !== n || Math.abs(total - area) > near * extent) return undefined;
    return inner;
}

/**
 * Where a spoke of the frame ends: the inset point, on `face`. A vertex of
 * another face lying there that is not a corner of `face` (a corner of
 * another shell on the face, ADR-108 K9 row 4) is not the spoke's end: a
 * spoke drawn to it would join the two shells at a point, which the
 * non-manifold policy refuses. The spoke ends at a vertex of its own
 * there, beside it, as two shells' corners may lie at one position.
 */
function insetEnd(mesh: HalfEdgeMesh, face: Face, corners: readonly Vertex[], p: Vector3): { position: Vector3; vertexId?: string } {
    const there = mesh.findVertexAt(p);
    if (!there || corners.includes(there) || !touchesOtherFace(mesh, there, face)) return { position: p.clone() };
    return { position: p.clone(), vertexId: mesh.addVertex(p.clone()).id };
}

/**
 * Whether `v` is a corner of a face other than `face`, and of no edge of
 * `face` or wire beside it; `false` when a ring at `v` does not close.
 */
function touchesOtherFace(mesh: HalfEdgeMesh, v: Vertex, face: Face): boolean {
    let fans: HalfEdge[][];
    try {
        fans = collectVertexFans(v, mesh.loopWalkBound(), 'FrameInsetClose.touchesOtherFace');
    } catch (e) {
        if (isRingCorruption(e)) return false;
        throw e;
    }
    let other = false;
    for (const fan of fans) {
        for (const h of fan) {
            if (h.face === face || h.twin?.face === face) return false;
            if (h.face || h.twin?.face) other = true;
        }
    }
    return other;
}
