// Guard for fuzz hunt bucket 4293349a53, the smallest case run 73 hit on
// main. It must replay clean.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

// A cylinder lying on its side whose end rim touches a sloped face at its
// top, 1e-9 into it, united with the solid: the imprint cut the touch as a
// chord 2e-4 long on the face and as nothing on the rim, a wire that found
// no partner, and the union was refused in one order and kept two solids
// touching in the other. A wire on one operand only, where the solids only
// touch, is taken out: both orders keep the two solids, touching.
const CASE_RUN73: unknown = {"steps":[{"op":"box","root":true,"at":[2,2,5],"size":[3,4,4],"turn":0,"jitter":0},{"op":"cylinder","root":false,"at":[3,6,1],"radius":6,"height":1,"axis":2,"wedge":0,"jitter":2},{"op":"skin","a":564,"b":230},{"op":"push","face":309,"steps":-4,"reach":0},{"op":"combine","kind":"unite","a":0,"b":0}]};

it("hunt bucket 4293349a53: combine frame: combine/frame:order (run 73)", async () => {
    await expectCleanReplay("verbs/frame", "4293349a53", CASE_RUN73);
}, 120_000);
