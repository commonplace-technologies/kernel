/**
 * Test helper: write a curve record the way the kernel does
 * (`EdgeCurveCopy.ts`): copy it, write the copy, assign the copy to every
 * half-edge that held the record. For tests that hold a record and not
 * its edge (a fixture that bends a curve to test a validator rule).
 */
import type { EdgeCurve } from './EdgeCurve';
import { copyCurveRecord } from './EdgeCurveCopy';
import type { HalfEdgeMesh } from './HalfEdgeMesh';
import { setEdgeCurve } from './RadialRingCore';

/**
 * The new record, written by `write`, on every half-edge that held `record`.
 * @internal
 */
export function rewriteCurveRecord<C extends EdgeCurve>(mesh: HalfEdgeMesh, record: C, write: (copy: C) => void): C {
    const copy = copyCurveRecord(record);
    write(copy);
    for (const h of mesh.halfEdges.values()) if (h.curve === record) setEdgeCurve(h, copy);
    return copy;
}
