/**
 * The geometry of a face against its hinge line, for the hinge turn
 * (`HingeTurn.ts`): where its outline crosses the line, its cut along
 * it, how many stretches of the line it meets, and whether a part
 * turned stays inside the solid it is a face of.
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { sampleHalfEdgeAtParameters } from './EdgeTessellation';
import { shellClassifier } from './ExactSolidClassify';

/**
 * A line: a point on it and its direction.
 * @internal
 */
export type Axis = { origin: Vector3; direction: Vector3 };

/**
 * Distance from `p` to the line through `origin` along unit `dir`.
 * @internal
 */
export function offAxis(p: Vector3, origin: Vector3, dir: Vector3): number {
    const d = p.clone().sub(origin);
    return d.addScaledVector(dir, -d.dot(dir)).length();
}

/**
 * The points of a loop, read along its curves.
 * @internal
 */
export function loopSamples(start: HalfEdge): Vector3[] {
    const out: Vector3[] = [];
    let h = start;
    let guard = 0;
    do {
        out.push(...sampleHalfEdgeAtParameters(h, [0, 0.25, 0.5, 0.75]));
        h = h.next!;
    } while (h !== start && ++guard < 1e6);
    return out;
}

/**
 * Does the outline through `start` (of a face in the plane with normal
 * `n`) lie on both sides of the axis line, past `tol`? A face whose hinge
 * edge runs between two corners of a reflex outline, with outline beyond
 * the hinge's line, would turn one part out of the solid and the other
 * into it: the wedge would have no single start cap on the face.
 * @internal
 */
export function reachesPastHinge(start: HalfEdge, axis: Axis, n: Vector3, tol: number): boolean {
    const side = new Vector3().crossVectors(n, axis.direction).normalize();
    let above = false;
    let below = false;
    for (const p of loopSamples(start)) {
        const s = p.clone().sub(axis.origin).dot(side);
        if (s > tol) above = true;
        else if (s < -tol) below = true;
    }
    return above && below;
}

/**
 * Which way across the axis line (along `n × dir`, +1 or −1) the face
 * lies beside its hinge edge `h`: a face's loop runs counterclockwise
 * about its normal, so the face is on the left of each of its edges.
 * @internal
 */
export function hingeSide(h: HalfEdge, n: Vector3, dir: Vector3): number {
    const [a, b] = sampleHalfEdgeAtParameters(h, [0, 1]);
    const inward = new Vector3().crossVectors(n, b.clone().sub(a));
    return inward.dot(new Vector3().crossVectors(n, dir)) >= 0 ? 1 : -1;
}

/** Points across a face, a side of its box: a grid laid on it, those inside it kept. */
const FACE_GRID = 10;

/**
 * Would `part` (a face of a solid, in the plane across `t` and along
 * `dir`), turned round `axis` through `sweep`, come out of its solid,
 * through another of its faces? Its outline's samples and a grid across
 * it, turned, are classified against the solid it is a face of: one
 * outside, and it would. (A point the classifier cannot place is taken
 * to be in: the Boolean decides there.)
 * @internal
 */
export function leavesSolid(mesh: HalfEdgeMesh, part: Face, axis: Axis, sweep: number, t: Vector3, dir: Vector3): boolean {
    const outline = part.outerLoop ? loopSamples(part.outerLoop) : [];
    const at = (p: Vector3) => [p.clone().sub(axis.origin).dot(t), p.clone().sub(axis.origin).dot(dir)];
    const box = outline.map(at);
    const lo = [Math.min(...box.map((q) => q[0])), Math.min(...box.map((q) => q[1]))];
    const hi = [Math.max(...box.map((q) => q[0])), Math.max(...box.map((q) => q[1]))];
    const grid: Vector3[] = [];
    for (let i = 0; i < FACE_GRID; i++) {
        for (let j = 0; j < FACE_GRID; j++) {
            const u = lo[0] + ((i + 0.5) / FACE_GRID) * (hi[0] - lo[0]);
            const v = lo[1] + ((j + 0.5) / FACE_GRID) * (hi[1] - lo[1]);
            const p = axis.origin.clone().addScaledVector(t, u).addScaledVector(dir, v);
            if (insideFace(mesh, part, p, t, dir)) grid.push(p);
        }
    }
    const inSolid = shellClassifier(mesh, { faces: shellFaces(mesh, part) });
    const turn = (p: Vector3) => p.clone().sub(axis.origin).applyAxisAngle(dir, sweep).add(axis.origin);
    return [...outline, ...grid].some((p) => {
        const c = inSolid(turn(p));
        return c.kind === 'classified' && c.side === 'out';
    });
}

