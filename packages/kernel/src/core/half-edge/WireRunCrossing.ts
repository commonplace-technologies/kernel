/**
 * Whether the lines a split would take into a flat face's new outline
 * cross that outline. `makeFaceEdge` splits a face along a chord to the
 * tip of a run of loose lines drawn into the face; the run becomes part of
 * the new loops. A run that leaves the face across its edge, with no
 * vertex where it crosses, then makes a loop that crosses itself
 * (validator rule 8g; fuzz hunt bucket 2f372b6604: a line from an
 * octagon's corner bent out past the octagon's far side and back to its
 * middle, then a chord from another corner to that middle).
 */
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import type { Vector3 } from '../math/linear';
import { flatPlane, segmentCrossesFlatFaceLoop } from './HoleBridge';
import { LOOP_BOX_PAD_REL } from '../math/tolerances/halfEdge';
import { collectVertexRing } from './VertexRing';
import { sampleHalfEdgeUniform } from './EdgeTessellation';
import { TOLERANCES } from '../math/KernelTolerances';
import { looseVertexOnStraightSide } from './FlatFaceChord';
import { pointInFaceTrimmedTriState } from './PointLocation';

/** Does the line from `v` (on a side of `face`) to `next` have its middle outside `face`? */
function leavesFaceFrom(mesh: HalfEdgeMesh, face: Face, v: Vertex, next: Vertex): boolean {
    const mid = v.position.clone().add(next.position).multiplyScalar(0.5);
    return pointInFaceTrimmedTriState(mesh, mid, face) === 'outside';
}

/**
 * Do the segments `a b` and `c d` cross each other, each strictly between
 * its ends by more than `band`, read in the plane of `normal`? Segments
 * that meet at an end do not.
 */
function segmentsCross(a: Vector3, b: Vector3, c: Vector3, d: Vector3, normal: Vector3, band: number): boolean {
    // Signed distance of `x` from the line `p q`, in the plane.
    const side = (p: Vector3, q: Vector3, x: Vector3): number => {
        const dir = q.clone().sub(p);
        const len = dir.length();
        return len > 0 ? dir.cross(x.clone().sub(p)).dot(normal) / len : 0;
    };
    const sc = side(a, b, c), sd = side(a, b, d), sa = side(c, d, a), sb = side(c, d, b);
    return Math.min(Math.abs(sc), Math.abs(sd), Math.abs(sa), Math.abs(sb)) > band
        && Math.sign(sc) !== Math.sign(sd) && Math.sign(sa) !== Math.sign(sb);
}

/** Points along a loose line read for crossings: a curved one is sampled. */
const CROSSING_SAMPLES = 17;

/** The loose line `h` as a polyline: its ends, or samples along a curve. */
function polylineOf(mesh: HalfEdgeMesh, h: HalfEdge): Vector3[] {
    return !h.curve || h.curve.type === 'line'
        ? [h.twin!.vertex.position, h.vertex.position]
        : sampleHalfEdgeUniform(h, CROSSING_SAMPLES, mesh);
}

/** Do the polylines `p` and `q` cross each other (see {@link segmentsCross})? */
function polylinesCross(p: readonly Vector3[], q: readonly Vector3[], normal: Vector3, band: number): boolean {
    for (let i = 0; i + 1 < p.length; i++) {
        for (let j = 0; j + 1 < q.length; j++) {
            if (segmentsCross(p[i], p[i + 1], q[j], q[j + 1], normal, band)) return true;
        }
    }
    return false;
}

/** The loose lines (no face on either side) out of `v`. */
function looseLinesFrom(mesh: HalfEdgeMesh, v: Vertex): HalfEdge[] {
    if (!v.halfEdge) return [];
    return collectVertexRing(v, mesh.loopWalkBound(), 'wireRunCrossesFlatFaceLoop')
        .filter((h) => !h.face && !h.twin?.face);
}

/** Samples along a loose line, to read whether it leaves the plane. */
const OFF_PLANE_SAMPLES = 9;

/**
 * Does a loose line joined, through loose lines, to an end of the chord
 * `v1 → v2` that is not on `face`'s loops cross a loop of the flat face
 * `face` ({@link segmentCrossesFlatFaceLoop}, line by line), or leave its
 * plane? The lines are followed through every fork (fuzz hunt bucket
 * eadf787efa: a line and a Bézier from each end, one of them out across
 * the face's side, closed into a loop by the chord); a vertex of the
 * face's loops ends a branch. A line that leaves the plane (that Bézier,
 * bulging out of it) would bend the flat face the split makes. `false`
 * for a face that is not flat.
 * @internal
 */
