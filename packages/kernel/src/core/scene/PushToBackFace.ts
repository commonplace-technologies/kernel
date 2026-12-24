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
import { ANGULAR_RESOLUTION_SQ, APPROXIMATION_REL } from '../math/tolerances/basis';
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
export function partEmptiedByPush(mesh: HalfEdgeMesh, face: Face, distance: number, shear?: Vector3, solids: () => readonly ReadonlySet<string>[] = () => findSolidShells(mesh).solids): Set<string> | null {
    if (!(distance < 0) || (shear && shear.lengthSq() > 0) || !isFlatFace(mesh, face)) return null;
    const shell = solids().find((s) => s.has(face.id));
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
    // The outline's box, grown past the tolerance: a point outside it is neither in the outline nor
    // within `tol` of it, so the tests below answer it without a walk of the outline.
    let [bx0, bx1, by0, by1] = [Infinity, -Infinity, Infinity, -Infinity];
    for (const q of ring) { bx0 = Math.min(bx0, q[0]); bx1 = Math.max(bx1, q[0]); by0 = Math.min(by0, q[1]); by1 = Math.max(by1, q[1]); }
    const pad = 2 * tol;
    const outOfBox = (q: [number, number]): boolean => q[0] < bx0 - pad || q[0] > bx1 + pad || q[1] < by0 - pad || q[1] > by1 + pad;
    const covers = (p: Vector3): boolean => {
        const q = flat(p);
        if (outOfBox(q)) return false;
        return insideOrOn(ring, q, tol) && holes.every((hole) => onBoundary(hole, q, tol) || !insideOrOn(hole, q, tol));
    };
    /** Does `p`'s shadow lie strictly inside the face, at least `tol` from its edges and out of its holes? */
    const within = (p: Vector3): boolean => strictly(flat(p));
    const strictly = (q: [number, number]): boolean => !outOfBox(q) && !onBoundary(ring, q, tol) && insideOrOn(ring, q, tol)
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
    /** Does the segment `p`–`q` (in the plane's axes) properly cross the outline, or a hole's edge? */
    const crosses = (p: [number, number], q: [number, number]): boolean => [ring, ...holes].some((r) => r.some((c, i) => {
        const d = r[(i + 1) % r.length];
        const side = (o: [number, number], x: [number, number], y: [number, number]) => (x[0] - o[0]) * (y[1] - o[1]) - (x[1] - o[1]) * (y[0] - o[0]);
        const s1 = side(p, q, c);
        const s2 = side(p, q, d);
        const s3 = side(c, d, p);
        const s4 = side(c, d, q);
        const eps = tol * Math.max(1, Math.hypot(q[0] - p[0], q[1] - p[1]), Math.hypot(d[0] - c[0], d[1] - c[1]));
        return ((s1 > eps && s2 < -eps) || (s1 < -eps && s2 > eps)) && ((s3 > eps && s4 < -eps) || (s3 < -eps && s4 > eps));
    }));
    return { covers, within, grid, flat, crosses };
}

/**
 * A push past the back (decision 2026-12-23: it stops at the back):
 * whether it would take the whole part (`emptied`) or go through a part of
 * it (`through`), the depth of the first back it breaks out through
 * (the furthest it can go without stopping on a back), and every back it
 * can stop on (decision 2026-12-24: on a stepped part, each back is a stop).
 * @internal
 */
export interface PastBack {
    what: 'emptied' | 'through';
    back: number;
    /** The depth of every back the push's sweep lands on, nearest first: `back`, and the deeper ones (a stepped part). */
    stops: number[];
}

/** How many points a side of {@link pushedPastBack}'s grid over the face holds. */
const PAST_BACK_GRID = 12;


