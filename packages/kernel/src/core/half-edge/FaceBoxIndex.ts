/**
 * The faces whose containment box ({@link faceContainmentBox}) holds a
 * point, for the `detectFace` enclosing-face scan (ADR-006 H2). That scan
 * runs once per closed loop and took every face's box afresh, walking every
 * face's loop: authoring N separate faces walked N² loops (4,000 triangles,
 * ~4 s). Here the boxes are kept between scans in a journaled grid
 * (`JournaledFaceGrid.ts`: never wrong, only slower; `null` when the caller
 * must scan every face), and the scan still tests each candidate with
 * `faceMayContainPoint` and `pointInFaceTrimmed`, in the order of
 * `mesh.faces`, so the first face that contains the point is the one the
 * full scan finds.
 *
 * **What is kept.** The containment box of every bounded face, curved
 * edges and rails included: each is read off the face's loop, its rails
 * and its vertex positions, all written through journaled setters. A face
 * with a rail off its own loop is not kept (a write to that rail names the
 * rail's faces, not this one), nor one whose box `faceContainmentBox`
 * declines: both are returned on every query and tested live.
 * @internal
 */
import type { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { faceContainmentBox } from './FacePrefilter';
import { hasRails } from './FaceSurface';
import { journaledFaceGrid } from './JournaledFaceGrid';

const GRID = journaledFaceGrid(keptBox);

/**
 * The faces of `mesh` that may contain `point` (module note), in the order
 * of `mesh.faces`, or `null` when the caller must scan every face.
 * @internal
 */
export function enclosingFaceCandidates(mesh: HalfEdgeMesh, point: Vector3): Face[] | null {
    return GRID.at(mesh, point);
}

/** The face's padded box when the journal covers it (module note), else `null`. */
function keptBox(f: Face): Float64Array | null {
    const s = f.surface;
    if (hasRails(s) && !(onLoop(s.railA, f) && onLoop(s.railB, f))) return null;
    const box = new Float64Array(6);
    return faceContainmentBox(f, box) ? box : null;
}

/** An edge of `f`'s loop, either half: a rail whose writes name `f`. */
function onLoop(rail: HalfEdge, f: Face): boolean {
    return rail.face === f || rail.twin?.face === f;
}
