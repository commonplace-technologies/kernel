/**
 * ADR-026 4c-X — drill a piece of a split circle (a lens or a crescent of
 * crossing circles on a curved wall) straight through the wall, as a whole
 * circle is drilled (`DevelopedDiscThroughCut`).
 *
 * A whole disc is healed out of its wall before the cutter goes in, so no
 * cutter wall runs along an edge the wall already has. A piece cannot be
 * healed alone: its edges are shared with the pieces beside it, and a
 * cutter laid exactly along them meets the wall at its crossing vertices
 * where the Boolean has no isolated root. So the whole arrangement of
 * circles the piece belongs to is healed, the piece's outline is drilled
 * through the plain wall, and every edge of the arrangement that is not
 * on the piece is drawn back on the drilled wall (`Imprint.imprint`, the
 * decal rule): the stretches that ran to the piece's corners end on the
 * corners of the tunnel's mouth.
 *
 * The drill is straight along the reverse of the wall's front at a point
 * well inside the piece; the cutter is the piece's outline projected along
 * it onto a plane clear of the wall, as smooth curves (each stretch its
 * own least-squares Bezier runs, `DiscCutterOutline.smoothPiecewiseOutline`),
 * so its seams run through the piece's corners and the tunnel's walls come
 * back on their surfaces. The graph condition is the disc's: the wall may
 * turn at most 80° across the piece.
 *
 * Reached from the Offset tool's drill on a rail wall
 * (`bsp/TrimmedRailDrill.drillDiscOnTrimmedRail`), which carves with the
 * BSP Boolean re-fitted; this module imports the imprint, which the
 * developed-arc chunk's registration cannot.
 *
 * Refused, typed, the document untouched: a raised or recessed piece, a
 * piece with circles drawn inside it, an arrangement joined to anything
 * but its own circles and the wall (a raised circle, a window, the wall's
 * outline), and anything the disc's drill refuses.
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { bindSurfaceTrimHost, isIntrinsicCircleTrim, type IntrinsicCircleTrim } from './EdgeCurve';
import { DevelopedTrimRejection, developedArcImplOrNull } from './DevelopedArcCore';
import { smoothPiecewiseOutline } from './DiscCutterOutline';
import { circlePieceOf, pieceDrillFrame, type CirclePiece } from './CirclePieceBump';
import { measureDrillDepth, type DiscThroughCutResult, type PrismCarve } from './DevelopedDiscThroughCut';
import { computeEulerPoincareCounts, validateMesh } from './MeshValidator';
import { GRAPH_CONDITION_COS, graphConditionTurnDegrees } from './StraightDrill';
import { deviationOfSurface } from './RenderDeviation';
import { railHostOf } from './RailHostView';
import { imprint } from './Imprint';
import { TOLERANCES } from '../math/KernelTolerances';
import type { WritableRecord } from '../math/Writable';

const refuse = (reason: string) => new DevelopedTrimRejection('through-cut-unsupported', reason);

function impl() {
    const i = developedArcImplOrNull();
    if (!i) throw refuse('The curved-wall tools are still loading. Try again in a moment.');
    return i;
}

/** The circles the piece belongs to: the patches on its wall reached across their shared edges. */
function arrangementOf(mesh: HalfEdgeMesh, p: CirclePiece): Face[] {
    const wall = p.meshHost;
    const faces = new Set<Face>([p.face]);
    const todo = [p.face];
    while (todo.length > 0) {
        const f = todo.pop()!;
        for (const root of [f.outerLoop, ...f.innerLoops]) {
            if (!root) continue;
            for (const h of mesh.getFaceHalfEdges(f, f.outerLoop === root ? 'outer' : f.innerLoops.indexOf(root))) {
                const g = h.twin?.face;
                if (!g || g === wall || faces.has(g)) continue;
                if (g.surface.kind !== 'host-patch' || g.surface.hostFaceId !== wall.id || g.surface.offset !== 0) {
                    throw refuse('That piece of a circle is joined to other geometry, so it cannot be drilled yet.');
                }
                faces.add(g);
                todo.push(g);
            }
        }
    }
    return [...faces];
}

/** A stretch's own ends (curve parameter 0 and 1) and whether `h` walks it forward. */
function stretchEnds(h: HalfEdge, host: Face): { start: Vector3; end: Vector3 } {
    const trim = h.curve as IntrinsicCircleTrim;
    const [a, b] = impl().developedArcPoints(trim, host, [0, 1]);
    const o = h.twin!.vertex.position, d = h.vertex.position;
    return a.distanceToSquared(o) + b.distanceToSquared(d) <= a.distanceToSquared(d) + b.distanceToSquared(o)
        ? { start: o.clone(), end: d.clone() }
        : { start: d.clone(), end: o.clone() };
}

