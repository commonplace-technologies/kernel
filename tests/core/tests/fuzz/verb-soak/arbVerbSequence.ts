/**
 * fast-check arbitraries for the verb fuzzer's steps (`VerbFuzzer.ts`).
 * Args are grid indices and small integers, independent of the document,
 * so a sequence replays the same everywhere and shrinks toward small,
 * on-grid operands (`jitter` 0, `turn` 0).
 * @internal
 */
import * as fc from 'fast-check';
import type { VerbStep } from './VerbFuzzer';
import { JITTER } from './VerbFuzzer';
import { arbMoreStep, arbSessionStep } from './moreSteps';

const cell = fc.integer({ min: 0, max: 6 });
const at = fc.tuple(cell, cell, cell);
const len = fc.integer({ min: 1, max: 6 });
const jitter = fc.integer({ min: 0, max: JITTER.length - 1 });
const index = fc.nat({ max: 64 });

const box = fc.record({
    op: fc.constant('box' as const), root: fc.boolean(), at, size: fc.tuple(len, len, len),
    turn: fc.nat({ max: 3 }), jitter,
});
const cylinder = fc.record({
    op: fc.constant('cylinder' as const), root: fc.boolean(), at, radius: len, height: len,
    axis: fc.nat({ max: 2 }), wedge: fc.nat({ max: 3 }), jitter,
});
const circle = fc.boolean();
const revolve = fc.record({
    op: fc.constant('revolve' as const), inner: fc.integer({ min: 0, max: 3 }), width: len, height: len,
    degrees: fc.constantFrom(90, 180, 270, 360), circle,
});
const step = fc.integer({ min: -3, max: 3 });
const sweep = fc.record({
    op: fc.constant('sweep' as const), size: fc.integer({ min: 1, max: 3 }),
    path: fc.array(fc.tuple(step, step, step).filter(([x, y, z]) => x !== 0 || y !== 0 || z !== 0), { minLength: 1, maxLength: 3 }),
    circle,
});
const loftStep = fc.record({
    op: fc.constant('loft' as const), size: fc.tuple(len, len, len),
    top: fc.tuple(fc.integer({ min: -2, max: 2 }), fc.integer({ min: -2, max: 2 }), fc.integer({ min: 1, max: 4 })),
    turn: fc.nat({ max: 3 }), circle,
});
const push = fc.record({
    op: fc.constant('push' as const), face: fc.nat({ max: 512 }),
    steps: fc.integer({ min: -6, max: 6 }), reach: fc.nat({ max: 3 }),
});
const combine = fc.record({
    op: fc.constant('combine' as const), kind: fc.constantFrom('unite' as const, 'subtract' as const, 'intersect' as const),
    a: index, b: index,
});
const move = fc.record({
    op: fc.constant('move' as const), solid: index, turn: fc.nat({ max: 3 }),
    by: fc.tuple(fc.integer({ min: -4, max: 4 }), fc.integer({ min: -4, max: 4 }), fc.integer({ min: -4, max: 4 })),
    // One in eight a scale, which Move refuses (`not-rigid`).
    scale: fc.nat({ max: 7 }).map((n) => n === 7),
});
const mirrorStep = fc.record({
    op: fc.constant('mirror' as const), solid: index, axis: fc.nat({ max: 3 }),
    by: fc.tuple(fc.integer({ min: -4, max: 4 }), fc.integer({ min: -4, max: 4 }), fc.integer({ min: -4, max: 4 })),
    copy: fc.boolean(), gap: fc.nat({ max: 2 }),
});
const offset = fc.record({
    op: fc.constant('offset' as const), mode: fc.constantFrom('move' as const, 'wall' as const, 'inset' as const),
    face: fc.nat({ max: 512 }), steps: fc.integer({ min: -6, max: 6 }), reach: fc.nat({ max: 3 }),
});
const edge = fc.nat({ max: 1024 });
const skinStep = fc.record({ op: fc.constant('skin' as const), a: edge, b: edge });
const imprint = fc.record({ op: fc.constant('imprint' as const), a: fc.nat({ max: 512 }), b: fc.nat({ max: 512 }) });
const foldStep = fc.record({
    op: fc.constant('fold' as const), size: fc.tuple(fc.integer({ min: 2, max: 6 }), len, fc.constant(0)),
    crease: fc.nat({ max: 4 }), degrees: fc.constantFrom(-180, -120, -90, -45, -1e-3, 30, 90, 150, 180),
});
const netStep = fc.record({
    op: fc.constant('net' as const), size: fc.tuple(fc.integer({ min: 1, max: 6 }), fc.integer({ min: 1, max: 6 }), fc.integer({ min: 1, max: 6 })),
    turn: fc.nat({ max: 3 }),
});
const undo = fc.constant({ op: 'undo' as const });

