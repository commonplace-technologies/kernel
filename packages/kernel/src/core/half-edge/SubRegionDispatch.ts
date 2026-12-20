/**
 * ADR-026 G3 / ADR-078 — sub-region offset dispatch helper (kernel-side).
 *
 * Canonical home for the inscribed-face detector. It used to live in
 * a host tool, but ADR-078's `planOffset` classifier
 * is a kernel function (`packages/kernel/src/core/half-edge/`) and the kernel layer must
 * not import from `tools/`. The logic is pure topology inspection, so it
 * belongs here; host code now re-exports this module
 * for back-compat with existing tool / test imports.
 *
 * When the extrude tool / `planOffset` picks a face that's actually an
 * INSCRIBED face (its outer loop is one of a HOST face's inner loops),
 * the canonical authoring path is `extrudeFaceSubRegionBump(host,
 * hostFace, innerLoopHalfEdge, distance)` — a kernel-native one-shot
 * that translates the inscribed face's vertices, authors side strips
 * between the original and translated positions, and leaves everything
 * else alone.
 *
 * The detection criterion: the user-drawn loop is fully contained in an
 * existing face's interior and shares no boundary edges with that face.
 * In half-edge terms, every outer-loop half-edge of the inscribed face
 * has a twin that's part of ANOTHER face's inner loop.
 */

import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { isAdmissibleLoopLength } from './ShortCurvedLoop';

/**
 * Information needed to dispatch a sub-region bump:
 *  - `hostFace`: the face that carries the inner loop bounding the
 *    inscribed sub-region.
 *  - `innerLoopHalfEdge`: a half-edge on the host's inner loop.
 *    `extrudeFaceSubRegionBump` accepts any half-edge on the loop;
 *    we pick the loop's start half-edge as a stable anchor.
 *
 * Returned by {@link detectSubRegionDispatch} when the picked face
 * qualifies. Null otherwise.
 *
 * @since 2026-Q2
 * @stability experimental
 * @experimental — stable-by target: 2027-Q1
 */
export interface SubRegionDispatch {
    /** The face that carries the inner loop bounding the region. */
    hostFace: Face;
    /** A half-edge on the host's inner loop. */
    innerLoopHalfEdge: HalfEdge;
}

/**
 * Returns dispatch info iff `face`'s outer loop is identical to ONE
 * inner loop on a single host face — i.e. `face` is the inscribed
 * face of a host's hole. Returns `null` otherwise.
 *
 * Conservative checks (all must hold):
 *  1. `face` has at least 3 outer-loop half-edges — or 1–2 when every
 *     one is curved (ADR-026 4c-0: an imprinted monogon circle).
 *  2. `face` has no inner loops itself (recursive inscriptions are
 *     out of scope; the kernel helper also rejects them).
 *  3. Every outer-loop half-edge's twin has a non-null face, and
 *     all twins share the SAME face. That face is the host.
 *  4. The set of twin half-edges matches one of the host's inner
 *     loops EXACTLY (same count, same half-edge identities).
 *
 * The "same face for every twin" check rules out coplanar-pair
 * cases that don't go through inner-loop topology (e.g. two side-
 * by-side squares sharing one edge); those are NOT sub-regions and
 * route through `planOffset`'s solid/sketch branches instead.
 *
 * @since 2026-Q2
 * @stability experimental
 * @experimental — stable-by target: 2027-Q1
 */
export function detectSubRegionDispatch(
    mesh: HalfEdgeMesh,
    face: Face,
): SubRegionDispatch | null {
    if (face.innerLoops.length > 0) return null;
    if (!face.outerLoop) return null;

    const outerHalfEdges = mesh.getFaceHalfEdges(face, 'outer');
    // ADR-026 4c-0: a short CURVED loop (an imprinted monogon circle, a
    // two-arc lens) is a genuine inscribed sub-region too.
    if (!isAdmissibleLoopLength(outerHalfEdges)) return null;

    // All outer-loop twins must point to the same host face.
    let hostFace: Face | null = null;
    const twinIds = new Set<string>();
    for (const he of outerHalfEdges) {
        const twin = he.twin;
        if (!twin) return null;
        if (!twin.face) return null;
        if (twin.face === face) return null;
        if (hostFace === null) {
            hostFace = twin.face;
        } else if (twin.face !== hostFace) {
            return null;
        }
        twinIds.add(twin.id);
    }
    if (!hostFace) return null;
    if (hostFace.innerLoops.length === 0) return null;

    // The twin set must exactly match one of the host's inner loops.
    for (let li = 0; li < hostFace.innerLoops.length; li++) {
        const loopEdges = mesh.getFaceHalfEdges(hostFace, li);
        if (loopEdges.length !== twinIds.size) continue;
        let match = true;
        for (const he of loopEdges) {
            if (!twinIds.has(he.id)) {
                match = false;
                break;
            }
        }
        if (match) {
            return { hostFace, innerLoopHalfEdge: loopEdges[0] };
        }
    }

    return null;
}
