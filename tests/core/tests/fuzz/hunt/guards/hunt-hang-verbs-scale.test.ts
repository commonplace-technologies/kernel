// Guard for fuzz hunt bucket hang-verbs-scale (fuzz hunt run log).
// The test fails if the case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {"steps": [{"op": "cylinder", "root": true, "at": [6, 3, 4], "radius": 1, "height": 4, "axis": 0, "wedge": 0, "jitter": 1}, {"op": "cylinder", "root": true, "at": [2, 6, 1], "radius": 3, "height": 4, "axis": 0, "wedge": 0, "jitter": 1}, {"op": "net", "size": [4, 6, 4], "turn": 2}, {"op": "cylinder", "root": false, "at": [1, 1, 3], "radius": 5, "height": 6, "axis": 2, "wedge": 3, "jitter": 0}, {"op": "combine", "kind": "unite", "a": 11, "b": 32}, {"op": "patch", "size": [2, 5], "lift": [0, 1, 0, -1], "divide": true, "nudge": true}, {"op": "box", "root": false, "at": [0, 5, 1], "size": [1, 4, 6], "turn": 2, "jitter": 0}, {"op": "fold", "size": [3, 4, 0], "crease": 2, "degrees": 30}, {"op": "sweep", "size": 3, "path": [[3, -1, -3], [3, -1, -2]], "circle": true}, {"op": "combine", "kind": "subtract", "a": 26, "b": 11}], "place": {"scale": 1000}};

it("hunt bucket hang-verbs-scale: verbs/scale hang: case ran past the shard timeout", async () => {
    await expectCleanReplay("verbs/scale", "hang-verbs-scale", CASE);
}, 120_000);