/**
 * Does pushing flat `face` in by `distance` (negative), slanted by
 * `shear`, carry it out through the back of the solid behind it (decision
 * 2026-12-23: a flange or a thin plate on a part is refused `too-far` as
 * a lone plate is)? Its `what` is `'emptied'` when the push would take
 * the whole part (the lone plate), `'through'` when it goes through a
 * part of the solid; its `back`, the depth of the first back it breaks
 * out through (along the face's normal, a sheared push too). `null` when it stays in material (a pocket, a boss pushed into the block
 * below it), lands on the back within the approximation tolerance, breaks
 * out only through a face that does not face along the push (a sloping
 * top), or cannot be read (a point the classifier refuses: the carve
 * answers as before).
 *
 * The push breaks out through the back when a point of a grid over the
 * face, carried to the push's far end (a hair short of it), lies in no
 * closed solid (outside each one's box, or classified outside it by ray
 * parity, `shellClassifier`), and on its way there crosses a back face: a
 * flat face square to the push and facing along it. Material elsewhere at
 * the far end does not keep the push: the walls a wall of a hollow block
 * joins, a rib under a plate (decision 2026-12-23).
 * @internal
 */
export function pushedPastBack(mesh: HalfEdgeMesh, face: Face, distance: number, shear?: Vector3, shells: () => readonly ReadonlySet<string>[] = () => findSolidShells(mesh).solids): PastBack | null {
    if (!(distance < 0) || !isFlatFace(mesh, face)) return null;
    const solids = shells();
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
    // Each solid's points (corners, curved edges sampled) and the box they span, grown by the tolerance.
    const pointsOf = (ids: ReadonlySet<string>): Vector3[] => [...ids].flatMap((id) => {
        const f = mesh.faces.get(id);
        return f ? mesh.getFaceHalfEdges(f, 'outer').flatMap((h) => (h.curve.type === 'line' ? [h.vertex.position] : edgeDrawPolyline(h, mesh))) : [];
    });
    const inMaterial = new Set<Vector3>();
    // Ends strictly inside a solid (not on its boundary): material the push keeps going in.
    let landsIn = false;
    for (const ids of solids) {
        const faces = [...ids].map((id) => mesh.faces.get(id)).filter((f): f is Face => !!f);
        // A curved face may bulge past its edges: its solid's box is read from the mesh's own measure.
        const curved = faces.some((f) => !isFlatFace(mesh, f));
        const pts = pointsOf(ids);
        const lo = new Vector3(Infinity, Infinity, Infinity);
        const hi = new Vector3(-Infinity, -Infinity, -Infinity);
        for (const p of pts) { lo.min(p); hi.max(p); }
        const inBox = (p: Vector3) => curved || (p.x >= lo.x - tol && p.y >= lo.y - tol && p.z >= lo.z - tol && p.x <= hi.x + tol && p.y <= hi.y + tol && p.z <= hi.z + tol);
        const near = ends.filter((p) => !inMaterial.has(p) && inBox(p));
        if (near.length === 0) continue;
        const side = shellClassifier(mesh, { faces });
        for (const p of near) {
            const c = side(p);
            if (c.kind !== 'classified') return null;
            if (c.side !== 'out') inMaterial.add(p);
            if (c.side === 'in') landsIn = true;
        }
    }
    // The push breaks out through the back where an end lies in no solid and its way there crosses a
    // back face: a flat face square to the push, facing along it, between the face and the far end.
    const backs = solids.flatMap((ids) => [...ids]).map((id) => mesh.faces.get(id))
        .filter((f): f is Face => !!f && f !== face && isFlatFace(mesh, f))
        .flatMap((f) => {
            const m = offsetFaceNormal(mesh, f).clone().normalize();
            if (m.clone().cross(n).lengthSq() > ANGULAR_RESOLUTION_SQ || m.dot(n) > 0) return [];
            const at = mesh.getFaceVertices(f, 'outer')[0].position;
            const d = depth(at);
            if (!(d > tol)) return [];
            // The face's outline is read only once a point is tested against it.
            let within: ((p: Vector3) => boolean) | null = null;
            return [{ d, covers: (p: Vector3) => (within ??= footprint(mesh, f, m, at, tol).within)(p) }];
        });
    const start = (p: Vector3) => p.clone().sub(carry);
    // Every back a part of the face's sweep lands on is a stop: a push of exactly that much builds.
    const met = backs.filter((b) => ends.some((p) => b.covers(start(p).addScaledVector(carry, b.d / reach)))).map((b) => b.d).sort((x, y) => x - y);
    const stops = met.filter((d, i) => i === 0 || d - met[i - 1] > 4 * tol);
    if (stops.some((d) => Math.abs(d + distance) <= 4 * tol)) return null;
    let back = Infinity;
    for (const p of ends) {
        if (inMaterial.has(p)) continue;
        for (const b of backs) if (b.d < back && b.d < reach && b.covers(start(p).addScaledVector(carry, b.d / reach))) back = b.d;
    }
    if (back === Infinity) return null;
    // Only part of the face comes out the back (a slot behind part of a block's side, a hollow block's wall
    // whose rim lands in the side walls, a square across a step, a plate with a rib under it): the push
    // keeps going (decision 2026-12-24, issue 1242). It stops only where the whole face would come out.
    if (landsIn || sectionCrossesFootprint(mesh, solids, face, seen, origin, n, carry, tol)) return null;
    // Nothing of the part in front of the face or outside its outline, and the push reaches the part's far
    // end: all of it goes (the lone plate). Short of the far end (past a nearer back) it goes through the solid.
    const part = pointsOf(shell);
    const far = Math.max(...part.map(depth));
    const whole = !(shear && shear.lengthSq() > 0) && reach >= far - 4 * tol && part.every((p) => depth(p) >= -tol && seen.covers(p));
    return { what: whole ? 'emptied' : 'through', back, stops };
}

