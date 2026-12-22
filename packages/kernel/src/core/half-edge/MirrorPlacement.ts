/**
 * ADR-107 Q9 follow-up — placing a mesh under a MIRROR (an affine map with
 * a negative determinant).
 *
 * An affine map carries every curve and surface of a mesh to its image
 * (`CarryTransform`), but a reflection also turns the mesh inside out: a
 * face loop that ran counter-clockwise about its outward normal runs
 * clockwise about the image's, so every face faces into the solid and the
 * signed volume is negative. Placing a mirrored mesh is therefore the carry
 * plus a re-winding of every shell, which is what this module adds.
 *
 * ## The re-winding
 *
 * {@link rewindPiecesForMirror} turns every edge of the pieces the other way
 * round (each half-edge takes its twin's end), so every loop runs the other
 * way, keeping each half-edge on its own face and each twin where it was. A `ruled` face reads its surface off two rails by the
 * convention "walking the loop, rail A goes `u = 0 → 1` and rail B goes
 * `u = 1 → 0`" (`FaceSurface.RuledFaceSurface`). Reversing the loop makes
 * the old rail A run `1 → 0`, so the two swap names: `S(u, v) = (1 − v)·A +
 * v·B` becomes `S(u, 1 − v)`, whose `S_u × S_v` is the old one negated,
 * which is the analytic normal of the mirrored face.
 *
 * Every other kind is remapped the same way, `v → 1 − v` in its own
 * parameters, so its front is `S_u × S_v` of the
 * image again:
 *
 * - `developable-bezier`: its two rails swap names, as `ruled`'s do;
 * - `trimmed-rail`: its by-value rail pair swaps (a trim-rim rail is
 *   carried whole by `CarryTransform`, its offset negated, and is not
 *   touched here);
 * - the bicubic patch and the NURBS surface: the net is reversed in `v`
 *   (and the NURBS `v` knots reflected); the NURBS patch cache is dropped;
 * - `trimmed-patch`: its `reversed` flag turns over (a tangent developable
 *   cannot always be re-parameterized to face the other way);
 * - `tangent-developable`: nothing; the descriptor has no side, its loop's
 *   winding gives it;
 * - `host-patch`: its lift is negated back (the carry negated it with the
 *   mirror, which turned the host's front over; the remap turns it back);
 * - a `surface-trim` edge: its `(u, v)` curve is reflected in `v` (a line's
 *   ends, an arc's or a developed circle's center, its angles negated, as
 *   the host's front-relative angles are, a whole ring keeping its sense),
 *   and its lift negated back.
 *
 * ## What is supported
 *
 * Any piece of a mesh: a closed solid, an open sheet, loose edges, so long
 * as the piece is whole (every edge at its vertices has both ends in it,
 * so turning it over moves nothing else). An open sheet is turned over as
 * a solid is, so its front is the mirror image of the front it had: every
 * half-edge takes its twin's end, every loop (the sheet's free outline
 * included) runs the other way, and every vertex ring is written the other
 * way round. A half-edge's `(u, v)` trim (`paramTrim`) is reversed with
 * its half-edge. Refused: an edge with more than two uses (ADR-110), whose
 * radial order a mirror would also have to reverse. A circle drawn on a
 * wall is carried under a mirror only when the mirror is a similarity of
 * the wall (`HostedCircleCarry`).
 * @internal
 */
import { Matrix4 } from '../math/linear';

import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import type { EdgeCurve, SurfaceTrim } from './EdgeCurve';
import type { FaceSurface } from './FaceSurface';
import { reverseFaceWindingByComponent } from './FaceWinding';
import { reverseParamTrim } from './ParametricTrim';
import { collectVertexFans } from './RadialRingCore';
import { collectVertexRing, collectWholeVertexRing, isDetachedWire, removeFromRing, writeFanOrder } from './VertexRing';
import { TOLERANCES } from '../math/KernelTolerances';
import { CurveRewrite } from './EdgeCurveCopy';
import type { WritableRecord } from '../math/Writable';

/**
 * Is the linear part of `matrix` a reflection (negative determinant)?
 * @internal
 */
export function reversesOrientation(matrix: Matrix4): boolean {
    const e = matrix.elements;
    const det = e[0] * (e[5] * e[10] - e[6] * e[9])
        - e[4] * (e[1] * e[10] - e[2] * e[9])
        + e[8] * (e[1] * e[6] - e[2] * e[5]);
    return det < 0;
}