export function wireRunCrossesFlatFaceLoop(mesh: HalfEdgeMesh, face: Face, v1: Vertex, v2: Vertex): boolean {
    const plane = flatPlane(mesh, face);
    if (!plane) return false;
    const band = TOLERANCES.facePlanarity * plane.extent;
    const offPlane = (h: HalfEdge): boolean => sampleHalfEdgeUniform(h, OFF_PLANE_SAMPLES, mesh)
        .some((q) => Math.abs(q.clone().sub(plane.origin).dot(plane.normal)) > band);
    const onLoops = new Set(mesh.getFaceVertices(face, 'all'));
    const other = (v: Vertex): Vertex | null => (v === v1 ? v2 : v === v2 ? v1 : null);
    // The run of loose lines from each end through vertices with exactly
    // two (fuzz hunt bucket 2f372b6604), to a vertex of the loops, a tip
    // or a fork.
    // The runs' lines, both ends', read below for crossing each other.
    const runs: HalfEdge[] = [];
    for (const end of [v1, v2]) {
        let prev: Vertex | null = null;
        let v = end;
        const walked = new Set<Vertex>();
        while (!onLoops.has(v) && !walked.has(v)) {
            walked.add(v);
            const next = looseLinesFrom(mesh, v).map((h) => h.vertex).filter((w) => w !== prev && w !== other(v));
            // A corner of the run lying on a side of the face, where the
            // face has no corner, the run going on from it along one line
            // back into the face (fuzz hunt bucket 8abc9a9576: a line from
            // a box side's corner to a point on its bottom edge and back
            // into the side): the split's loops would touch there. A run
            // that goes on out of the face, or forks there, is not refused
            // here (a rectangle drawn across a triangle's side, where lines
            // of sheets stacked in the plane run along that side: release
            // trial drawing 14978).
            if (v !== end && next.length === 1 && looseVertexOnStraightSide(mesh, face, v) && !leavesFaceFrom(mesh, face, v, next[0])) return true;
            if (next.length !== 1) break;
            if (segmentCrossesFlatFaceLoop(mesh, face, v, next[0])) return true;
            const line = looseLinesFrom(mesh, v).find((h) => h.vertex === next[0]);
            if (line) runs.push(line);
            prev = v;
            v = next[0];
        }
    }
    // Past a fork: the loose lines the split's new loops can take, those
    // on a way from one end of the chord to the other that the chord
    // closes (the face's loops count as one place: a way may run along
    // them). Those are the lines in the chord's biconnected block. Not a
    // branch to a tip (a post drawn on the face, a line out to a drawing
    // beside it: dxf corpus, librecad kinetics/kin45), nor a loop of lines
    // that leaves one end and comes back to it. One of them that crosses
    // the outline or leaves the plane refuses the chord.
    const seen = new Set<Vertex>();
    const taken = new Set<HalfEdge>();
    const lines: HalfEdge[] = [];
    const queue = [v1, v2].filter((v) => !onLoops.has(v));
    while (queue.length > 0) {
        const v = queue.pop()!;
        if (seen.has(v)) continue;
        seen.add(v);
        for (const h of looseLinesFrom(mesh, v)) {
            const w = h.vertex;
            if (w === other(v) || taken.has(h) || (h.twin && taken.has(h.twin))) continue;
            taken.add(h);
            lines.push(h);
            if (!onLoops.has(w) && !seen.has(w)) queue.push(w);
        }
    }
    const kept = chordBlock(lines, v1, v2, onLoops);
    // Two of the lines the split takes crossing each other, with no vertex
    // there: the new loop crosses itself (fuzz hunt bucket 2f372b6604,
    // fifth cause: lines from two corners of a triangle crossing inside
    // it, the chord joining their tips; bucket bee3d54d57: a Bézier wire
    // bowing across a line from its end to a corner).
    const paths = [...runs, ...kept].map((h) => polylineOf(mesh, h));
    const pad = LOOP_BOX_PAD_REL * plane.extent;
    for (let i = 0; i < paths.length; i++) {
        for (let j = i + 1; j < paths.length; j++) {
            if (polylinesCross(paths[i], paths[j], plane.normal, pad)) return true;
        }
    }
    // A chord that itself leaves the plane splits nothing there (it is
    // drawn as a line: filled-area drawing 1129): only a chord in
    // the plane is refused for a line that leaves it.
    const inPlane = (v: Vertex): boolean => Math.abs(v.position.clone().sub(plane.origin).dot(plane.normal)) <= band;
    const chordInPlane = inPlane(v1) && inPlane(v2);
    return kept.some((h) => segmentCrossesFlatFaceLoop(mesh, face, h.twin!.vertex, h.vertex) || (chordInPlane && offPlane(h)));
}

/**
 * Does the chord `v1 → v2` of the flat face `face` cross a straight loose
 * line lying in the face, or pass through one's vertex, between its own
 * ends? The loose lines read are those joined, through loose lines, to the
 * chord's ends or to the face's loops: the lines a split along the chord
 * would take into its new loops or leave in one of its faces. A line the
 * chord crosses with no vertex there then makes a loop that crosses
 * itself, or a loose line that leaves its face across the chord (validator
 * rule 8g; fuzz hunt bucket 2f372b6604: a chord across an octagon through
 * the end of a line drawn into it and across another). Read in the face's
 * plane with the band rule 8g reads its outline with. `false` for a face
 * that is not flat; a curved loose line is not read.
 * @internal
 */
