/**
 * The back of the whole lone part behind a pushed flat face (decision
 * 2026-12-21, kernel issue (#911)): pushed in by the part's whole depth,
 * the face's sweep takes every bit of the part and deletes it, as stopping
 * at the back face does in other push tools; pushed past it, the push is
 * refused `too-far`, its stop the part's far end. Past the back of a thin
 * part of a solid (a flange, a tab, the floor under a hole) the push keeps
 * going (decision 2026-12-24). {@link pushAtLonePartBack} reads both.
 * @module
 */
import { Box3, Vector3 } from '../math/linear';
import { hypot2 } from '../math/hypot';
import { ANGULAR_RESOLUTION_SQ, APPROXIMATION_REL } from '../math/tolerances/basis';
import { edgeDrawPolyline } from '../half-edge/CurvedEdgeGeometry';
import { activeWeldTolerance } from '../half-edge/Cutter';
import { closedShellOf, findSolidShells } from '../half-edge/DisjointShells';
import { sampleHalfEdgeUniform } from '../half-edge/EdgeTessellation';
import { isFlatFace } from '../half-edge/FlatFace';
import { isShiftableFreeform, shiftDirection } from '../half-edge/FreeformShift';
import type { Face, HalfEdge, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { offsetFaceNormal } from '../half-edge/OffsetFaceBoundary';
import { shellClassifier } from '../half-edge/ExactSolidClassify';

/**
 * What pushing flat `face` in by `distance` (negative) does at the back of
 * the whole part behind it, read once for both answers:
 * - `emptied`: the push lands exactly on the part's back (within the
 *   approximation tolerance of the part's size), and the part, standing
 *   alone (no edge or corner shared with anything else), is deleted (its
 *   ids);
 * - `past`: the push carries the whole part out past its far end, and is
 *   refused `too-far` ({@link PastBack}); not asked of a `−1` void's face
 *   (`pastToo` false), which the plan refuses in its own words.
 *
 * Either needs the push square to the face, and every point of the part
 * behind the face's plane and inside its outline seen along the push. Else
 * `null`: the push stays in the part, or keeps going past a back that is
 * not the whole part's (decision 2026-12-24), and the plan builds it.
 * @internal
 */
export function pushAtLonePartBack(
    mesh: HalfEdgeMesh,
    face: Face,
    distance: number,
    shear: Vector3 | undefined,
    solids: () => readonly ReadonlySet<string>[],
    pastToo: boolean,
): { kind: 'emptied'; ids: Set<string> } | ({ kind: 'past' } & PastBack) | null {
    if (!(distance < 0) || (shear && shear.lengthSq() > 0) || !isFlatFace(mesh, face)) return null;
    const part = readPartBehind(mesh, face);
    if (!part) return null;
    // Seen along the push, every point lies in the face: in its outline, and in no hole of it (a cup's floor
    // lies under its rim's hole, and the rim's sweep leaves it).
    const seen = footprint(mesh, face, part.n, part.origin, part.tol);
    if (!part.points.every((p) => seen.covers(p))) return null;
    if (part.alone && Math.abs(part.far + distance) <= part.tol) return { kind: 'emptied', ids: part.ids };
    const past = pastToo ? pastWholePart(mesh, face, distance, part, seen, solids()) : null;
    return past && { kind: 'past', ...past };
}

/** The part a flat face bounds: its ids, its points (corners, curved edges sampled) and how deep behind the face its far end lies. */
interface PartBehind { ids: Set<string>; points: Vector3[]; far: number; tol: number; n: Vector3; origin: Vector3 }

/**
 * The ids of the lone part that freeform `face`, shifted by `distance`
 * (negative) along `facing`, takes away exactly: every corner of the face's
 * outline lands on a corner of the part, and every edge, halfway, on the
 * part's edge between them (a bare coil pushed in by its height). Asked
 * once the face's sweep is known to hold the whole part. Else `null`.
 * @internal
 */
export function partLandedOn(mesh: HalfEdgeMesh, face: Face, facing: Vector3, distance: number): Set<string> | null {
    const shell = findSolidShells(mesh).solids.find((s) => s.has(face.id));
    if (!shell || !isShiftableFreeform(face) || !(facing.lengthSq() > 0)) return null;
    const { ids, alone } = shellIds(mesh, shell);
    if (!alone) return null;
    const by = shiftDirection(mesh, face, facing).normalize().multiplyScalar(distance), tol = activeWeldTolerance();
    const halfway = (h: HalfEdge): Vector3 => sampleHalfEdgeUniform(h, 3, mesh)[1];
    const edges = [...ids].flatMap((id) => mesh.halfEdges.get(id) ?? []);
    const lands = mesh.getFaceHalfEdges(face, 'all').every((h) => {
        const to = h.vertex.position.clone().add(by), mid = halfway(h).add(by);
        return edges.some((e) => e.vertex.position.distanceTo(to) <= tol && halfway(e).distanceTo(mid) <= tol);
    });
    return lands ? ids : null;
}

/**
 * The part flat `face` bounds, when it is a closed shell standing alone (no
 * edge or corner shared with anything else) with nothing of it in front of
 * the face's plane. Else `null`.
 * @internal
 */
export function partBehind(mesh: HalfEdgeMesh, face: Face): PartBehind | null {
    const part = readPartBehind(mesh, face);
    return part?.alone ? part : null;
}

/**
 * The closed shell flat `face` bounds, when nothing of it lies in front of the face's plane: as
 * {@link PartBehind}, with the shell, and whether it stands alone (every half-edge at its corners runs
 * between two of its faces). Else `null`.
 */
function readPartBehind(mesh: HalfEdgeMesh, face: Face): (PartBehind & { shell: ReadonlySet<string>; alone: boolean }) | null {
    // The face's own shell, read outward from it, not from every shell of the model (https://github.com/commonplace-technologies/kernel/issues/1175).
    const shell = closedShellOf(mesh, face);
    if (!shell) return null;

    const { ids, alone, own } = shellIds(mesh, shell);

    // The part's points: its corners and its curved edges sampled.
    const points: Vector3[] = [];
    for (const h of own) {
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
    return { ids, points, far: -deepest, tol, n, origin, shell, alone };
}

/**
 * The ids of a closed shell's faces, half-edges and corners, whether it stands alone (no edge or corner shared with
 * anything else), and its half-edges. A shell's half-edges are its faces' loops (a half-edge carries a face only on
 * one of its loops): read there, not in a walk of every half-edge of the model
 * (https://github.com/commonplace-technologies/kernel/issues/1175).
 */
function shellIds(mesh: HalfEdgeMesh, shell: ReadonlySet<string>): { ids: Set<string>; alone: boolean; own: HalfEdge[] } {
    const ids = new Set<string>(shell);
    const corners = new Set<string>();
    let alone = true;
    const own: HalfEdge[] = [];
    for (const id of shell) {
        const f = mesh.faces.get(id);
        if (!f) continue;
        own.push(...mesh.getFaceHalfEdges(f, 'outer'));
        for (let i = 0; i < f.innerLoops.length; i++) own.push(...mesh.getFaceHalfEdges(f, i));
    }
    for (const h of own) {
        if (!h.twin?.face || !shell.has(h.twin.face.id) || h.radialNext) alone = false;
        ids.add(h.id);
        corners.add(h.vertex.id);
    }
    if (alone) {
        for (const h of mesh.halfEdges.values()) {
            if (corners.has(h.vertex.id) && !ids.has(h.id)) { alone = false; break; }
        }
    }
    for (const id of corners) ids.add(id);
    return { ids, alone, own };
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
    return { covers, within, grid };
}

/**
 * A push past the back of the whole part behind the face (the lone plate),
 * which is refused (decision 2026-12-21): `what` is `'emptied'`, `back` the
 * depth of the part's far end, and `stops` the depths a push can land on to
 * take the part away (its far end). A push past any other back keeps going
 * (decision 2026-12-24), so `'through'` is never returned now; the word is
 * kept for the message it selects.
 * @internal
 */
export interface PastBack {
    what: 'emptied' | 'through';
    back: number;
    /** The depths a push of which removes the part: its far end. */
    stops: number[];
}

/** How many points a side of {@link pushedPastBack}'s grid over the face holds. */
const PAST_BACK_GRID = 12;


/**
 * Does pushing flat `face` in by `distance` (negative) carry the whole part behind it (`part`, every point
 * of it behind the face and inside its outline `seen`) out past its far end? Such a push is refused
 * `too-far` (decision 2026-12-21: exactly to the back removes the part, past it is refused). `null` when
 * the push stays in material, lands on a back within the tolerance, or cannot be read (a point the
 * classifier refuses: the plan answers as before).
 *
 * The push breaks out through the back when a point of a grid over the face, carried to the push's far
 * end (a hair short of it), lies in no closed solid (outside each one's box, or classified outside it by
 * ray parity, `shellClassifier`), and on its way there crosses a back face: a flat face square to the
 * push and facing along it. Another solid in the push's way (walls standing through a plate's edges)
 * leaves the plan to answer: it cuts them and leaves them, as before the decision of 2026-12-23.
 */
function pastWholePart(mesh: HalfEdgeMesh, face: Face, distance: number, part: PartBehind & { shell: ReadonlySet<string> }, seen: ReturnType<typeof footprint>, solids: readonly ReadonlySet<string>[]): PastBack | null {
    const { n, origin, tol, far } = part;
    // A hair short of the far end: a push that lands on the back cuts through.
    const reach = -distance - 4 * tol;
    if (!(reach > tol) || reach < far - 4 * tol) return null;
    const carry = n.clone().multiplyScalar(-reach);
    if (otherSolidInSweep(mesh, solids, face, carry, tol)) return null;
    const ends = seen.grid(PAST_BACK_GRID).map((p) => p.add(carry));
    if (ends.length === 0) return null;
    const depth = (p: Vector3) => -p.clone().sub(origin).dot(n);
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
            // An end in material: the push stays in a solid there.
            if (c.kind !== 'classified' || c.side !== 'out') return null;
        }
    }
    // The push breaks out through the back where an end's way there crosses a back face: a flat face
    // square to the push, facing along it, between the face and the far end.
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
    if (!backs.some((b) => b.d < reach && ends.some((p) => b.covers(start(p).addScaledVector(carry, b.d / reach))))) return null;
    return { what: 'emptied', back: far, stops: stops.filter((d) => d >= far - 4 * tol) };
}

/** Does a closed solid other than the one `face` bounds reach into the box the push of `face` by `carry` sweeps? */
function otherSolidInSweep(mesh: HalfEdgeMesh, solids: readonly ReadonlySet<string>[], face: Face, carry: Vector3, tol: number): boolean {
    const corners = mesh.getFaceVertices(face, 'outer').map((v) => v.position);
    const swept = new Box3().setFromPoints([...corners, ...corners.map((p) => p.clone().add(carry))]).expandByScalar(-tol);
    return solids.some((ids) => !ids.has(face.id) && [...ids].some((id) => {
        const f = mesh.faces.get(id);
        if (!f) return false;
        const box = new Box3().setFromPoints(mesh.getFaceVertices(f, 'outer').map((v) => v.position));
        return box.intersectsBox(swept);
    }));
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
