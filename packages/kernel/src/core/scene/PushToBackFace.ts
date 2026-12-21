/**
 * A push that lands exactly on the back of the part (decision 2026-12-21,
 * kernel issue (#911)): the flat face pushed in by the part's whole depth,
 * its sweep taking every bit of the part, deletes the part, as stopping at
 * the back face does in other push tools. A push past the back is still
 * refused `offset.face-too-far`: it would leave nothing, or turn the part
 * inside out.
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
    const loop = (selector: 'outer' | number): Vector3[] => mesh.getFaceHalfEdges(face, selector)
        .flatMap((h) => (h.curve.type === 'line' ? [h.vertex.position] : edgeDrawPolyline(h, mesh).slice(1)));
    const u = new Vector3(1, 0, 0);
    if (Math.abs(u.dot(n)) > 0.9) u.set(0, 1, 0);
    const a = u.sub(n.clone().multiplyScalar(u.dot(n))).normalize();
    const b = n.clone().cross(a);
    const flat = (p: Vector3): [number, number] => [p.clone().sub(origin).dot(a), p.clone().sub(origin).dot(b)];
    const ring = loop('outer').map(flat);
    const holes = face.innerLoops.map((_, i) => loop(i).map(flat));
    return points.every((p) => {
        const q = flat(p);
        return insideOrOn(ring, q, tol) && holes.every((hole) => onBoundary(hole, q, tol) || !insideOrOn(hole, q, tol));
    }) ? ids : null;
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
