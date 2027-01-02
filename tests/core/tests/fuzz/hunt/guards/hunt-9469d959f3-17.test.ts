// Guard 17 for fuzz hunt bucket 9469d959f3 (a push refused because its result
// was not a valid solid). In all four cases the solid was already bad before
// the push. (a): a sheet drawn through the point where four curved faces meet
// had a face of no area cut into it (`CommitImprint.cornerTouch.test.ts`).
// (b) to (d): a sweep along a path with a run too short to miter folded over
// itself (`pathSweepVerb.shortRun.test.ts`).
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE_A: unknown = {"steps":[{"op":"revolve","inner":0,"width":3,"height":1,"degrees":90,"circle":true,"root":true,"at":[2,2]},{"op":"revolve","inner":1,"width":3,"height":3,"degrees":180,"circle":false,"root":true,"at":[2,3]},{"op":"box","root":true,"at":[5,0,0],"size":[3,1,1],"turn":1,"jitter":4},{"op":"push","face":260,"steps":5,"reach":0,"near":true},{"op":"combine","kind":"unite","a":33,"b":27},{"op":"push","face":173,"steps":-6,"reach":0,"near":true},{"op":"push","face":232,"steps":-1,"reach":0,"near":true}]};

const CASE_B: unknown = {"steps":[{"op":"cylinder","root":true,"at":[2,1,1],"radius":3,"height":3,"axis":0,"wedge":2,"jitter":4},{"op":"box","root":false,"at":[1,4,0],"size":[6,5,2],"turn":1,"jitter":3},{"op":"sweep","size":2,"path":[[0,-1,-1],[2,3,0]],"circle":true},{"op":"combine","kind":"subtract","a":1,"b":42},{"op":"imprint","a":453,"b":416},{"op":"push","face":216,"steps":2,"reach":1},{"op":"net","size":[6,6,2],"turn":1}]};

const CASE_C: unknown = {"steps":[{"op":"cylinder","root":true,"at":[2,1,6],"radius":3,"height":3,"axis":1,"wedge":3,"jitter":3},{"op":"box","root":false,"at":[6,1,6],"size":[2,4,2],"turn":2,"jitter":2},{"op":"sweep","size":3,"path":[[-1,0,1],[1,3,-3],[0,0,2]],"circle":true},{"op":"combine","kind":"subtract","a":27,"b":48},{"op":"push","face":56,"steps":1,"reach":0},{"op":"combine","kind":"unite","a":41,"b":1},{"op":"cylinder","root":false,"at":[3,3,3],"radius":5,"height":5,"axis":0,"wedge":3,"jitter":1},{"op":"push","face":318,"steps":5,"reach":0},{"op":"push","face":342,"steps":-2,"reach":1},{"op":"box","root":true,"at":[1,4,4],"size":[4,4,5],"turn":0,"jitter":1},{"op":"combine","kind":"unite","a":0,"b":37}]};

const CASE_D: unknown = {"steps":[{"op":"box","root":true,"at":[1,0,2],"size":[4,5,1],"turn":1,"jitter":3},{"op":"box","root":true,"at":[0,6,1],"size":[4,4,4],"turn":1,"jitter":2},{"op":"combine","kind":"intersect","a":58,"b":1},{"op":"sweep","size":2,"path":[[0,-3,-1],[1,-2,0]],"circle":false},{"op":"mirror","solid":49,"axis":2,"by":[-1,4,2],"copy":true,"gap":1},{"op":"combine","kind":"unite","a":59,"b":5},{"op":"sweep","size":2,"path":[[-3,1,-1],[3,1,0],[-2,0,-1]],"circle":true},{"op":"combine","kind":"intersect","a":58,"b":54},{"op":"push","face":243,"steps":1,"reach":1},{"op":"loft","size":[4,2,1],"top":[2,-2,1],"turn":3,"circle":true},{"op":"combine","kind":"subtract","a":55,"b":30},{"op":"loft","size":[1,4,3],"top":[1,-1,2],"turn":1,"circle":true}]};

it("hunt bucket 9469d959f3 (17a): push suspect-refusal: push/cannot-build (a sheet drawn through a corner of four curved faces left a face of no area)", async () => {
    await expectCleanReplay("verbs/revolve-push", "9469d959f3", CASE_A);
}, 240_000); // 75 s on a CI runner, over 120 s on a busy one

it("hunt bucket 9469d959f3 (17b): push suspect-refusal: push/cannot-build (a sweep along a path with a short run)", async () => {
    await expectCleanReplay("verbs/random", "9469d959f3", CASE_B);
}, 120_000);

it("hunt bucket 9469d959f3 (17c): push suspect-refusal: push/cannot-build (a sweep along a path with a short run)", async () => {
    await expectCleanReplay("verbs/frame", "9469d959f3", CASE_C);
}, 120_000);

it("hunt bucket 9469d959f3 (17d): push suspect-refusal: push/cannot-build (a sweep along a path with a short run)", async () => {
    await expectCleanReplay("verbs/frame", "9469d959f3", CASE_D);
}, 120_000);
