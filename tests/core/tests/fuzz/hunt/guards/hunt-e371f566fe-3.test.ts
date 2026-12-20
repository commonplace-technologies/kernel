// Guard for fuzz hunt bucket e371f566fe, its fourth cause (run 24, after
// the third fix). The case was rebuilt from the run's seeds (verbs/frame,
// shard 7, round 10) and shrunk.
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: e371f566fe -->
// The test fails if a case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

// A skin between opposite edges of a lone flat rectangle (a revolve's profile, the revolve undone):
// the quad lies on the rectangle's back, wound the other way.
const CASE_SHRUNK: unknown = {"steps":[{"op":"revolve","inner":0,"width":1,"height":1,"degrees":1,"circle":false},{"op":"undo"},{"op":"skin","a":0,"b":1}]};

it("hunt bucket e371f566fe, fourth cause: a skin between opposite edges of a lone flat rectangle", async () => {
    await expectCleanReplay("verbs/random", "e371f566fe", CASE_SHRUNK);
}, 120_000);

// The run's case as found, cut at its Skin.
const CASE_FOUND: unknown = {"steps": [{"op": "box", "root": true, "at": [1, 2, 4], "size": [3, 1, 3], "turn": 3, "jitter": 4}, {"op": "cylinder", "root": true, "at": [5, 6, 5], "radius": 2, "height": 4, "axis": 1, "wedge": 0, "jitter": 4}, {"op": "box", "root": true, "at": [0, 5, 5], "size": [6, 1, 3], "turn": 2, "jitter": 1}, {"op": "revolve", "inner": 1, "width": 1, "height": 3, "degrees": 270, "circle": false}, {"op": "undo"}, {"op": "combine", "kind": "subtract", "a": 0, "b": 59}, {"op": "skin", "a": 747, "b": 595}]};

it("hunt bucket e371f566fe, fourth cause: the run 24 case as found", async () => {
    await expectCleanReplay("verbs/frame", "e371f566fe", CASE_FOUND);
}, 240_000);
