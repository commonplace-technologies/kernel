// Guard for fuzz hunt bucket d51db0e2ea, tenth cause (seed-73 rerun, verbs/random).
// Two turned boxes, one standing on the other, are united with a cylinder
// lying along y whose wall crosses the upper box's bottom along a ruling.
// That ruling passes exactly through a corner of the lower box. The exact
// engine does not answer and the BSP result is re-fitted: the re-fit moves the wall's
// chord ends onto the ruling, so the bottom face's straight edge along the
// wall runs through that corner, a corner of the face's own outline. The
// kernel's measure of the loop was right, but no triangulation of a loop
// that touches itself is: the drawn surface held 0.3% more than the solid.
// The touch is now cut after the re-fit, as after the coplanar merge.
// The test fails if the case still fails, in this bucket or another.
//
// The exact engine now answers both unions. It had declined because the
// face 1.9e-7 rad off the cylinder's axis cuts it in an ellipse 1.3e7
// across: the Gram solve for a point's ellipse coordinates cancelled, so
// the seams split beside the corner, and the face's containment test read
// the short ellipse piece's cap on the wrong side of its chord, so a cut
// beside it read as outside the face.
import { expect, it } from 'vitest';
import { FuzzDocument, runStep, type VerbStep } from '../../verb-soak/VerbFuzzer';
import { expectCleanReplay } from '../guard';
import { huntTarget } from '../targets';

const CASE: unknown = {"steps":[{"op":"box","root":false,"at":[4,6,4],"size":[4,2,1],"turn":1,"jitter":3},{"op":"box","root":true,"at":[6,5,1],"size":[1,3,3],"turn":1,"jitter":0},{"op":"combine","kind":"unite","a":0,"b":0},{"op":"cylinder","root":false,"at":[3,2,6],"radius":5,"height":6,"axis":2,"wedge":0,"jitter":0},{"op":"combine","kind":"unite","a":0,"b":0}]};

it("hunt bucket d51db0e2ea (tenth cause): combine measure: kernel volume <n> but the surface encloses <n>", async () => {
    await expectCleanReplay("verbs/random", "d51db0e2ea", CASE);
}, 120_000);

it("hunt bucket d51db0e2ea (tenth cause): the exact engine answers both unions", async () => {
    await huntTarget('verbs/random').setup?.();
    const doc = new FuzzDocument();
    const engines: unknown[] = [];
    for (const step of (CASE as { steps: VerbStep[] }).steps) {
        const r = await runStep(doc, step);
        if (step.op === 'combine') engines.push((r?.result.value as { engine?: unknown } | undefined)?.engine);
    }
    expect(engines).toEqual(['exact', 'exact']);
}, 120_000);