/**
 * Heal the arrangement `faces` out of `wall`: delete the faces, their
 * edges and their vertices and fill the holes they sat in. The solid is
 * unchanged; the wall is plain where they were.
 */
function healArrangement(mesh: HalfEdgeMesh, wall: Face, faces: readonly Face[]): void {
    const halfEdges = new Set<HalfEdge>();
    for (const f of faces) {
        for (let li = -1; li < f.innerLoops.length; li++) {
            for (const h of mesh.getFaceHalfEdges(f, li < 0 ? 'outer' : li)) {
                halfEdges.add(h);
                if (h.twin) halfEdges.add(h.twin);
            }
        }
    }
    const holes: number[] = [];
    for (let li = 0; li < wall.innerLoops.length; li++) {
        const loop = mesh.getFaceHalfEdges(wall, li);
        const n = loop.filter((h) => halfEdges.has(h)).length;
        if (n === 0) continue;
        if (n !== loop.length) throw refuse('That piece of a circle is joined to other geometry, so it cannot be drilled yet.');
        holes.push(li);
    }
    for (const h of halfEdges) {
        if (h.face && h.face !== wall && !faces.includes(h.face)) throw refuse('That piece of a circle is joined to other geometry, so it cannot be drilled yet.');
        if (h.face === wall && !holes.some((li) => mesh.getFaceHalfEdges(wall, li).includes(h))) {
            throw refuse('That circle reaches the edge of its wall, so a piece of it cannot be drilled yet.');
        }
    }
    const vertices = new Set<Vertex>();
    for (const h of halfEdges) vertices.add(h.vertex);
    for (const h of mesh.halfEdges.values()) {
        if (!halfEdges.has(h) && vertices.has(h.vertex)) throw refuse('That piece of a circle is joined to other geometry, so it cannot be drilled yet.');
    }
    for (const li of holes.sort((a, b) => b - a)) mesh.fillHole(wall, li);
    for (const f of faces) {
        mesh.faces.delete(f.id);
        mesh.spatialIndex.remove(f.id);
    }
    for (const h of halfEdges) {
        mesh.halfEdges.delete(h.id);
        mesh.spatialIndex.remove(h.id);
    }
    for (const v of vertices) {
        mesh.vertices.delete(v.id);
        mesh.spatialIndex.remove(v.id);
    }
}

/** The loop of `p` cut where it turns from one circle to another: runs of loop indices, each on one circle. */
function circleRuns(p: CirclePiece): number[][] {
    const key = (k: number) => {
        const t = p.loop[k].curve as IntrinsicCircleTrim;
        return `${t.uvCurve.type}|${t.uvCurve.center[0]}|${t.uvCurve.center[1]}|${t.uvCurve.radius}`;
    };
    const n = p.loop.length;
    // Start at a corner (a change of circle), so no run wraps round the start.
    let start = 0;
    while (start < n && key(start) === key((start + n - 1) % n)) start++;
    if (start === n) return [Array.from({ length: n }, (_, k) => k)];
    const runs: number[][] = [];
    for (let m = 0; m < n; m++) {
        const k = (start + m) % n;
        if (m === 0 || key(k) !== key((k + n - 1) % n)) runs.push([]);
        runs[runs.length - 1].push(k);
    }
    return runs;
}

/** Twice the signed area of the closed polygon `pts` about `n`. */
function newellAlong(pts: readonly Vector3[], n: Vector3): number {
    const w = new Vector3();
    for (let k = 0; k < pts.length; k++) {
        const p = pts[k], q = pts[(k + 1) % pts.length];
        w.x += (p.y - q.y) * (p.z + q.z);
        w.y += (p.z - q.z) * (p.x + q.x);
        w.z += (p.x - q.x) * (p.y + q.y);
    }
    return w.dot(n);
}

/** The `u` shifts the drilled wall's parameters may differ from the old wall's by (its seam moved), likeliest first. */
function seamShifts(before: Face, after: Face): number[] {
    const a = before.surface, b = after.surface;
    const out = [0];
    if (!('railA' in a) || !('railA' in b)) return out;
    const ca = (a.railA as HalfEdge).curve, cb = (b.railA as HalfEdge).curve;
    const closed = (a.railA as HalfEdge).twin?.vertex === (a.railA as HalfEdge).vertex;
    if (closed && ca?.type === 'arc' && cb?.type === 'arc' && ca.sweepAngle === cb.sweepAngle) {
        out.unshift((cb.startAngle - ca.startAngle) / ca.sweepAngle, (ca.startAngle - cb.startAngle) / ca.sweepAngle);
    }
    return out;
}