/**
 * Can `mesh` be turned inside out by {@link rewindForMirror}? See the module
 * header for what is supported: anything but an edge with more than two
 * uses.
 * @internal
 */
export function canMirror(mesh: HalfEdgeMesh): boolean {
    return mirrorPieceRefusal(mesh, new Set(mesh.vertices.keys())) === null;
}

/**
 * Why the piece of `mesh` on `vertexIds` cannot be turned over by
 * {@link rewindPiecesForMirror}, or null: `'partial'` (an edge leaves the
 * piece, or a face has a loop outside it, so it is not whole), `'radial'` (an edge with more than two uses).
 * @internal
 */
export function mirrorPieceRefusal(mesh: HalfEdgeMesh, vertexIds: ReadonlySet<string>): 'partial' | 'radial' | null {
    const faces = new Set<Face>();
    for (const h of mesh.halfEdges.values()) {
        const here = vertexIds.has(h.vertex.id);
        const there = h.twin !== null && vertexIds.has(h.twin.vertex.id);
        if (!here && !there) continue;
        if (!h.twin || here !== there) return 'partial';
        if (h.radialNext) return 'radial';
        // A face with a hole is one piece with it.
        if (h.face && !faces.has(h.face)) {
            faces.add(h.face);
            if (!mesh.getFaceVertices(h.face, 'all').every((v) => vertexIds.has(v.id))) return 'partial';
        }
    }
    return null;
}

/** A `(u, v)` trim reflected in `v`, in place. */
function mirrorTrim(c: WritableRecord<SurfaceTrim>): void {
    const uv = c.uvCurve;
    if (uv.type === 'uv-line') {
        uv.start = [uv.start[0], 1 - uv.start[1]];
        uv.end = [uv.end[0], 1 - uv.end[1]];
        return;
    }
    uv.center = [uv.center[0], 1 - uv.center[1]];
    uv.startAngle = -uv.startAngle;
    // A whole ring keeps its sense: it winds about its host's front by
    // convention (validator rule 15), and which way its loops walk it is
    // read off the faces. A part of one runs from its start's image to
    // its end's.
    if (Math.abs(Math.abs(uv.sweepAngle) - 2 * Math.PI) > TOLERANCES.developedFullSweep) uv.sweepAngle = -uv.sweepAngle;
    if (c.offset) c.offset = -c.offset;
}

/** A face's surface with its parameter domain reflected in `v`. */
function mirrorSurface(s: FaceSurface): FaceSurface {
    switch (s.kind) {
        case 'ruled':
        case 'developable-bezier':
            // Between two rings on a wall (an Offset bump's side) the rails
            // keep their names: each ring's sense is read off the faces
            // (`selfLoopTrimForward`), so reversing the loop already turns
            // the wall's `u` round.
            if (s.railA.curve.type === 'surface-trim' && s.railB.curve.type === 'surface-trim') return s;
            return { ...s, railA: s.railB, railB: s.railA };
        case 'trimmed-rail':
            return { ...s, rails: { railA: s.rails.railB, railB: s.rails.railA } };
        case 'trimmed-patch':
            return { ...s, reversed: !s.reversed };
        case 'host-patch':
            return s.offset ? { ...s, offset: -s.offset } : s;
        case 'rational-bezier-bicubic-patch': {
            const flip = <T>(net: readonly T[]): T[] => net.map((_, k) => net[(k - (k % 4)) + 3 - (k % 4)]);
            return { ...s, controls: flip(s.controls), weights: flip(s.weights) };
        }
        case 'nurbs-surface-bicubic': {
            const n = s.surface.vCount;
            const flip = <T>(net: readonly T[]): T[] => net.map((_, k) => net[(k - (k % n)) + n - 1 - (k % n)]);
            const knots = s.surface.knotsV;
            const lo = knots[0], hi = knots[knots.length - 1];
            return {
                kind: 'nurbs-surface-bicubic',
                surface: {
                    ...s.surface,
                    controls: flip(s.surface.controls),
                    weights: flip(s.surface.weights),
                    knotsV: knots.map((_, k) => lo + hi - knots[knots.length - 1 - k]),
                },
            };
        }
        default:
            return s;
    }
}