/**
 * The faces of the shell `face` is on: joined to it through edges.
 * @internal
 */
export function shellFaces(mesh: HalfEdgeMesh, face: Face): Face[] {
    const seen = new Set<Face>([face]);
    const queue = [face];
    while (queue.length > 0) {
        const f = queue.pop()!;
        for (const loop of [f.outerLoop, ...f.innerLoops]) {
            if (!loop) continue;
            for (const h of loopOf(loop, mesh.halfEdges.size)) {
                const g = h.twin?.face;
                if (g && !seen.has(g)) {
                    seen.add(g);
                    queue.push(g);
                }
            }
        }
    }
    return [...seen];
}

/**
 * How many separate shells `mesh` holds.
 * @internal
 */
export function shellCount(mesh: HalfEdgeMesh): number {
    const seen = new Set<Face>();
    let count = 0;
    for (const f of mesh.faces.values()) {
        if (seen.has(f)) continue;
        count++;
        for (const g of shellFaces(mesh, f)) seen.add(g);
    }
    return count;
}

/**
 * Is every edge of every face joined to `face`, through edges, between two faces: is it a face of a closed shell?
 * @internal
 */
export function closedShell(mesh: HalfEdgeMesh, face: Face): boolean {
    return shellFaces(mesh, face).every((f) => [f.outerLoop, ...f.innerLoops]
        .every((loop) => !loop || loopOf(loop, mesh.halfEdges.size).every((h) => !!h.twin?.face)));
}

/** Samples along an edge, for finding where it crosses the hinge line. */
const CROSSING_SAMPLES = Array.from({ length: 33 }, (_, i) => i / 32);

/**
 * An edge of `face`'s outline that crosses the line where `s` is zero
 * inside it (not at a corner), and the point where it does; null when
 * none does.
 * @internal
 */
export function crossingOnEdge(mesh: HalfEdgeMesh, face: Face, s: (p: Vector3) => number, tol: number): { h: HalfEdge; p: Vector3 } | null {
    for (const h of mesh.getFaceHalfEdges(face, 'outer')) {
        const pts = h.curve.type === 'line' ? sampleHalfEdgeAtParameters(h, [0, 1]) : sampleHalfEdgeAtParameters(h, CROSSING_SAMPLES);
        const params = h.curve.type === 'line' ? [0, 1] : CROSSING_SAMPLES;
        const vals = pts.map(s);
        let last = -1;
        for (let i = 0; i < vals.length; i++) {
            if (Math.abs(vals[i]) <= tol) continue;
            if (last >= 0 && Math.sign(vals[i]) !== Math.sign(vals[last])) {
                if (h.curve.type === 'line') {
                    const a = pts[last], b = pts[i];
                    return { h, p: a.clone().lerp(b, vals[last] / (vals[last] - vals[i])) };
                }
                // Bisection between the two samples either side.
                let lo = params[last], hi = params[i];
                const loSign = Math.sign(vals[last]);
                let p = pts[i];
                for (let k = 0; k < 60; k++) {
                    const mid = (lo + hi) / 2;
                    p = sampleHalfEdgeAtParameters(h, [mid])[0];
                    const v = s(p);
                    if (Math.sign(v) === loSign) lo = mid;
                    else hi = mid;
                }
                return { h, p };
            }
            last = i;
        }
    }
    return null;
}

/**
 * Is `p` (in the plane of `face`, across `t` and along `dir`) inside `face`: in its outline and in no hole?
 * @internal
 */