/**
 * Draw `redo` (stretches of the arrangement, by value, with their ends)
 * back on the drilled wall: rebound to the face now on the old wall's
 * surface, every one laid from end to end.
 */
function redraw(mesh: HalfEdgeMesh, oldHost: Face, redo: ReadonlyArray<{ trim: IntrinsicCircleTrim; start: Vector3; end: Vector3 }>, tol: number): void {
    if (redo.length === 0) return;
    const i = impl();
    for (const f of mesh.faces.values()) {
        if (f.surface.kind === 'host-patch') continue;
        const host = railHostOf(f);
        if (!host) continue;
        const rail = (host.surface as { railA: HalfEdge }).railA;
        const closed = rail.twin?.vertex === rail.vertex;
        for (const du of seamShifts(oldHost, host)) {
            const trims = redo.map((r) => {
                const t = JSON.parse(JSON.stringify(r.trim)) as WritableRecord<IntrinsicCircleTrim>;
                t.hostFaceId = f.id;
                const c = t.uvCurve.center;
                // (On a closed band the center's `u` is canonical, in [0, 1): validator rule 15(f).)
                const u = closed ? c[0] - du - Math.floor(c[0] - du) : c[0] - du;
                t.uvCurve = { ...t.uvCurve, center: [u, c[1]] } as typeof t.uvCurve;
                bindSurfaceTrimHost(t, f);
                return t;
            });
            const fits = trims.every((t, k) => {
                const [a, b] = i.developedArcPoints(t, host, [0, 1]);
                return a.distanceTo(redo[k].start) <= tol && b.distanceTo(redo[k].end) <= tol;
            });
            if (!fits) continue;
            const res = imprint(mesh, trims.map((t, k) => ({ curve: t, start: redo[k].start.clone(), end: redo[k].end.clone() })), [f], { decal: true });
            if (res.faces.some((x) => x.skipped.length > 0)) throw refuse('The circles beside that piece could not be drawn again round the hole.');
            return;
        }
    }
    throw refuse('The circles beside that piece could not be drawn again on the drilled wall.');
}

/**
 * Drill the piece of a split circle `face` straight through the wall it
 * lies on. See the module header.
 *
 * @throws {DevelopedTrimRejection} `decal-too-wide-for-straight-cut`,
 *   `through-cut-unsupported`. The document is untouched.
 * @internal
 */
