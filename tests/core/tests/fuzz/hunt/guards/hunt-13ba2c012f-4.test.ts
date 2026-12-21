// Guard for fuzz hunt bucket 13ba2c012f (fourth cause), the case left by the seed-81 hunt rerun of the third.
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: 13ba2c012f -->
// A Skin from the top arc of a 270-degree wedge to a vertical edge of a box has rulings that cross, and
// near the arc's far end they turn tangent to it: the skin folds over along the arc, leaving it on one
// side of the wedge's top and wall before the fold and on the other side after. It took a use of the arc
// anyway (the crossing test read only a smooth change of side), so the ring's order held on part of the
// edge; a later imprint of the skin with the top split the arc there and the gate refused the ring. A
// face that folds over along the edge it joins is now read as folding over there: the skin is not joined
// to the arc but keeps its own copy of it, a separate sheet with the self-crossing warning
// (`verb-soak/skinFoldsOverEdge.test.ts`).
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        { "op": "box", "root": true, "at": [0, 1, 0], "size": [3, 5, 4], "turn": 0, "jitter": 0 },
        { "op": "cylinder", "root": false, "at": [0, 3, 1], "radius": 4, "height": 3, "axis": 1, "wedge": 0, "jitter": 3 },
        { "op": "cylinder", "root": true, "at": [5, 2, 0], "radius": 2, "height": 1, "axis": 0, "wedge": 3, "jitter": 0 },
        { "op": "skin", "a": 402, "b": 4 },
        { "op": "combine", "kind": "unite", "a": 0, "b": 0 },
        { "op": "box", "root": true, "at": [0, 0, 0], "size": [1, 1, 1], "turn": 0, "jitter": 0 },
        { "op": "box", "root": true, "at": [0, 0, 0], "size": [1, 1, 1], "turn": 0, "jitter": 0 },
        { "op": "imprint", "a": 366, "b": 510 }
    ]
};

it("hunt bucket 13ba2c012f (fourth cause): imprint postcondition-refused: imprint/postcondition-refused", async () => {
    await expectCleanReplay("verbs/random", "13ba2c012f", CASE);
}, 120_000);