/**
 * Turn `mesh` inside out, in place: every loop of every face the other way
 * round, and every face's parameter domain reflected in `v` (see the module
 * header). Call it after the vertices and curves have taken a reflection.
 * Precondition: {@link canMirror}.
 * @internal
 */
export function rewindForMirror(mesh: HalfEdgeMesh): void {
    rewindPiecesForMirror(mesh, new Set(mesh.vertices.keys()));
}

/**
 * {@link rewindForMirror} for the pieces of a mesh on `vertexIds` (the
 * Mirror verb), after their vertices and curves have taken a reflection:
 * every edge at those vertices runs the other way (each half-edge takes
 * its twin's end, and the loops through them reverse), every ring there is
 * written the other way round, each face's parameter domain is reflected
 * in `v`, every `surface-trim` edge is reflected, and every `(u, v)` trim
 * is reversed. Throws, changing nothing, when {@link mirrorPieceRefusal}
 * refuses the pieces.
 * @internal
 */
export function rewindPiecesForMirror(mesh: HalfEdgeMesh, vertexIds: ReadonlySet<string>): void {
    const refusal = mirrorPieceRefusal(mesh, vertexIds);
    if (refusal) throw new Error(`rewindPiecesForMirror: the pieces cannot be turned over (${refusal})`);
    const bound = mesh.halfEdges.size + 1;
    const halfEdges: HalfEdge[] = [];
    for (const h of mesh.halfEdges.values()) if (vertexIds.has(h.vertex.id)) halfEdges.push(h);
    const vertices: Vertex[] = [];
    for (const id of vertexIds) {
        const v = mesh.vertices.get(id);
        if (v?.halfEdge) vertices.push(v);
    }
    // Read everything before anything changes.
    const fans = vertices.map((v) => collectVertexFans(v, bound, 'rewindPiecesForMirror'));
    const old = new Map<HalfEdge, { next: HalfEdge | null; prev: HalfEdge | null; vertex: Vertex }>();
    for (const h of halfEdges) {
        if ((h.next === null) !== (h.prev === null)) throw new Error('rewindPiecesForMirror: a half-edge threaded on one side only');
        old.set(h, { next: h.next, prev: h.prev, vertex: h.vertex });
    }
    const anchors = vertices.map((v) => v.halfEdge!);

    const faces = new Set<Face>();
    for (const h of halfEdges) {
        const was = old.get(h)!;
        h.vertex = old.get(h.twin!)!.vertex;
        // A whole conic's half now walks it the other way (curve-sense plan).
        if (h.curveForward !== undefined) h.curveForward = !h.curveForward;
        if (was.next && was.prev) {
            h.next = was.prev;
            h.prev = was.next;
        }
        if (h.face) faces.add(h.face);
    }
    // A ring is of the half-edges leaving its vertex: those are the twins
    // of the ones that left it, in the other order round.
    for (const ringFans of fans) {
        for (const fan of ringFans) {
            const n = fan.length;
            for (let i = 0; i < n; i++) fan[i].twin!.rotationNext = fan[(i - 1 + n) % n].twin!;
        }
    }
    vertices.forEach((v, i) => { v.halfEdge = anchors[i].twin!; });

    for (const f of faces) {
        f.isSimpleCache = null;
        if (f.surface) f.surface = mirrorSurface(f.surface);
    }
    // Each trim mirrored once, on a copy assigned to the half-edges that
    // hold it (`EdgeCurveCopy.ts`).
    const rewrite = new CurveRewrite();
    const trims = new Set<EdgeCurve>();
    for (const h of halfEdges) {
        if (h.curve.type === 'surface-trim') {
            const c = rewrite.take(h) as WritableRecord<SurfaceTrim>;
            if (!trims.has(c)) {
                trims.add(c);
                mirrorTrim(c);
            }
        }
        if (h.paramTrim) h.paramTrim = reverseParamTrim(h.paramTrim);
    }
    rewrite.commit();
}

/**
 * Does `mesh` hold a wall whose two rails are both `surface-trim` rings
 * (an Offset bump's side), which {@link turnInsideOut} refuses: its rails
 * keep their names when it turns (`mirrorSurface`), and the lifts of the
 * trims it runs between, turned with their host, no longer bound it.
 * @internal
 */
