// Guard for fuzz hunt bucket 0cd1dc38f7 (second cause), from the case a local
// fuzz hunt at seed 101 found (kernel/phase-2).
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: 0cd1dc38f7 -->
// The test fails if the case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "sequence": [
        {
            "opName": "addVertex",
            "args": [
                0,
                0,
                0
            ]
        },
        {
            "opName": "makeDevelopableBezierFace",
            "args": {
                "regime": "conic",
                "originX": 0,
                "originY": 3,
                "originZ": 0.000003,
                "offsetY": 0,
                "offsetZ": 0,
                "apexX": 0,
                "apexY": 0,
                "apexZ": 0,
                "conicScale": 0.7,
                "twist": 0
            }
        },
        {
            "opName": "makeFaceEdge",
            "args": {
                "aIdx": 577,
                "bIdx": 114
            }
        },
        {
            "opName": "splitEdge",
            "args": {
                "edgeIdx": 894,
                "pos": [
                    0,
                    0,
                    0
                ]
            }
        }
    ]
};

it("hunt bucket 0cd1dc38f7: splitEdge invariant-violation: Face <id>: trimmed-rail boundary vertex <id> is <n> off the face's surface (second cause)", async () => {
    await expectCleanReplay("kernel/phase-2", "0cd1dc38f7", CASE);
}, 120_000);
