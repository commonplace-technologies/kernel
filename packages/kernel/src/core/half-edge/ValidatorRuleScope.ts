/**
 * Which faces and meshes validator rules 14 and 20 read (`MeshValidator.ts`):
 * a closed solid for rule 14's default, flat faces and open paper sheets
 * for rule 20 (coplanar fold).
 */
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { hasRails, isRuledChain, type FaceSurface } from './FaceSurface';
import { ANGULAR_RESOLUTION, APPROXIMATION_REL } from '../math/tolerances/basis';
import { meshStoresRadialRing, radialEdgeOpsOrNull } from './RadialRingCore';

/** The mesh a scoped validator view (`ScopedValidation.ts`) stands for. */
const wholeMeshes = new WeakMap<HalfEdgeMesh, HalfEdgeMesh>();

/**
 * Record that `view` shows part of `whole` (a scoped run's view of the
 * entities an edit wrote, or of the components it touched).
 * @internal
 */
export function markScopedView(view: HalfEdgeMesh, whole: HalfEdgeMesh): void {
    wholeMeshes.set(view, wholeMeshes.get(whole) ?? whole);
}

/**
 * The whole mesh behind a scoped view, or `mesh` itself. A rule that
 * reads a property of the whole model (its size, which components are
 * open paper sheets) reads it here, so a scoped run says what a whole
 * run says about the same entities: a piece cut out of a sheet has no
 * open edge of its own and reads as closed, and a piece's diagonal is
 * not the model's (Thingi 424214 under load, 2026-11-26).
 * @internal
 */
export function wholeMeshOf(mesh: HalfEdgeMesh): HalfEdgeMesh {
    return wholeMeshes.get(mesh) ?? mesh;
}

/**
 * Rule 20 reads a face's normal off its boundary, which is the surface's
 * normal only on a flat surface. A planar face, or a ruled one (a ruled
 * chain or a face between two rails), qualifies: a ruled surface whose
 * whole boundary lies in one plane has both rails in it, so it is that
 * plane. A curved face with a flat boundary (a hemisphere on its equator,
 * a patch) is not read: the rule misses such a face, it never misreads one.
 *
 * @internal
 */
export function mayBeFlat(face: Face): boolean {
    const s = face.surface;
    return s.kind === 'planar' || isRuledChain(s) || hasRails(s);
}

/**
 * The faces of open paper sheets: components (faces joined across edges)
 * with an edge that has a face on one side only, every edge straight or a
 * circular arc, and every face flat (planar or ruled; a face of two rails
 * when both are straight) or a piece of a cylinder (two arc rails of one
 * radius on one axis, {@link cylinderRails}: paper rolled, as a solid-edge
 * fillet rounds an edge of the sheet). Rule 20 passes a crease of such a
 * sheet folded shut (±180°, ADR-123 ruling 13). A sheet closed on itself
 * (the exterior face) is not open, so it is still read. Rule 36's stacks
 * (`foldedStacks` in `CoincidentFaces.ts`) keep the narrower reading, flat
 * faces and straight edges only: the band walls that rule was written for
 * are curved. (Fuzz hunt bucket 5692d1768c: rounding one edge of a sheet
 * folded shut elsewhere took the whole sheet out of this set, and its
 * creases, unchanged, read as folds.)
 *
 * @internal
 */
export function openPaperSheetFaces(mesh: HalfEdgeMesh): Set<Face> {
    const parent = new Map<Face, Face>();
    const top = (f: Face): Face => {
        let r = parent.get(f) ?? f;
        while (r !== (parent.get(r) ?? r)) r = parent.get(r)!;
        parent.set(f, r);
        return r;
    };
    const openFaces: Face[] = [];
    const notPaperFaces: Face[] = [];
    for (const h of mesh.halfEdges.values()) {
        const f = h.face;
        if (!f) continue;
        if (h.curve.type !== 'line' && h.curve.type !== 'arc') notPaperFaces.push(f);
        const g = h.twin?.face ?? null;
        if (g) {
            const rf = top(f), rg = top(g);
            if (rf !== rg) parent.set(rf, rg);
        } else if (h.twin) {
            openFaces.push(f);
        }
    }
    for (const face of mesh.faces.values()) {
        const s = face.surface;
        const paper = s.kind === 'planar' || isRuledChain(s)
            || (hasRails(s) && s.railA.curve.type === 'line' && s.railB.curve.type === 'line')
            || cylinderRails(s);
        if (!paper) notPaperFaces.push(face);
    }
    const open = new Set(openFaces.map(top));
    for (const f of notPaperFaces) open.delete(top(f));
    const result = new Set<Face>();
    if (open.size === 0) return result;
    for (const face of mesh.faces.values()) if (open.has(top(face))) result.add(face);
    return result;
}

/**
 * Whether `s` is a ruled face between two circular arcs of one radius on
 * one axis: a piece of a cylinder, which is paper rolled (developable).
 * The radii agree, the arcs' planes are parallel, and the line between
 * their centers runs along the axis, each to {@link APPROXIMATION_REL} of
 * the radius or {@link ANGULAR_RESOLUTION}.
 */
function cylinderRails(s: FaceSurface): boolean {
    if (s.kind !== 'ruled') return false;
    const a = s.railA.curve, b = s.railB.curve;
    if (a.type !== 'arc' || b.type !== 'arc') return false;
    const r = Math.max(a.radius, b.radius);
    if (!(r > 0) || Math.abs(a.radius - b.radius) > APPROXIMATION_REL * r) return false;
    if (a.normal.clone().cross(b.normal).length() > ANGULAR_RESOLUTION) return false;
    const offset = b.center.clone().sub(a.center);
    return offset.clone().cross(a.normal).length() <= APPROXIMATION_REL * r;
}

/**
 * Whether every half-edge has a twin and a face on both sides: a closed solid (an attached sheet, which `isMeshClosed` reads closed, is not).
 *
 * @internal
 */
export function everyHalfEdgeTwoFaced(mesh: HalfEdgeMesh): boolean {
    for (const h of mesh.halfEdges.values()) {
        if (h.face === null || !h.twin || h.twin.face === null) return false;
    }
    return true;
}

/**
 * The first half-edge on an open boundary that is not an attached sheet's:
 * no face of its own, a face on its twin's side, in a cover component
 * joined to no other through an edge with more than one use (ADR-110 D7:
 * a closed shell carrying a fin or a flange is closed). A wire (no face on
 * either side) is not a boundary. Rule 14 under `expectClosed`.
 * @internal
 */
export function firstOpenBoundary(mesh: HalfEdgeMesh): HalfEdge | null {
    let first: HalfEdge | null = null;
    for (const h of mesh.halfEdges.values()) {
        if (h.face === null && h.twin?.face) { first = h; break; }
    }
    if (first === null) return null;
    const ops = meshStoresRadialRing(mesh) ? radialEdgeOpsOrNull() : null;
    if (!ops) return first;
    for (const c of ops.coverComponents(mesh)) {
        if (c.closed || c.attached) continue;
        for (const h of c.halves) if (h.face === null && h.twin?.face) return h;
    }
    return null;
}
