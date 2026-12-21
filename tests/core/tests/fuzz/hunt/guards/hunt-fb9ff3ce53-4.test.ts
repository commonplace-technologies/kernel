// Guard for fuzz hunt bucket fb9ff3ce53: the case hunt run 39 hit on main,
// shrunk on that run's shards, and two a replay of that run's seed found on
// the first fix. They must replay clean.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

// A box united with a half cylinder that touches it at one corner: the
// cylinder's rim arc runs tangent to the box's edge there, a jitter of 1e-9
// into the box, so it crosses the box's side at two points 3.7e-5 apart. In
// some frames the imprint cut that stretch as a seam the two solids only
// touch along, a line on the box and an arc on the cylinder; the join of the
// two edges as two uses read edges of one kind only, so the exact engine
// refused, the fallback failed, and the union was refused in that frame.
const CASE_TANGENT_RIM_AT_CORNER: unknown = {"steps":[{"op":"box","root":false,"at":[4,4,2],"size":[1,1,1],"turn":3,"jitter":0},{"op":"cylinder","root":false,"at":[2,2,2],"radius":4,"height":2,"axis":1,"wedge":1,"jitter":2},{"op":"combine","kind":"unite","a":0,"b":0}]};

it("hunt bucket fb9ff3ce53: combine frame: combine/frame:motion (rim arc tangent to a box edge at a shared corner)", async () => {
    await expectCleanReplay("verbs/frame", "fb9ff3ce53", CASE_TANGENT_RIM_AT_CORNER);
}, 120_000);

// Two revolves sharing a circle, united: a stretch of it 1.5e-5 long is cut
// on each side, and in some frames one side's corner, where the circle meets
// a profile arc, was solved 1.6e-8 inside the circle, past validator rule
// 26's band; the vertex could not move (another arc ends there), so the
// exact engine refused and the fallback failed in that frame. It now takes
// the gap as its tolerance.
const CASE_CORNER_OFF_SHARED_CIRCLE: unknown = {"steps": [{"op": "cylinder", "root": true, "at": [0, 2, 4], "radius": 1, "height": 3, "axis": 1, "wedge": 2, "jitter": 2}, {"op": "box", "root": false, "at": [6, 3, 1], "size": [6, 5, 1], "turn": 1, "jitter": 2}, {"op": "push", "face": 193, "steps": 2, "reach": 1}, {"op": "revolve", "inner": 2, "width": 3, "height": 6, "degrees": 270, "circle": true}, {"op": "combine", "kind": "intersect", "a": 34, "b": 2}, {"op": "combine", "kind": "unite", "a": 50, "b": 1}, {"op": "combine", "kind": "unite", "a": 6, "b": 12}, {"op": "combine", "kind": "intersect", "a": 22, "b": 64}, {"op": "box", "root": true, "at": [5, 1, 2], "size": [5, 1, 4], "turn": 0, "jitter": 1}, {"op": "combine", "kind": "unite", "a": 31, "b": 43}]};

it("hunt bucket fb9ff3ce53: combine frame: combine/frame:motion (corner a hair off a circle two revolves share)", async () => {
    await expectCleanReplay("verbs/frame", "fb9ff3ce53", CASE_CORNER_OFF_SHARED_CIRCLE);
    // Ten steps replayed in every frame take about 96 s on a hosted runner.
}, 240_000);

// A solid inside a cylinder, its wall on the cylinder's, subtracted from it:
// in the unmoved frame the imprint cut one arc of its outline onto the
// cylinder's wall twice, on two vertices 4e-16 apart, and the copy's loose
// end kept the outline from closing, so the exact engine refused and the
// fallback committed a faceted sliver where every moved frame gave nothing.
const CASE_ARC_CUT_TWICE: unknown = {"steps": [{"op": "cylinder", "root": true, "at": [2, 6, 4], "radius": 5, "height": 4, "axis": 1, "wedge": 0, "jitter": 2}, {"op": "cylinder", "root": true, "at": [5, 6, 0], "radius": 6, "height": 6, "axis": 1, "wedge": 3, "jitter": 2}, {"op": "cylinder", "root": false, "at": [2, 5, 6], "radius": 3, "height": 1, "axis": 1, "wedge": 3, "jitter": 4}, {"op": "combine", "kind": "intersect", "a": 4, "b": 4}, {"op": "combine", "kind": "intersect", "a": 62, "b": 53}, {"op": "combine", "kind": "subtract", "a": 34, "b": 14}]};

it("hunt bucket fb9ff3ce53: combine frame: combine/frame:motion (outline arc cut twice on a coincident wall)", async () => {
    await expectCleanReplay("verbs/frame", "fb9ff3ce53", CASE_ARC_CUT_TWICE);
}, 120_000);
