/**
 * ADR-109 phase 4 test helpers. Not shipped (`*.testutil.ts`).
 */
import type { HalfEdgeMesh } from './HalfEdgeMesh';
import { attachWire, isDetachedWire } from './VertexRing';

/**
 * Thread every detached wire of `mesh` into the `.next` chains its ring
 * position puts it in: the representation free wires had before ADR-109
 * phase 4. For the tests that corrupt a wire's threading by hand to
 * exercise the bounded walkers; they build the fixture, call this, and
 * then corrupt the chain as they always did.
 *
 * @internal
 */
export function threadEveryWire(mesh: HalfEdgeMesh): void {
    const bound = mesh.loopWalkBound();
    for (const h of [...mesh.halfEdges.values()]) {
        if (isDetachedWire(h)) attachWire(h, bound, 'threadEveryWire');
    }
}
