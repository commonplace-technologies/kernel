// Guard for fuzz hunt bucket 04c2391a37 (regrain postcondition-refused), from the hunt run of 2027-01-02.
// Regrain made the curved rails of a swept circle's wall its rulings, which must be straight
// (validator rule 7b). A face whose rails are curved now has one grain only (`railsCanBeRulings`).
// The test fails if the case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const SWEEP = { "op": "sweep", "size": 1, "path": [[1, 0, 0], [0, 0, -1], [0, 0, 1]], "circle": true };

it("hunt bucket 04c2391a37: regrain postcondition-refused: flip", async () => {
    await expectCleanReplay("verbs/frame", "04c2391a37", { "steps": [SWEEP, { "op": "regrain", "kind": 0, "face": 0 }] });
}, 120_000);

it("hunt bucket 04c2391a37: regrain postcondition-refused: propagate", async () => {
    await expectCleanReplay("verbs/frame", "04c2391a37", { "steps": [SWEEP, { "op": "regrain", "kind": 1, "face": 0 }] });
}, 120_000);

it("hunt bucket 04c2391a37: regrain postcondition-refused: rationalize", async () => {
    await expectCleanReplay("verbs/frame", "04c2391a37", { "steps": [SWEEP, { "op": "regrain", "kind": 2, "face": 0 }] });
}, 120_000);