export function throughCutCirclePiece(mesh: HalfEdgeMesh, face: Face, carve: PrismCarve): DiscThroughCutResult {
    const p = circlePieceOf(face, mesh);
    if (!p) throw refuse('That face is not a piece of a circle drawn on a curved wall.');
    if (p.offset !== 0) throw refuse('A raised or recessed piece of a circle cannot be drilled yet. Push it back to its wall first.');
    if (p.holes.length > 0) throw refuse('A piece of a circle with circles drawn inside it cannot be drilled yet.');
    const frame = pieceDrillFrame(p);
    if (!frame) throw refuse('This piece of a circle could not be measured on its wall.');
    const { front } = frame;
    let worst = 1;
    for (const [u, v] of frame.uvs) {
        const n = frame.normalAt(u, v);
        if (n.lengthSq() > 0) worst = Math.min(worst, n.dot(front));
    }
    if (worst < GRAPH_CONDITION_COS) {
        throw new DevelopedTrimRejection(
            'decal-too-wide-for-straight-cut',
            `That piece of a circle wraps too far round the wall to drill straight through (the wall turns ${graphConditionTurnDegrees(worst).toFixed(0)}° across it; at most 80°).`,
        );
    }
    const axis = front.clone().negate();
    const radius = Math.max(...p.loop.map((h) => (h.curve as IntrinsicCircleTrim).uvCurve.radius));
    let scale = radius;
    for (const q of frame.samples) scale = Math.max(scale, q.length());
    const wallDeviation = deviationOfSurface(p.host);
    const margin = Math.max(0.05 * radius, 4 * wallDeviation);
    const plane = Math.max(...frame.samples.map((q) => q.dot(front))) + margin;
    const onPlane = (q: Vector3) => q.addScaledVector(front, plane - q.dot(front));

    // The outline: each run of one circle in the loop's order (a ring's own
    // vertex on it is no corner), projected onto the plane.
    const i = impl();
    const stretches = circleRuns(p).map((run) => {
        const sweeps = run.map((k) => Math.abs((p.loop[k].curve as IntrinsicCircleTrim).uvCurve.sweepAngle));
        const total = sweeps.reduce((a, b) => a + b, 0);
        return {
            segments: Math.max(2, Math.ceil(total / (Math.PI / 2))),
            at: (ts: readonly number[]) => ts.map((t) => {
                let s = t * total, j = 0;
                while (j < run.length - 1 && s > sweeps[j]) { s -= sweeps[j]; j++; }
                const k = run[j];
                const local = Math.min(1, Math.max(0, s / sweeps[j]));
                return onPlane(i.developedArcPoints(p.loop[k].curve as IntrinsicCircleTrim, p.host, [p.forward[k] ? local : 1 - local])[0]);
            }),
        };
    });
    const dense = stretches.flatMap((s) => s.at(Array.from({ length: 16 }, (_, k) => k / 16)));
    const ring = frame.uvs.map(([u, v]) => i.hostSurface(p.host)!.surfaceAt(u, v));
    const starts = [...ring.map((q) => onPlane(q.clone())), onPlane(frame.origin.clone())];
    const expected = [...ring, frame.origin].map((q) => plane - q.dot(front));

    // What goes back: every edge of the arrangement not on the piece.
    const arrangement = arrangementOf(mesh, p);
    const onPiece = new Set<HalfEdge>(p.loop.flatMap((h) => [h, h.twin!]));
    const redo: Array<{ trim: IntrinsicCircleTrim; start: Vector3; end: Vector3 }> = [];
    const seen = new Set<HalfEdge>();
    for (const f of arrangement) {
        for (let li = -1; li < f.innerLoops.length; li++) {
            for (const h of mesh.getFaceHalfEdges(f, li < 0 ? 'outer' : li)) {
                if (onPiece.has(h) || seen.has(h)) continue;
                seen.add(h);
                if (h.twin) seen.add(h.twin);
                if (!isIntrinsicCircleTrim(h.curve) || (h.curve.offset ?? 0) !== 0) {
                    throw refuse('That piece of a circle is joined to other geometry, so it cannot be drilled yet.');
                }
                redo.push({ trim: JSON.parse(JSON.stringify(h.curve)) as IntrinsicCircleTrim, ...stretchEnds(h, p.host) });
            }
        }
    }

    const oldHost = p.host;
    const before = mesh.toJSON();
    const restore = () => mesh.fromJSON(before);
    const counts = computeEulerPoincareCounts(mesh);
    const wasClean = validateMesh(mesh, '+1', { expectClosed: true }).length === 0;
    try {
        healArrangement(mesh, p.meshHost, arrangement);
        const drill = measureDrillDepth(mesh, starts, expected, axis, scale, margin, wallDeviation);
        const outline = smoothPiecewiseOutline(stretches, radius);
        const corners = outline?.corners ?? dense;
        // The prism is swept against its corners' winding; the corners must wind as the outline does.
        const along = newellAlong(dense, front);
        if (Math.sign(newellAlong(corners, front)) !== Math.sign(along)) throw refuse('That piece of a circle is too thin to drill.');
        const signedDepth = along > 0 ? -drill.depth : drill.depth;
        let carved: boolean;
        try {
            carved = carve(mesh, corners, signedDepth, outline?.curves);
        } catch (err) {
            throw refuse('That piece of a circle could not be drilled through the wall. ' + (err instanceof Error ? err.message : String(err)));
        }
        if (!carved) {
            restore();
            return { carved: false, axis, ring, corners, curves: outline?.curves, depth: drill.depth };
        }
        const after = computeEulerPoincareCounts(mesh);
        const tunnel = after.C === counts.C && after.G === counts.G + 1;
        const cavity = after.C === counts.C - 1 && after.G === counts.G;
        if (!(tunnel || cavity)) throw refuse(`That piece of a circle could not be drilled cleanly (C ${counts.C} → ${after.C}, G ${counts.G} → ${after.G}).`);
        redraw(mesh, oldHost, redo, 64 * TOLERANCES.railSurfaceIncidenceRel * scale);
        const errors = wasClean ? validateMesh(mesh, '+1', { expectClosed: true }) : [];
        if (errors.length > 0) throw refuse(`That piece of a circle could not be drilled cleanly (${errors[0]}).`);
        return { carved: true, axis, ring, corners, curves: outline?.curves, depth: drill.depth };
    } catch (err) {
        restore();
        throw err;
    }
}
