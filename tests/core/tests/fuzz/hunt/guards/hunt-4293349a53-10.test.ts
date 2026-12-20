// Guard for fuzz hunt bucket 4293349a53, the smallest case run 57 hit on
// main after the run-51 fixes. It must replay clean.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

// A box intersected with a cylinder lying along it, the box's side 7e-7
// above the cylinder's lowest line: the side cuts a strip 2.4e-3 wide off
// the wall, deeper than nothing by less than the weld. The box's edge
// across the strip at its end is a chord of the wall's circle whose sag
// (7e-7) the weld hides, so it is a seam, but the wall had no edge under
// it: a straight seam across a cylinder's rulings was not imprinted (its
// pieces would not be carried by the rails), and the intersection was
// refused in every frame (`imprint:point-touch`), the fallback closing in
// the swapped order only. The wall now takes its own circle through the
// chord's ends, parallel to its rails.
const CASE_CHORD_ON_WALL: unknown = {"steps":[{"op":"box","root":false,"at":[2,0,0],"size":[4,1,2],"turn":0,"jitter":3},{"op":"cylinder","root":false,"at":[1,2,1],"radius":4,"height":5,"axis":1,"wedge":0,"jitter":0},{"op":"combine","kind":"intersect","a":0,"b":0}]};

it("hunt bucket 4293349a53: combine frame: combine/frame:order (chord of a cylinder's circle across its rulings)", async () => {
    await expectCleanReplay("verbs/frame", "4293349a53", CASE_CHORD_ON_WALL);
}, 120_000);
