/**
 * Copyright 2026 Commonplace Technologies, LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import type { HalfEdge } from './HalfEdgeMesh';
import { FACE_PLANARITY_REL, planarityBand, scaleFor } from '../math/ScaleRelativeTolerance';
import { collectVertexRing } from './VertexRing';

/**
 * Whether straight edges already run along the chord of `curve`, from one of
 * its ends to the other. The curve and those edges bound a flat region, which
 * is what the draw closed: a skew loop that goes round by a corner off the
 * curve's plane is not.
 * @internal
 */
export function chordIsDrawn(curve: HalfEdge, bound: number): boolean {
    const from = curve.twin?.vertex;
    if (!from || from === curve.vertex) return false;
    const end = curve.vertex.position;
    const tol = planarityBand(scaleFor([from.position, end]), FACE_PLANARITY_REL);
    let at = from;
    for (let left = end.distanceTo(at.position); at !== curve.vertex;) {
        const dir = end.clone().sub(at.position).normalize();
        const next = collectVertexRing(at, bound, 'chordIsDrawn').find((h) => {
            if (h.curve.type !== 'line') return false;
            const step = h.vertex.position.clone().sub(at.position);
            return step.dot(dir) > tol && step.cross(dir).length() <= tol
                && h.vertex.position.distanceTo(end) < left;
        });
        if (!next) return false;
        at = next.vertex;
        left = end.distanceTo(at.position);
    }
    return true;
}
