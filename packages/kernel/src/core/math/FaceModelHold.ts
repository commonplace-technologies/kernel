/**
 * A scope in which faces stand still, so a face's model, once read, is
 * handed back without its key being written again (`FaceModelCache.ts`).
 *
 * The cache checks every read against the face's content key, which is
 * the face's every value written out: on a face of thousands of edges
 * that is tens of thousands of values a read, and past the key's limit
 * the face is not kept at all and is read afresh each time. A caller that
 * casts many rays at faces it does not change (the push's check of where
 * its cutter runs in air, one ray per wall sample against every face:
 * ABC 00060833's 2,917-edge face, read on every ray) holds the models for
 * as long as it reads. Nothing in the scope may change a face.
 *
 * Kept free of imports, so a caller in any chunk can open a scope.
 * @internal
 */

/** The models held in the open scope, per face, per `faces` map they were read with. */
let held: Map<object, Array<{ faces: unknown; model: unknown }>> | null = null;

/** The records checked once in the open scope (see {@link heldChecked}). */
let checked: WeakSet<object> | null = null;

/**
 * Run `read` with face models held: a face read twice in it is read once.
 * `read` must change no face. Nested scopes are one scope.
 * @internal
 */
export function holdingFaceModels<T>(read: () => T): T {
    if (held) return read();
    held = new Map();
    checked = new WeakSet();
    try {
        return read();
    } finally {
        held = null;
        checked = null;
    }
}

/**
 * The model held for `face` read with `faces`, if a scope is open and
 * holds one.
 * @internal
 */
export function heldFaceModel(face: object, faces: unknown): unknown {
    return held?.get(face)?.find((k) => k.faces === faces)?.model;
}

/**
 * Hold `model` for `face` read with `faces`, when a scope is open.
 * @internal
 */
export function holdFaceModel(face: object, faces: unknown, model: unknown): void {
    if (!held) return;
    const list = held.get(face);
    if (list) list.push({ faces, model }); else held.set(face, [{ faces, model }]);
}

/**
 * Is a scope open?
 * @internal
 */
export function inHoldingScope(): boolean {
    return held !== null;
}

/**
 * Has `record` (a curve a face's surface is read through) been checked
 * against what was prepared from it in the open scope? Faces stand still
 * in a scope, and so do the records their surfaces hold: a record checked
 * once is not read through again.
 * @internal
 */
export function heldChecked(record: object): boolean {
    return checked?.has(record) ?? false;
}

/**
 * Note `record` as checked, when a scope is open.
 * @internal
 */
export function holdChecked(record: object): void {
    checked?.add(record);
}
