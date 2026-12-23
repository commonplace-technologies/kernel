/**
 * A push that lands exactly on the back of the part (decision 2026-12-21,
 * kernel issue (#911)): the flat face pushed in by the part's whole depth,
 * its sweep taking every bit of the part, deletes the part, as stopping at
 * the back face does in other push tools. A push past the back is still
 * refused `too-far`: it would leave nothing, or turn the part
 * inside out. A push past the back of a thin part of a solid (a flange, a
 * tab, the floor under a hole) is refused the same way (decision
 * 2026-12-23): pushed exactly to its back it cuts through, past it it is
 * {@link pushedPastBack}.
 * @module
 */
import { Vector3 } from '../math/linear';
import { hypot2 } from '../math/hypot';
import { APPROXIMATION_REL } from '../math/tolerances/basis';
import { edgeDrawPolyline } from '../half-edge/CurvedEdgeGeometry';
import { findSolidShells } from '../half-edge/DisjointShells';
import { isFlatFace } from '../half-edge/FlatFace';
import type { Face, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { offsetFaceNormal } from '../half-edge/OffsetFaceBoundary';
import { shellClassifier } from '../half-edge/ExactSolidClassify';

/**
 * The ids of the part `face` bounds (its faces, half-edges and corners),
 * when pushing `face` in by `distance` lands it exactly on the part's back:
 * `face` is flat and the push square to it, the part is a closed shell
 * standing alone (no edge or corner shared with anything else), nothing of
 * it lies in front of the face's plane or outside the face's outline seen
 * along the push, and its deepest point lies `distance` behind the face.
 * Else `null`. Within the approximation tolerance of the part's size.
 * @internal
 */
export function partEmptiedByPush(mesh: HalfEdgeMesh, face: Face, distance: number, shear?: Vector3): Set<string> | null {
    if (!(distance < 0) || (shear && shear.lengthSq() > 0) || !isFlatFace(mesh, face)) return null;
    const shell = findSolidShells(mesh).solids.find((s) => s.has(face.id));
    if (!shell) return null;

    // Standing alone: every half-edge at the shell's corners runs between two of its faces.
    const ids = new Set<string>(shell);
    const corners = new Set<string>();
    for (const h of mesh.halfEdges.values()) {
        if (!h.face || !shell.has(h.face.id)) continue;
        if (!h.twin?.face || !shell.has(h.twin.face.id) || h.radialNext) return null;
        ids.add(h.id);
        corners.add(h.vertex.id);
    }
    for (const h of mesh.halfEdges.values()) {
        if (corners.has(h.vertex.id) && !ids.has(h.id)) return null;
    }
    for (const id of corners) ids.add(id);

    // The part's points: its corners and its curved edges sampled.
    const points: Vector3[] = [];
    for (const h of mesh.halfEdges.values()) {
        if (!ids.has(h.id)) continue;
        if (h.curve.type === 'line') points.push(h.vertex.position);
        else points.push(...edgeDrawPolyline(h, mesh));
    }
    const n = offsetFaceNormal(mesh, face).clone().normalize();
    const origin = mesh.getFaceVertices(face, 'outer')[0].position;
    const box = mesh.boundingBox();
    const tol = APPROXIMATION_REL * (box ? box.max.clone().sub(box.min).length() : 1);

    let deepest = 0;
    for (const p of points) {
        const s = p.clone().sub(origin).dot(n);
        if (s > tol) return null;
        deepest = Math.min(deepest, s);
    }
    if (Math.abs(deepest - distance) > tol) return null;

    // Seen along the push, every point lies in the face: in its outline, and in no hole of it (a cup's floor
    // lies under its rim's hole, and the rim's sweep leaves it).
    const seen = footprint(mesh, face, n, origin, tol);
    return points.every((p) => seen.covers(p)) ? ids : null;
}

/** `face` seen along its normal `n`: its plane's axes, and whether a point's shadow lies in the face (or within `tol` of its edges). */
function footprint(mesh: HalfEdgeMesh, face: Face, n: Vector3, origin: Vector3, tol: number) {
    const loop = (selector: 'outer' | number): Vector3[] => mesh.getFaceHalfEdges(face, selector)
        .flatMap((h) => (h.curve.type === 'line' ? [h.vertex.position] : edgeDrawPolyline(h, mesh).slice(1)));
    const u = new Vector3(1, 0, 0);
    if (Math.abs(u.dot(n)) > 0.9) u.set(0, 1, 0);
    const a = u.sub(n.clone().multiplyScalar(u.dot(n))).normalize();
    const b = n.clone().cross(a);
    const flat = (p: Vector3): [number, number] => [p.clone().sub(origin).dot(a), p.clone().sub(origin).dot(b)];
    const ring = loop('outer').map(flat);
    const holes = face.innerLoops.map((_, i) => loop(i).map(flat));
    const covers = (p: Vector3): boolean => {
        const q = flat(p);
        return insideOrOn(ring, q, tol) && holes.every((hole) => onBoundary(hole, q, tol) || !insideOrOn(hole, q, tol));
    };
    /** Does `p`'s shadow lie strictly inside the face, at least `tol` from its edges and out of its holes? */
    const within = (p: Vector3): boolean => strictly(flat(p));
    const strictly = (q: [number, number]): boolean => !onBoundary(ring, q, tol) && insideOrOn(ring, q, tol)
        && holes.every((hole) => !insideOrOn(hole, q, tol));
    /** Points of the face's plane strictly inside it, on a `k` × `k` grid over its box. */
    const grid = (k: number): Vector3[] => {
        const xs = ring.map((q) => q[0]);
        const ys = ring.map((q) => q[1]);
        const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
        const out: Vector3[] = [];
        for (let i = 0; i < k; i++) {
            for (let j = 0; j < k; j++) {
                const q: [number, number] = [x0 + ((i + 0.5) / k) * (x1 - x0), y0 + ((j + 0.5) / k) * (y1 - y0)];
                if (strictly(q)) out.push(origin.clone().addScaledVector(a, q[0]).addScaledVector(b, q[1]));
            }
        }
        return out;
    };
    return { covers, within, grid };
}

/** How many points a side of {@link pushedPastBack}'s grid over the face holds. */
const PAST_BACK_GRID = 12;


/**
 * Does pushing flat `face` in by `distance` (negative), slanted by
 * `shear`, carry it past the back of the solid behind it (decision
 * 2026-12-23: a flange or a thin plate on a part is refused `too-far` as
 * a lone plate is)? `'emptied'` when the push would take the whole part
 * (the lone plate), `'through'` when it goes through a part of the solid
 * and leaves the rest, `null` when its far end still lies in a solid
 * anywhere (a pocket, a boss pushed into the block below it, a plate
 * pushed into a solid it overlaps), lands on the back within the
 * approximation tolerance, or cannot be read (a point the classifier
 * refuses: the carve answers as before).
 *
 * The push is past the back when no face of a closed solid crosses the
 * push's far end (a hair short of it) inside the face's sweep (read at
 * its edges' crossings, and along a flat face's line between them), no
 * corner lies deeper in the sweep, and a grid of points over the face,
 * carried to the far end, lies in no closed solid: outside each one's box,
 * or classified outside it by ray parity (`shellClassifier`).
 * @internal
 */
export function pushedPastBack(mesh: HalfEdgeMesh, face: Face, distance: number, shear?: Vector3): 'emptied' | 'through' | null {
    if (!(distance < 0) || !isFlatFace(mesh, face)) return null;
    const solids = findSolidShells(mesh).solids;
    const shell = solids.find((s) => s.has(face.id));
    if (!shell) return null;
    const n = offsetFaceNormal(mesh, face).clone().normalize();
    const origin = mesh.getFaceVertices(face, 'outer')[0].position;
    const box = mesh.boundingBox();
    const tol = APPROXIMATION_REL * (box ? box.max.clone().sub(box.min).length() : 1);
    // A hair short of the far end: a push that lands on the back cuts through.
    const reach = -distance - 4 * tol;
    if (!(reach > tol)) return null;
    const seen = footprint(mesh, face, n, origin, tol);
    const carry = n.clone().multiplyScalar(-reach).add(shear ?? new Vector3());
    const ends = seen.grid(PAST_BACK_GRID).map((p) => p.add(carry));
    if (ends.length === 0) return null;
    const depth = (p: Vector3) => -p.clone().sub(origin).dot(n);
    // Where in the face a point `t` deep in the push's sweep starts from.
    const slant = (shear?.clone() ?? new Vector3()).divideScalar(-distance);
    const fromFace = (p: Vector3, t: number) => p.clone().addScaledVector(n, t).addScaledVector(slant, -t);
    // A solid's face crossing the far end inside the sweep, or a corner deeper in it: material is there
    // (a rib under a plate, narrower than the grid's spacing). A face's crossings are read off its edges.
    for (const ids of solids) {
        for (const id of ids) {
            const f = mesh.faces.get(id);
            if (!f) continue;
            const cuts: Vector3[] = [];
            for (const h of mesh.getFaceHalfEdges(f, 'all')) {
                const run = h.curve.type === 'line' && h.twin ? [h.twin.vertex.position, h.vertex.position] : edgeDrawPolyline(h, mesh);
                for (let i = 0; i < run.length; i++) {
                    const dp = depth(run[i]);
                    if (dp > reach + tol && seen.within(fromFace(run[i], dp))) return null;
                    const dq = i > 0 ? depth(run[i - 1]) : reach;
                    if ((dp - reach) * (dq - reach) >= 0) continue;
                    const c = run[i - 1].clone().lerp(run[i], (reach - dq) / (dp - dq));
                    if (seen.within(fromFace(c, reach))) return null;
                    cuts.push(c);
                }
            }
            // A flat face meets the far end along a line, inside the face between alternate crossings.
            if (cuts.length < 2 || !isFlatFace(mesh, f)) continue;
            const along = cuts[1].clone().sub(cuts[0]);
            cuts.sort((p, q) => p.dot(along) - q.dot(along));
            for (let i = 0; i + 1 < cuts.length; i += 2) {
                for (const t of [0.25, 0.5, 0.75]) if (seen.within(fromFace(cuts[i].clone().lerp(cuts[i + 1], t), reach))) return null;
            }
        }
    }

    // Each solid's points (corners, curved edges sampled) and the box they span, grown by the tolerance.
    const pointsOf = (ids: ReadonlySet<string>): Vector3[] => [...ids].flatMap((id) => {
        const f = mesh.faces.get(id);
        return f ? mesh.getFaceHalfEdges(f, 'outer').flatMap((h) => (h.curve.type === 'line' ? [h.vertex.position] : edgeDrawPolyline(h, mesh))) : [];
    });
    for (const ids of solids) {
        const faces = [...ids].map((id) => mesh.faces.get(id)).filter((f): f is Face => !!f);
        // A curved face may bulge past its edges: its solid's box is read from the mesh's own measure.
        const curved = faces.some((f) => !isFlatFace(mesh, f));
        const pts = pointsOf(ids);
        const lo = new Vector3(Infinity, Infinity, Infinity);
        const hi = new Vector3(-Infinity, -Infinity, -Infinity);
        for (const p of pts) { lo.min(p); hi.max(p); }
        const inBox = (p: Vector3) => curved || (p.x >= lo.x - tol && p.y >= lo.y - tol && p.z >= lo.z - tol && p.x <= hi.x + tol && p.y <= hi.y + tol && p.z <= hi.z + tol);
        const near = ends.filter(inBox);
        if (near.length === 0) continue;
        const side = shellClassifier(mesh, { faces });
        for (const p of near) {
            const c = side(p);
            if (c.kind !== 'classified' || c.side !== 'out') return null;
        }
    }
    // Nothing of the part in front of the face or outside its outline: all of it goes (the lone plate).
    const whole = !(shear && shear.lengthSq() > 0) && pointsOf(shell).every((p) => depth(p) >= -tol && seen.covers(p));
    return whole ? 'emptied' : 'through';
}

/** Is `p` within `tol` of `ring`'s boundary? */
function onBoundary(ring: readonly [number, number][], p: [number, number], tol: number): boolean {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [x1, y1] = ring[j];
        const dx = ring[i][0] - x1;
        const dy = ring[i][1] - y1;
        const len2 = dx * dx + dy * dy;
        const t = len2 > 0 ? Math.max(0, Math.min(1, ((p[0] - x1) * dx + (p[1] - y1) * dy) / len2)) : 0;
        if (hypot2(p[0] - (x1 + t * dx), p[1] - (y1 + t * dy)) <= tol) return true;
    }
    return false;
}

/** Is `p` inside `ring` (the even–odd crossing count) or within `tol` of its boundary? */
function insideOrOn(ring: readonly [number, number][], p: [number, number], tol: number): boolean {
    if (onBoundary(ring, p, tol)) return true;
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [x1, y1] = ring[j];
        const [x2, y2] = ring[i];
        if ((y1 > p[1]) !== (y2 > p[1]) && p[0] < x1 + ((p[1] - y1) / (y2 - y1)) * (x2 - x1)) inside = !inside;
    }
    return inside;
}
