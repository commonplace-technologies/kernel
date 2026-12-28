/**
 * The parts of a host mesh a push works on: the closed shell a face is
 * on, and the closed shells a composer carve takes with the open geometry
 * beside them put back after.
 */
import { findSolidShells, meshUnionOfParts, sketchPartOf, solidPartOf } from './DisjointShells';
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { meshStoresRadialRing, requireRadialEdgeOps } from './RadialRingCore';
import { isShiftableFreeform } from './FreeformShift';
import { offsetFaceNormal } from './OffsetFaceBoundary';
import type { OffsetPlan } from './OffsetPlan';
import type { AttachedSheetSplit } from './RadialEdgeOps';

/**
 * Faces of the closed shell reachable from `start` by walking twins —
 * the component `closeBottomFromNullFaceLoop` just sealed. Bounded by
 * the mesh's own face count; `reverseFaceWindingByComponent` throws if
 * the set is not a closed manifold, so an open result cannot be flipped.
 * @internal
 */
export function collectShellFaces(start: HalfEdge): Face[] {
    const faces = new Set<Face>();
    const stack: HalfEdge[] = [start];
    while (stack.length > 0) {
        const he = stack.pop()!;
        const f = he.face;
        if (!f || faces.has(f)) continue;
        faces.add(f);
        // Holes too: a holed slab's hole walls are reached only across them.
        for (const loop of [f.outerLoop!, ...f.innerLoops]) {
            let cur: HalfEdge = loop, steps = 0;
            do { if (cur.twin?.face && !faces.has(cur.twin.face)) stack.push(cur.twin); cur = cur.next!; } while (cur !== loop && ++steps < 100_000);
        }
    }
    return [...faces];
}

/**
 * The closed shells of `host` a composer carve takes, and how to put the
 * rest of `host` back beside its result: `host` itself when it has no open
 * geometry, or when `face` is not on a closed shell (a sheet's face is
 * carved as before).
 *
 * The composer takes closed shells only. Open geometry beside the pushed
 * face's solid (a sheet body a STEP file places in the part, as NIST STC 07
 * AP242-e3 does; a sketch) is carried over to the result as it is, as a
 * Boolean carries it (ADR-110 D7). Composed with it, manifold refused the
 * whole host as non-manifold.
 * `split`: the sheets joined to a shell's edge, when the host stores
 * radial rings, for a carve that cuts them too (`carveSheetsCutBy`).
 * @internal
 */
export function closedShellsBeside(host: HalfEdgeMesh, face: Face): { shells: HalfEdgeMesh; carry: (result: HalfEdgeMesh) => HalfEdgeMesh; split?: AttachedSheetSplit } {
    const unchanged = { shells: host, carry: (result: HalfEdgeMesh) => result };
    const split = findSolidShells(host);
    if (!split.hasSketch || !split.solids.some((s) => s.has(face.id))) return unchanged;
    if (meshStoresRadialRing(host)) {
        // Sheets joined to a shell's edge are joined again where the result keeps that edge.
        const ops = requireRadialEdgeOps('carvePocketIntoSolid');
        const parts = ops.splitAttachedSheets(host);
        return { shells: parts.shells, carry: (result) => ops.carryAttachedSheets(result, [parts]).mesh, split: parts };
    }
    const sketch = sketchPartOf(host, split.solids);
    return {
        shells: solidPartOf(host, split.solids),
        carry: (result) => (sketch ? meshUnionOfParts(result, [sketch]) : result),
    };
}

/**
 * Whether `face` lies on an open sheet: some edge of the faces joined to
 * it across edges has no face on its other side. Such a face has no
 * solid behind it. A face with no neighbor at all is a sketch
 * (`isSketchFace`), handled before this is asked.
 * @internal
 */
export function onOpenSheet(mesh: HalfEdgeMesh, face: Face): boolean {
    const seen = new Set<Face>([face]);
    const stack: Face[] = [face];
    while (stack.length > 0) {
        const f = stack.pop()!;
        for (const h of mesh.getFaceHalfEdges(f, 'all')) {
            const across = h.twin?.face;
            if (!across || !mesh.faces.has(across.id)) return true;
            if (!seen.has(across)) { seen.add(across); stack.push(across); }
        }
    }
    return false;
}

/**
 * An inward push planned as a carve (`composer-carve`, `through-cut`) of a
 * face on an open sheet (a surface read open, Thingi10K 2026-11-19): there
 * is no solid behind the face to carve, and the composer takes closed
 * shells only (it refused the sheet as non-manifold). The push grows a
 * segment behind the face instead, as an outward push grows one in front;
 * a sliding move (`translate`) is kept as planned. A freeform face grows
 * its segment by the shift that moves it out, run the other way; any other
 * curved face's carve keeps its own refusal (a grown segment of a NURBS
 * band is not built: problem model 2026-10-31-periodic-band).
 * @internal
 */
export function carveOnOpenSheetGrows(mesh: HalfEdgeMesh, face: Face, plan: OffsetPlan): OffsetPlan {
    if ((plan.kind !== 'composer-carve' && plan.kind !== 'through-cut') || !(plan.distance < 0)) return plan;
    const flat = face.surface.kind === 'planar';
    if ((!flat && !isShiftableFreeform(face)) || !onOpenSheet(mesh, face)) return plan;
    if (flat) return { kind: 'grow', distance: plan.distance };
    return { kind: 'patch-push', distance: plan.distance, by: offsetFaceNormal(mesh, face).normalize().multiplyScalar(plan.distance) };
}