/**
 * One step, weighted toward what makes and edits solids: volumes first,
 * then Booleans and pushes, the profile, mesh and sheet verbs less often.
 * The Booleans are all in-mesh (`combine`): an application's scene
 * Booleans, which place a result in a scene, are the application's to fuzz.
 * @internal
 */
const arbVerbStep: fc.Arbitrary<VerbStep> = fc.oneof(
    { weight: 4, arbitrary: box },
    { weight: 2, arbitrary: cylinder },
    { weight: 1, arbitrary: revolve },
    { weight: 1, arbitrary: sweep },
    { weight: 1, arbitrary: loftStep },
    { weight: 6, arbitrary: combine },
    { weight: 1, arbitrary: move },
    { weight: 1, arbitrary: mirrorStep },
    { weight: 5, arbitrary: push },
    { weight: 2, arbitrary: offset },
    { weight: 1, arbitrary: skinStep },
    { weight: 1, arbitrary: imprint },
    { weight: 1, arbitrary: foldStep },
    { weight: 1, arbitrary: netStep },
    { weight: 1, arbitrary: undo },
);

/**
 * A step of any verb: {@link arbVerbStep}, or about one time in six a verb
 * `moreSteps.ts` runs (added after the testing audit of 1 January 2027).
 */
const arbAnyVerbStep: fc.Arbitrary<VerbStep> = fc.oneof(
    { weight: 29, arbitrary: arbVerbStep },
    { weight: 6, arbitrary: arbMoreStep },
);

/**
 * A verb sequence. It starts with two volumes, so the first Boolean or push
 * has operands. `more` mixes in the verbs of `moreSteps.ts` (the hunt's
 * `verbs/random` does; the pull-request property and the nightly gate
 * keep the verbs they began with, so a find there waits for its fix
 * thread instead of turning them red).
 * @internal
 */
export function arbVerbSequence(maxLength = 10, opts: { more?: boolean } = {}): fc.Arbitrary<VerbStep[]> {
    const solid = fc.oneof({ weight: 2, arbitrary: box }, { weight: 1, arbitrary: cylinder });
    return fc
        .tuple(solid, solid, fc.array(opts.more ? arbAnyVerbStep : arbVerbStep, { minLength: 1, maxLength }))
        .map(([a, b, rest]) => [a, b, ...rest] as VerbStep[]);
}

/**
 * A long session: two volumes, then `minLength` to `maxLength` steps of
 * every verb, with undo, redo, save and reload mixed in (about one step in
 * eight), as a person works on one model for an hour and saves as they go.
 * @internal
 */
export function arbVerbSession(minLength = 100, maxLength = 300): fc.Arbitrary<VerbStep[]> {
    const solid = fc.oneof({ weight: 2, arbitrary: box }, { weight: 1, arbitrary: cylinder });
    const step = fc.oneof({ weight: 7, arbitrary: arbAnyVerbStep }, { weight: 1, arbitrary: arbSessionStep as fc.Arbitrary<VerbStep> });
    return fc
        .tuple(solid, solid, fc.array(step, { minLength, maxLength }))
        .map(([a, b, rest]) => [a, b, ...rest] as VerbStep[]);
}

/** A revolve in the root's mesh, about a z axis on the grid, beside the shells there. */
const rootRevolve = fc.record({
    op: fc.constant('revolve' as const), inner: fc.integer({ min: 0, max: 3 }), width: len, height: len,
    degrees: fc.constantFrom(90, 180, 270, 360), circle, root: fc.constant(true),
    at: fc.tuple(cell, cell),
});
const nearPush = push.map((s) => ({ ...s, near: true }));
const nearOffset = offset.map((s) => ({ ...s, near: true }));

/**
 * A revolve-adjacent push sequence: one or two revolves (in the root's
 * mesh or a Context of their own), up to two solids beside them, then
 * pushes, pulls and Offset modes on the faces next to a revolve's
 * (`near`), with the odd push anywhere, Boolean or undo between them.
 * @internal
 */
export function arbRevolvePushSequence(): fc.Arbitrary<VerbStep[]> {
    const revolveAny = fc.oneof({ weight: 2, arbitrary: rootRevolve }, { weight: 1, arbitrary: revolve });
    const neighbor = fc.oneof({ weight: 3, arbitrary: box }, { weight: 1, arbitrary: cylinder }, { weight: 1, arbitrary: rootRevolve });
    const edit = fc.oneof(
        { weight: 6, arbitrary: nearPush },
        { weight: 3, arbitrary: nearOffset },
        { weight: 1, arbitrary: push },
        { weight: 1, arbitrary: combine },
        { weight: 1, arbitrary: undo },
    );
    return fc
        .tuple(revolveAny, fc.array(neighbor, { maxLength: 2 }), fc.array(edit, { minLength: 1, maxLength: 5 }))
        .map(([r, around, edits]) => [r, ...around, ...edits] as VerbStep[]);
}