export function insideFace(mesh: HalfEdgeMesh, face: Face, p: Vector3, t: Vector3, dir: Vector3): boolean {
    const flat = (q: Vector3): [number, number] => { const d = q.clone().sub(p); return [d.dot(t), d.dot(dir)]; };
    // Crossing number of a ray from `p` along +t.
    const odd = (start: HalfEdge): boolean => {
        const pts = loopOf(start, mesh.halfEdges.size).flatMap((h) =>
            sampleHalfEdgeAtParameters(h, h.curve.type === 'line' ? [0] : CROSSING_SAMPLES.slice(0, -1))).map(flat);
        let inside = false;
        for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
            const [xi, yi] = pts[i], [xj, yj] = pts[j];
            if ((yi > 0) !== (yj > 0) && xj + ((0 - yj) * (xi - xj)) / (yi - yj) > 0) inside = !inside;
        }
        return inside;
    };
    return !!face.outerLoop && odd(face.outerLoop) && !face.innerLoops.some(odd);
}

/**
 * Cut `face` along its hinge line: a corner where its outline crosses
 * the line, and an edge across the face between each two corners on the
 * line with face between them. Returns the parts on the hinge's side of
 * the line (`t`), which rise, and those past it, which sink.
 * @internal
 */
export function cutAlongHinge(mesh: HalfEdgeMesh, face: Face, axis: Axis, t: Vector3, tol: number): { rising: Face[]; sinking: Face[] } {
    const dir = axis.direction.clone().normalize();
    const s = (p: Vector3) => p.clone().sub(axis.origin).dot(t);
    for (let guard = 0; guard <= mesh.halfEdges.size; guard++) {
        const cross = crossingOnEdge(mesh, face, s, tol);
        if (!cross) break;
        mesh.splitEdge(cross.h, cross.p);
    }
    const along = (v: Vertex) => v.position.clone().sub(axis.origin).dot(dir);
    const on = [...new Set(mesh.getFaceVertices(face, 'outer').filter((v) => Math.abs(s(v.position)) <= tol))]
        .sort((a, b) => along(a) - along(b));
    const pieces: Face[] = [face];
    const corners = (f: Face) => new Set(mesh.getFaceVertices(f, 'outer'));
    for (let k = 0; k + 1 < on.length; k++) {
        const a = on[k], b = on[k + 1];
        const joined = pieces.some((f) => mesh.getFaceHalfEdges(f, 'outer').some((h) =>
            (h.vertex === a && h.twin?.vertex === b) || (h.vertex === b && h.twin?.vertex === a)));
        if (joined) continue;
        const mid = a.position.clone().add(b.position).multiplyScalar(0.5);
        const owner = pieces.find((f) => corners(f).has(a) && corners(f).has(b) && insideFace(mesh, f, mid, t, dir));
        if (!owner) continue;
        const before = new Set(mesh.faces.keys());
        mesh.splitFace(owner, a, b);
        pieces.push(...[...mesh.faces.values()].filter((f) => !before.has(f.id)));
    }
    const rising: Face[] = [];
    const sinking: Face[] = [];
    for (const f of pieces) {
        let far = 0;
        for (const p of loopSamples(f.outerLoop!)) if (Math.abs(s(p)) > Math.abs(far)) far = s(p);
        (far >= 0 ? rising : sinking).push(f);
    }
    return { rising, sinking };
}

/**
 * Along how many separate stretches of the axis line `face`'s outline
 * lies: runs of its corners on the line joined by straight edges along it.
 * @internal
 */
export function lineStretches(mesh: HalfEdgeMesh, face: Face, axis: Axis, tol: number): number {
    const dir = axis.direction.clone().normalize();
    // `hes[k]` runs from corner k − 1 to corner k.
    const hes = mesh.getFaceHalfEdges(face, 'outer');
    const n = hes.length;
    const on = hes.map((h) => offAxis(h.vertex.position, axis.origin, dir) <= tol);
    let runs = 0;
    for (let k = 0; k < n; k++) if (on[k] && !(on[(k + n - 1) % n] && hes[k].curve.type === 'line')) runs++;
    return runs;
}

/**
 * The half-edges of a loop, from `start`.
 * @internal
 */
export function loopOf(start: HalfEdge, bound: number): HalfEdge[] {
    const out: HalfEdge[] = [];
    let h = start;
    do {
        out.push(h);
        h = h.next!;
    } while (h !== start && out.length <= bound);
    return out;
}