export function hasWallBetweenTrims(mesh: HalfEdgeMesh): boolean {
    for (const f of mesh.faces.values()) {
        const s = f.surface;
        if ((s.kind === 'ruled' || s.kind === 'developable-bezier') && s.railA.curve.type === 'surface-trim' && s.railB.curve.type === 'surface-trim') return true;
    }
    return false;
}

/**
 * ADR-118 D2 step 4 — turn a closed mesh inside out where it stands (no
 * reflection): the same re-winding and `v → 1 − v` remap as
 * {@link rewindForMirror}, so every face's front is the other side of the
 * same point set. A difference keeps the subtrahend's pieces inside the
 * minuend this way round. A half-edge's `(u, v)` trim (`paramTrim`) is
 * reversed with it (the surface's domain is not remapped where a trim is
 * carried: only a `trimmed-patch` carries one, and its `reversed` flag
 * turns over instead).
 *
 * A `surface-trim` edge is reflected in `v` with its host, and its lift
 * off the host negated, as the host's front (`S_u × S_v`) turned with
 * `v`; a `host-patch` face's lift turns with its surface. Each traces the
 * same points as before.
 *
 * Refused, changing nothing, when the mesh is not closed (`'open'`), or
 * when it holds a wall between two trims ({@link hasWallBetweenTrims}:
 * `'surface-trim'`). Returns `null` when done.
 *
 * A detached wire ({@link isDetachedWire}: a line drawn on the solid,
 * corner to corner, ADR-108 K9 row 1) does not make it open: the wire
 * faces no way, so it stays as it is, and each vertex ring it is in is
 * written again in reverse order, as the faces' turning reverses the
 * rest of it. A wire with a loose end, or a loop at one vertex, is
 * refused (`'open'`): it is an outline an imprint did not finish, and
 * the faces it should have split are whole (ABC 62345: a box across a
 * strip 1e-8 thick left two such ends, and the cut kept the strip as
 * it was).
 * @internal
 */
export function turnInsideOut(mesh: HalfEdgeMesh): 'open' | 'surface-trim' | null {
    const wires: HalfEdge[] = [];
    for (const h of mesh.halfEdges.values()) {
        if (isDetachedWire(h) && h.vertex !== h.twin!.vertex) {
            // A wire with a loose end is an outline left unfinished (an imprint that did not close), not a line on the solid.
            if (h.rotationNext === h) return 'open';
            wires.push(h);
        } else if (h.face === null || !h.twin || h.twin.face === null) return 'open';
    }
    const faces = [...mesh.faces.values()];
    if (hasWallBetweenTrims(mesh)) return 'surface-trim';
    const rings = ringsThroughWires(mesh, wires);
    // Out of the rings while the faces turn, so no face's entry is read through a wire.
    for (const w of wires) removeFromRing(w);
    turnFacesOver(faces, mesh.halfEdges.values(), () => {
        for (const { v, ring } of rings) {
            // Each edge's member of the ring is the half leaving `v`: the other half of a face's edge now.
            const turned = ring.map((h) => (h.twin!.vertex === v ? h : h.twin!)).reverse();
            for (let i = 0; i < turned.length; i++) turned[i].rotationNext = turned[(i + 1) % turned.length];
        }
    });
    // Each host's `v` is reflected (`mirrorSurface`), so each trim drawn on one is too, once, on a copy (`EdgeCurveCopy.ts`):
    // the same points, and its lift off the host negated, as the host's front turned (a `host-patch`'s lift turns with its surface).
    const rewrite = new CurveRewrite();
    const trims = new Set<EdgeCurve>();
    for (const h of mesh.halfEdges.values()) {
        if (h.curve.type !== 'surface-trim') continue;
        const c = rewrite.take(h) as WritableRecord<SurfaceTrim>;
        if (!trims.has(c)) { trims.add(c); mirrorTrim(c); }
    }
    rewrite.commit();
    return null;
}

/**
 * Turn `faces` over, as {@link turnInsideOut} turns a whole mesh: every
 * loop walked the other way, each surface's front the other side of the
 * same points, and the `(u, v)` trim of each of `halfEdges` (theirs)
 * reversed. The faces must be a closed set (every half-edge's twin among
 * them; `reverseFaceWindingByComponent` throws otherwise, changing
 * nothing), with no `host-patch` face or `surface-trim` edge.
 * `afterWinding` runs between the loops' turning and the surfaces'.
 * @internal
 */
