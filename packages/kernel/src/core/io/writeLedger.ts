/**
 * The ledger a file writer returns: the same record the readers keep,
 * from the other side. What went into the file as it is, what changed on
 * the way out, and what the format could not hold. The model itself is
 * never changed by a write, so nothing written is lost from it.
 */
import type { LedgerEntry } from './generated-import/ledger';
import type { LengthUnit } from '../kernelShapes';
import { say, sentences } from '../messages/say';

/**
 * A writer's ledger entry: the stage is `write`.
 * @internal
 */
export const writeEntry = (e: Omit<LedgerEntry, 'stage'>): LedgerEntry => ({ stage: 'write', ...e });
const entry = writeEntry;

/**
 * The ledger of an STL write.
 * @internal
 */
export function stlWriteLedger(triangles: number, skippedFaces: number, unit: LengthUnit): LedgerEntry[] {
    const L: LedgerEntry[] = [
        entry({ effect: 'changed', subject: 'faces', reversible: 'from-source', detail: sentences(say('ledger.write.triangles', { triangles })) }),
        entry({ effect: 'lost', subject: 'surfaces', reversible: 'from-source', detail: sentences(say('ledger.write.stl-holds-triangles')) }),
    ];
    if (skippedFaces > 0) {
        L.push(entry({ effect: 'lost', subject: 'faces', count: skippedFaces, reversible: 'from-source', detail: sentences(say('ledger.write.faces-no-triangles')) }));
    }
    L.push(entry({ effect: 'kept', subject: 'units', reversible: 'exact', detail: sentences(say('ledger.write.units', { unit: `term.unit-${unit}` })) }));
    return L;
}

/**
 * The ledger of a 3MF write: the triangles, the surfaces and edges 3MF
 * cannot hold, the faces that gave none, the models that are not closed
 * and so went in as surfaces, how many colors were written, and the unit.
 * @internal
 */
export function threeMfWriteLedger(triangles: number, skippedFaces: number, openModels: number, colors: number, unit: LengthUnit): LedgerEntry[] {
    const L: LedgerEntry[] = [
        entry({ effect: 'changed', subject: 'faces', reversible: 'from-source', detail: sentences(say('ledger.write.triangles', { triangles })) }),
        entry({ effect: 'lost', subject: 'surfaces', reversible: 'from-source', detail: sentences(say('ledger.write.3mf-holds-triangles')) }),
    ];
    if (skippedFaces > 0) {
        L.push(entry({ effect: 'lost', subject: 'faces', count: skippedFaces, reversible: 'from-source', detail: sentences(say('ledger.write.faces-no-triangles')) }));
    }
    if (openModels > 0) {
        L.push(entry({ effect: 'changed', subject: 'models', count: openModels, reversible: 'from-source', detail: sentences(say('ledger.write.3mf-open-surfaces')) }));
    }
    if (colors > 0) L.push(entry({ effect: 'kept', subject: 'colors', count: colors, reversible: 'exact', detail: sentences(say('ledger.write.3mf-colors')) }));
    L.push(entry({ effect: 'kept', subject: 'units', reversible: 'exact', detail: sentences(say('ledger.write.units', { unit: `term.unit-${unit}` })) }));
    return L;
}

/**
 * The ledger of an OBJ write: the triangles, the surfaces and edges OBJ
 * cannot hold, the faces that gave none, the colors written as materials,
 * and the unit.
 * @internal
 */
export function objWriteLedger(triangles: number, skippedFaces: number, colors: number, unit: LengthUnit): LedgerEntry[] {
    const L: LedgerEntry[] = [
        entry({ effect: 'changed', subject: 'faces', reversible: 'from-source', detail: sentences(say('ledger.write.triangles', { triangles })) }),
        entry({ effect: 'lost', subject: 'surfaces', reversible: 'from-source', detail: sentences(say('ledger.write.obj-holds-triangles')) }),
    ];
    if (skippedFaces > 0) {
        L.push(entry({ effect: 'lost', subject: 'faces', count: skippedFaces, reversible: 'from-source', detail: sentences(say('ledger.write.faces-no-triangles')) }));
    }
    if (colors > 0) L.push(entry({ effect: 'kept', subject: 'colors', count: colors, reversible: 'exact', detail: sentences(say('ledger.write.obj-materials')) }));
    L.push(entry({ effect: 'kept', subject: 'units', reversible: 'exact', detail: sentences(say('ledger.write.units', { unit: `term.unit-${unit}` })) }));
    return L;
}

/**
 * The ledger of a FOLD write: what its note says could not go in as it
 * is, if anything.
 * @internal
 */
export function foldWriteLedger(note: string | undefined, unit: LengthUnit): LedgerEntry[] {
    const L: LedgerEntry[] = [];
    if (note) L.push(entry({ effect: 'changed', subject: 'creases', reversible: 'from-source', detail: note }));
    L.push(entry({ effect: 'kept', subject: 'units', reversible: 'exact', detail: sentences(say('ledger.write.units', { unit: `term.unit-${unit}` })) }));
    return L;
}

/**
 * The ledger of a glTF write: the triangles, the surfaces and edges glTF
 * cannot hold, the faces that gave none, the colors written as materials,
 * the turn from Z up to Y up, and the unit (meters, which glTF fixes).
 * @internal
 */
export function gltfWriteLedger(triangles: number, skippedFaces: number, colors: number): LedgerEntry[] {
    const L: LedgerEntry[] = [
        entry({ effect: 'changed', subject: 'faces', reversible: 'from-source', detail: sentences(say('ledger.write.triangles', { triangles })) }),
        entry({ effect: 'lost', subject: 'surfaces', reversible: 'from-source', detail: sentences(say('ledger.write.gltf-holds-triangles')) }),
    ];
    if (skippedFaces > 0) {
        L.push(entry({ effect: 'lost', subject: 'faces', count: skippedFaces, reversible: 'from-source', detail: sentences(say('ledger.write.faces-no-triangles')) }));
    }
    if (colors > 0) L.push(entry({ effect: 'kept', subject: 'colors', count: colors, reversible: 'exact', detail: sentences(say('ledger.write.gltf-materials')) }));
    L.push(entry({ effect: 'changed', subject: 'axes', reversible: 'exact', detail: sentences(say('ledger.write.gltf-y-up')) }));
    L.push(entry({ effect: 'kept', subject: 'units', reversible: 'exact', detail: sentences(say('ledger.write.units', { unit: 'term.unit-m' })) }));
    return L;
}
