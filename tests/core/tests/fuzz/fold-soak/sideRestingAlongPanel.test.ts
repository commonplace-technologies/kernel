/**
 * Fold hunt finds (buckets 984eb76450 and 49559cc264, `PanelContact`): a
 * fold that stopped where one panel's side came to rest along another
 * panel, the side lying almost in that panel's plane with one corner a
 * hair past it, read back as through. The coarser "through" check takes
 * a corner within its rest (`FOLD_CONTACT_THROUGH_REST`) of a plane as
 * on it. Snapping one corner of such a side onto the plane while the
 * other stays just past it moves where the side meets the plane far
 * along the side (the side is nearly in the plane), so the panel read as
 * crossing the other along its whole side, where read with its corners
 * where they stand it meets the plane only where the other panel ends.
 * `trianglesCross` now reads two triangles as through only when they
 * cross both with the corners snapped and with them where they stand.
 *
 * The cases are run 21's own batches rebuilt (`fc.sample` at the hunt's
 * batch seed): each was a pass-through on main before the fix.
 */
import { expect, it } from 'vitest';
import { FOLD_HUNT_TARGETS } from './huntTargets';
import type { FoldSequence } from './FoldFuzzer';

const CASES: FoldSequence[] = [
    // run 21 shard 0, round 2, case 41: miura 4×4 shift 0.4
    {"pattern":{"kind":"miura","nx":4,"ny":4,"shift":0.4},"steps":[{"op":"fold","crease":37,"degrees":-43,"followMarks":false,"contact":"stop","bend":true},{"op":"progress","progress":0.25,"contact":"stop","bend":true},{"op":"progress","progress":1,"contact":"stop","bend":true},{"op":"fold","crease":32,"degrees":52,"followMarks":true,"contact":"stop","bend":true},{"op":"fold","crease":51,"degrees":180,"followMarks":true,"contact":"stop","bend":true}]},
    // run 21 shard 4, round 36, case 89: miura 3×3 shift 0.6
    {"pattern":{"kind":"miura","nx":3,"ny":3,"shift":0.6},"steps":[{"op":"fold","crease":27,"degrees":-155,"followMarks":true,"contact":"stop","bend":true},{"op":"fold","crease":54,"degrees":-90,"followMarks":true,"contact":"stop","bend":false},{"op":"fold","crease":0,"degrees":180,"followMarks":true,"contact":"stop","bend":false},{"op":"mark","creases":[2,57,37,31],"kinds":[1,1,0],"degrees":180},{"op":"undo"}]},
    // run 21 shard 5, round 18, case 43: miura 3×2 shift 0.2
    {"pattern":{"kind":"miura","nx":3,"ny":2,"shift":0.2},"steps":[{"op":"progress","progress":1,"contact":"stop","bend":true},{"op":"fold","crease":57,"degrees":80,"followMarks":false,"contact":"stop","bend":true},{"op":"fold","crease":26,"degrees":-180,"followMarks":true,"contact":"stop","bend":false}]},
    // run 21 shard 9, round 36, case 98: miura 4×4 shift 0.2
    {"pattern":{"kind":"miura","nx":4,"ny":4,"shift":0.2},"steps":[{"op":"fold","crease":37,"degrees":-166,"followMarks":true,"contact":"stop","bend":false},{"op":"fold","crease":42,"degrees":98,"followMarks":false,"contact":"stop","bend":true},{"op":"fold","crease":48,"degrees":88,"followMarks":true,"contact":"pass","bend":true},{"op":"progress","progress":0.25,"contact":"pass","bend":true}]},
    // run 21 shard 10, round 37, case 87: waterbomb 2×2
    {"pattern":{"kind":"waterbomb","nx":2,"ny":2},"steps":[{"op":"mark","creases":[54,9,46,48,44,10,0,5,2],"kinds":[0,1,0,0,0,0,0,0,0,1],"degrees":45},{"op":"progress","progress":1,"contact":"stop","bend":false},{"op":"progress","progress":0.25,"contact":"stop","bend":true},{"op":"mark","creases":[26],"kinds":[0,0],"degrees":90}]},
    // run 21 shard 11, round 1, case 25: waterbomb 2×2
    {"pattern":{"kind":"waterbomb","nx":2,"ny":2},"steps":[{"op":"progress","progress":0.5,"contact":"stop","bend":true},{"op":"mark","creases":[50,6],"kinds":[0,1,0,1,0,1,1,1],"degrees":180},{"op":"progress","progress":1,"contact":"stop","bend":false}]},
    // run 21 shard 11, round 10, case 51: miura 3×4 shift 0.2
    {"pattern":{"kind":"miura","nx":3,"ny":4,"shift":0.2},"steps":[{"op":"fold","crease":19,"degrees":-164,"followMarks":true,"contact":"stop","bend":false},{"op":"file"},{"op":"progress","progress":1,"contact":"stop","bend":false},{"op":"fold","crease":3,"degrees":90,"followMarks":false,"contact":"stop","bend":true},{"op":"file"}]},
] as FoldSequence[];

it.each(CASES.map((c, i) => [i, c] as const))('a fold stopped with a side resting along a panel is not read through it (case %i)', async (_, c) => {
    const target = FOLD_HUNT_TARGETS[0];
    await target.setup();
    expect(await target.run(c)).toBeNull();
}, 120_000);