export function turnFacesOver(faces: readonly Face[], halfEdges: Iterable<HalfEdge>, afterWinding?: () => void): void {
    // A detached wire hanging off a corner of the faces (a line drawn
    // from a profile's corner out in its plane) is in that corner's ring
    // and in no loop: the ring is rewritten from the turned loops, which
    // do not name it, and its entry would still lead to a half-edge that
    // now leaves the other end (hunt bucket 7552245d59: a revolve that
    // sweeps inward turns its solid over). Each such ring is taken out
    // of the turn and written back turned, as `turnInsideOut` does.
    const rings = wireRingsAtCorners(faces);
    for (const { ring } of rings) for (const h of ring) if (isDetachedWire(h)) removeFromRing(h);
    try {
        reverseFaceWindingByComponent([...faces]);
    } catch (err) {
        // Nothing turned: the rings as they were.
        for (const { ring } of rings) writeFanOrder(ring.slice().reverse(), new Set(ring.filter(isDetachedWire)));
        throw err;
    }
    for (const { v, ring } of rings) {
        // Each edge's member of the ring is the half leaving `v`: the other
        // half of a face's edge now. The ring runs the other way round
        // (`writeFanOrder` takes the fan against the ring's own order).
        const turned = ring.map((h) => (h.twin!.vertex === v ? h : h.twin!));
        writeFanOrder(turned, new Set(turned.filter(isDetachedWire)));
    }
    afterWinding?.();
    for (const f of faces) {
        if (f.surface) f.surface = mirrorSurface(f.surface);
    }
    for (const h of halfEdges) {
        if (h.paramTrim) h.paramTrim = reverseParamTrim(h.paramTrim);
    }
}

/**
 * The ring at each corner of `faces` that holds a detached wire, read
 * before the faces turn (`v` the ring's vertex). A ring that does not
 * read is left out: the turn writes it from the loops as before.
 */
function wireRingsAtCorners(faces: readonly Face[]): { v: Vertex; ring: HalfEdge[] }[] {
    const out: { v: Vertex; ring: HalfEdge[] }[] = [];
    const seen = new Set<Vertex>();
    for (const f of faces) {
        for (const root of [f.outerLoop, ...f.innerLoops]) {
            let h = root;
            let steps = 0;
            while (h) {
                // `h` leaves `v`, the vertex its predecessor arrives at.
                const v = h.twin?.vertex;
                if (v && !seen.has(v)) {
                    seen.add(v);
                    let ring: HalfEdge[] | null = null;
                    try { ring = collectWholeVertexRing(v, 'turnFacesOver', h); } catch { ring = null; }
                    if (ring && ring.some(isDetachedWire)) out.push({ v, ring });
                }
                h = h.next;
                if (h === root || ++steps > 1_000_000) break;
            }
        }
    }
    return out;
}

/** Each vertex ring a detached wire is in, read before the faces turn (`v` the ring's vertex). */
function ringsThroughWires(mesh: HalfEdgeMesh, wires: readonly HalfEdge[]): { v: Vertex; ring: HalfEdge[] }[] {
    const seen = new Set<HalfEdge>();
    const out: { v: Vertex; ring: HalfEdge[] }[] = [];
    for (const w of wires) {
        if (seen.has(w)) continue;
        const v = w.twin!.vertex;
        const ring = collectVertexRing(v, mesh.loopWalkBound(), 'turnInsideOut', w);
        for (const h of ring) seen.add(h);
        out.push({ v, ring });
    }
    return out;
}

/**
 * Turn one face of a one-face sheet over: its loops reversed and its
 * surface's front turned by that kind's own convention, as
 * {@link turnInsideOut} turns every face of a closed mesh (`SelfUnion.ts`:
 * a piece that bounds the union from its front).
 * @internal
 */
export function turnFaceOver(mesh: HalfEdgeMesh, face: Face): void {
    mesh.reverseFaceWinding(face);
    if (face.surface) face.surface = mirrorSurface(face.surface);
    for (const h of mesh.halfEdges.values()) if (h.paramTrim) h.paramTrim = reverseParamTrim(h.paramTrim);
}
