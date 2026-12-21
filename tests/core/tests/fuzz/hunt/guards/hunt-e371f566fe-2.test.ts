// Guard for fuzz hunt bucket e371f566fe, its third cause (run 21, after
// the second fix). The cases were rebuilt from the run's seeds and shrunk.
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: e371f566fe -->
// The test fails if a case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

// A skin across a square swept round a near-hairpin turn, whose walls cross themselves.
const CASE_1: unknown = {"steps":[{"op":"cylinder","root":false,"at":[0,0,0],"radius":1,"height":1,"axis":0,"wedge":2,"jitter":0},{"op":"box","root":false,"at":[0,0,0],"size":[1,1,1],"turn":0,"jitter":0},{"op":"sweep","size":1,"path":[[0,0,1],[0,0,1],[0,1,0]],"circle":false},{"op":"sweep","size":1,"path":[[0,0,1],[0,0,1],[0,0,1]],"circle":false},{"op":"sweep","size":1,"path":[[2,0,-1],[-3,0,2]],"circle":false},{"op":"skin","a":667,"b":101}]};

it("hunt bucket e371f566fe, third cause: a skin across a square swept round a near-hairpin turn, whose walls cross themselves", async () => {
    await expectCleanReplay("verbs/random", "e371f566fe", CASE_1);
}, 120_000);

// A skin between two straight edges on one line (no area).
const CASE_2: unknown = {"steps":[{"op":"box","root":true,"at":[2,4,2],"size":[2,1,2],"turn":1,"jitter":4},{"op":"box","root":false,"at":[1,0,3],"size":[5,3,1],"turn":2,"jitter":0},{"op":"combine","kind":"unite","a":0,"b":0},{"op":"skin","a":19,"b":357}]};

it("hunt bucket e371f566fe, third cause: a skin between two straight edges on one line (no area)", async () => {
    await expectCleanReplay("verbs/random", "e371f566fe", CASE_2);
}, 120_000);

// A skin within tolerance of a face it shares two edges with.
const CASE_3: unknown = {"steps":[{"op":"box","root":false,"at":[0,1,1],"size":[2,1,2],"turn":2,"jitter":0},{"op":"cylinder","root":true,"at":[1,4,2],"radius":4,"height":1,"axis":0,"wedge":3,"jitter":4},{"op":"combine","kind":"intersect","a":0,"b":0},{"op":"loft","size":[2,4,4],"top":[0,-1,1],"turn":3,"circle":false},{"op":"combine","kind":"subtract","a":1,"b":1},{"op":"skin","a":264,"b":55}]};

it("hunt bucket e371f566fe, third cause: a skin within tolerance of a face it shares two edges with", async () => {
    await expectCleanReplay("verbs/random", "e371f566fe", CASE_3);
}, 120_000);

// A skin whose ruling pinches to 1.5e-6 at a corner.
const CASE_4: unknown = {"steps":[{"op":"cylinder","root":false,"at":[0,0,0],"radius":1,"height":1,"axis":0,"wedge":1,"jitter":0},{"op":"push","face":200,"steps":-3,"reach":3},{"op":"skin","a":604,"b":163}]};

it("hunt bucket e371f566fe, third cause: a skin whose ruling pinches to 1.5e-6 at a corner", async () => {
    await expectCleanReplay("verbs/random", "e371f566fe", CASE_4);
}, 120_000);
