/**
 * The shared check of `tests/core/refusals/`: a call refused with the
 * code it names, a sentence for the user, and the model left as it was.
 *
 * Each file here is named after the verb it calls (`loft.test.ts`,
 * `draw.circle.test.ts`), and each case's title starts with the code it
 * produces and a colon: `census.test.ts` reads both to know which of a
 * verb's refusal codes a test has produced.
 */
import { expect } from 'vitest';
import { Model, draw, loadModel, query, saveModel } from '@commonplace-technologies/kernel';

/**
 * The model's mesh as saved, without its version stamp: equal before and after a refusal.
 * @internal
 */
export function meshText(model: Model): string {
    const { version: _version, ...rest } = saveModel(model) as unknown as { version?: string };
    return JSON.stringify(rest);
}

interface Refusable {
    readonly ok: boolean;
    readonly error?: { readonly code: string; readonly message: string };
}

/**
 * Run `call` on `model` and check it refuses with `code`: not ok, a
 * sentence to show, and the model as it was before the call.
 * @internal
 */
export async function refuses<R extends Refusable>(model: Model, code: string, call: (model: Model) => Promise<R> | R): Promise<R> {
    const before = meshText(model);
    const r = await call(model);
    expect(r.error?.code, r.error?.message).toBe(code);
    expect(r.ok).toBe(false);
    expect(r.error?.message.length).toBeGreaterThan(10);
    expect(meshText(model)).toBe(before);
    return r;
}

/**
 * A model holding one face bounded by two straight edges between the same
 * two corners, at x = 1, z = 0 and z = 2 in the plane y = 0. No verb
 * draws one; a file can hold one, and loading accepts it.
 * @internal
 */
export async function twoCornerFace(): Promise<{ model: Model; faceId: string }> {
    const drawn = new Model();
    await draw.arc(drawn, { start: [1, 0, 0], through: [2, 0, 1], end: [1, 0, 2] });
    await draw.arc(drawn, { start: [1, 0, 0], through: [1.5, 0, 1], end: [1, 0, 2] });
    const doc = saveModel(drawn) as unknown as { mesh: { halfEdges: { curve: unknown }[] } };
    for (const h of doc.mesh.halfEdges) h.curve = { type: 'line' };
    const loaded = loadModel(doc);
    if (!loaded.ok) throw new Error(`load refused: ${loaded.error.message}`);
    const faces = query(loaded.model).faceIds();
    expect(faces).toHaveLength(1);
    expect(query(loaded.model).face(faces[0])!.outline).toHaveLength(2);
    return { model: loaded.model, faceId: faces[0] };
}
