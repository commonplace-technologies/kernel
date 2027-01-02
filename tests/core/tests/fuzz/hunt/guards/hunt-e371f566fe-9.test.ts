// Guard for fuzz hunt bucket e371f566fe (run 117 case).
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: e371f566fe -->
// Skin between two opposite sides of a twisted face (two triangles merged out
// of one plane): its rulings are the face's other two sides, so the skin would
// lie on that face (rule 36b). Refused as the flat case is.
// The test fails if the case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        { "op": "merge", "a": 0, "b": 1 },
        { "op": "skin", "a": 1, "b": 1 }
    ]
};

it("hunt bucket e371f566fe: skin postcondition-refused: skin/postcondition-refused (run 117)", async () => {
    await expectCleanReplay("verbs/session", "e371f566fe", CASE);
}, 120_000);