/**
 * Does a flat face of a solid cross the push's far end strictly inside the
 * face's outline? A boundary there means material there, however thin (a
 * rib narrower than {@link pushedPastBack}'s grid). Each face's outline is
 * cut by the far end's plane into segments (crossings paired along their
 * line, even–odd); a segment counts when an end of it lies strictly in the
 * face's shadow or it properly crosses the outline.
 */
function sectionCrossesFootprint(
    mesh: HalfEdgeMesh, solids: readonly ReadonlySet<string>[], face: Face,
    seen: ReturnType<typeof footprint>, origin: Vector3, n: Vector3, carry: Vector3, tol: number,
): boolean {
    // The far end's plane: the face's plane carried along the push.
    const at = origin.clone().add(carry);
    const level = (p: Vector3) => p.clone().sub(at).dot(n);
    const flat = seen.flat;
    for (const ids of solids) {
        for (const id of ids) {
            const f = mesh.faces.get(id);
            if (!f || f === face || !isFlatFace(mesh, f)) continue;
            for (const selector of ['outer', ...f.innerLoops.map((_, i) => i)] as const) {
                const ring = mesh.getFaceHalfEdges(f, selector).map((h) => h.vertex.position);
                const cuts: Vector3[] = [];
                for (let i = 0; i < ring.length; i++) {
                    const p = ring[i];
                    const q = ring[(i + 1) % ring.length];
                    const lp = level(p);
                    const lq = level(q);
                    if ((lp > tol && lq < -tol) || (lp < -tol && lq > tol)) cuts.push(p.clone().lerp(q, lp / (lp - lq)));
                }
                if (cuts.length < 2) continue;
                // Pair the crossings along their common line.
                const dir = cuts[cuts.length - 1].clone().sub(cuts[0]);
                if (dir.lengthSq() === 0) continue;
                cuts.sort((x, y) => x.dot(dir) - y.dot(dir));
                for (let i = 0; i + 1 < cuts.length; i += 2) {
                    if (seen.within(cuts[i]) || seen.within(cuts[i + 1]) || seen.crosses(flat(cuts[i]), flat(cuts[i + 1]))) return true;
                }
            }
        }
    }
    return false;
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