export function chordMeetsLooseLines(mesh: HalfEdgeMesh, face: Face, v1: Vertex, v2: Vertex): boolean {
    const plane = flatPlane(mesh, face);
    if (!plane) return false;
    const band = LOOP_BOX_PAD_REL * plane.extent;
    const a = v1.position;
    const dir = v2.position.clone().sub(a);
    const len = dir.length();
    if (!(len > 2 * band)) return false;
    dir.multiplyScalar(1 / len);
    const across = plane.normal.clone().cross(dir);
    const side = (q: Vector3): number => q.clone().sub(a).dot(across);
    const along = (q: Vector3): number => q.clone().sub(a).dot(dir);
    const offPlane = (q: Vector3): boolean => Math.abs(q.clone().sub(plane.origin).dot(plane.normal)) > band;
    // Strictly inside the chord, clear of both its ends.
    const inside = (t: number): boolean => t > band && t < len - band;
    const seen = new Set<Vertex>();
    const queue: Vertex[] = [v1, v2, ...mesh.getFaceVertices(face, 'all')];
    const read = new Set<HalfEdge>();
    while (queue.length > 0) {
        const v = queue.pop()!;
        if (seen.has(v) || !v.halfEdge) continue;
        seen.add(v);
        for (const h of collectVertexRing(v, mesh.loopWalkBound(), 'chordMeetsLooseLines')) {
            if (h.face || h.twin?.face || read.has(h) || (h.twin && read.has(h.twin))) continue;
            read.add(h);
            const w = h.vertex;
            queue.push(w);
            if (h.curve && h.curve.type !== 'line') continue;
            const p = v.position;
            const q = w.position;
            if (offPlane(p) || offPlane(q)) continue;
            // A vertex of the line on the chord (not one of its ends).
            for (const [x, at] of [[v, p], [w, q]] as const) {
                if (x !== v1 && x !== v2 && Math.abs(side(at)) <= band && inside(along(at))) return true;
            }
            const sp = side(p);
            const sq = side(q);
            if (Math.abs(sp) <= band || Math.abs(sq) <= band || Math.sign(sp) === Math.sign(sq)) continue;
            if (inside(along(p) + (along(q) - along(p)) * (sp / (sp - sq)))) return true;
        }
    }
    return false;
}

/** A place of {@link chordBlock}'s graph: a vertex, or the face's loops as one. */
type Place = Vertex | 'loops';

/**
 * The lines of `lines` that lie on a cycle through the chord `v1 → v2`:
 * those in the chord's block of the graph of `lines` and the chord, every
 * vertex of `onLoops` read as one place (Hopcroft–Tarjan biconnected
 * components, by depth-first search with an edge stack).
 */
function chordBlock(lines: readonly HalfEdge[], v1: Vertex, v2: Vertex, onLoops: ReadonlySet<Vertex>): HalfEdge[] {
    const place = (v: Vertex): Place => (onLoops.has(v) ? 'loops' : v);
    const a = place(v1), b = place(v2);
    if (a === b) return [];
    interface Arc { to: Place; line: HalfEdge | null; id: number }
    const adj = new Map<Place, Arc[]>();
    const link = (p: Place, q: Place, line: HalfEdge | null, id: number): void => {
        if (p === q) return;
        for (const [x, y] of [[p, q], [q, p]] as const) {
            const list = adj.get(x);
            if (list) list.push({ to: y, line, id }); else adj.set(x, [{ to: y, line, id }]);
        }
    };
    link(a, b, null, 0);
    lines.forEach((h, i) => link(place(h.twin!.vertex), place(h.vertex), h, i + 1));
    const depth = new Map<Place, number>(), low = new Map<Place, number>();
    const stack: Arc[] = [];
    let block: HalfEdge[] = [];
    // Iterative depth-first search from the chord's end.
    const frames: Array<{ at: Place; via: number; next: number }> = [{ at: a, via: -1, next: 0 }];
    depth.set(a, 0); low.set(a, 0);
    while (frames.length > 0) {
        const f = frames[frames.length - 1];
        const arcs = adj.get(f.at) ?? [];
        if (f.next < arcs.length) {
            const arc = arcs[f.next++];
            if (arc.id === f.via) continue;
            const d = depth.get(arc.to);
            if (d === undefined) {
                stack.push(arc);
                depth.set(arc.to, depth.get(f.at)! + 1); low.set(arc.to, depth.get(f.at)! + 1);
                frames.push({ at: arc.to, via: arc.id, next: 0 });
            } else if (d < depth.get(f.at)!) {
                stack.push(arc);
                low.set(f.at, Math.min(low.get(f.at)!, d));
            }
            continue;
        }
        frames.pop();
        const parent = frames[frames.length - 1];
        if (!parent) break;
        low.set(parent.at, Math.min(low.get(parent.at)!, low.get(f.at)!));
        if (low.get(f.at)! >= depth.get(parent.at)!) {
            // A block closes at `parent.at`: its arcs are on the stack down to the one into `f.at`.
            const arcs: Arc[] = [];
            for (;;) {
                const top = stack.pop()!;
                arcs.push(top);
                if (top.id === f.via) break;
            }
            if (arcs.some((x) => x.id === 0)) block = arcs.flatMap((x) => (x.line ? [x.line] : []));
        }
    }
    return block;
}

