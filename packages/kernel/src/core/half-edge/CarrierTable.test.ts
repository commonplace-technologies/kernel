/**
 * A table's saved arrays are built from those of the table it came from,
 * record by record. An undo or redo written in place keeps the live
 * table's order but saves as the step's arrays, which may stand in
 * another order; the next save must not put records by place then.
 */
import { describe, expect, it } from 'vitest';
import { CarrierTable, carrierTableFromJSON, carrierTableInPlace, carrierTableToJSON, type Carrier } from './CarrierTable';

const plane = (id: string, offset: number) => ({ id, kind: 'plane', normal: [0, 0, 1], offset });

describe('carrierTableToJSON after an undo written in place', () => {
    it('saves each record under its own id when the step saved another order', () => {
        const live = carrierTableFromJSON({
            carriers: [plane('a', 0), plane('b', 1), plane('c', 2)],
            carrierOfFace: [{ id: 'fa', carrier: 'a' }, { id: 'fb', carrier: 'b' }, { id: 'fc', carrier: 'c' }],
        });
        carrierTableToJSON(live);
        // The step's arrays: the same records, in another order, and no change.
        const none = { set: new Map(), removed: new Set<string>(), reorder: false };
        const step = {
            carriers: [plane('c', 2), plane('a', 0), plane('b', 1)],
            carrierOfFace: [{ id: 'fc', carrier: 'c' }, { id: 'fa', carrier: 'a' }, { id: 'fb', carrier: 'b' }],
            carrierOfHalfEdge: [],
        };
        const undone = carrierTableInPlace(live, step, { carriers: none, carrierOfFace: none, carrierOfHalfEdge: none });
        // The next edit moves plane `a`.
        const moved = new Map<string, Carrier>(undone.carriers);
        moved.set('a', { ...(undone.carriers.get('a') as Carrier & { kind: 'plane' }), offset: 5 });
        const next = new CarrierTable(moved, undone.ofFace, undone.ofHalfEdge, undone);
        const saved = carrierTableToJSON(next) as { carriers: { id: string; offset: number }[] };
        expect(saved.carriers.map((r) => r.id).sort()).toEqual(['a', 'b', 'c']);
        expect(saved.carriers.find((r) => r.id === 'a')?.offset).toBe(5);
        expect(saved.carriers.find((r) => r.id === 'c')?.offset).toBe(2);
    });
});
