// Guard for fuzz hunt bucket eadf787efa (fourth cause), from the case a local
// fuzz hunt at seed 101 found on the third cause's fix (kernel/phase-2).
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: eadf787efa -->
// The test fails if the case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "sequence": [
        {
            "opName": "addVertex",
            "args": [
                0,
                1,
                0
            ]
        },
        {
            "opName": "makeDevelopableBezierFace",
            "args": {
                "regime": "conic",
                "originX": 0,
                "originY": 0,
                "originZ": 1,
                "offsetY": 0,
                "offsetZ": 0,
                "apexX": 0,
                "apexY": 0,
                "apexZ": 0,
                "conicScale": 0.8,
                "twist": 0
            }
        },
        {
            "opName": "makeFaceEdge",
            "args": {
                "aIdx": 203,
                "bIdx": 1
            }
        },
        {
            "opName": "addVoidShell",
            "args": {
                "minX": 1e-35,
                "minY": 0,
                "minZ": 0,
                "extX": 4,
                "extY": 0.7,
                "extZ": 2
            }
        },
        {
            "opName": "makeFaceEdge",
            "args": {
                "aIdx": 100,
                "bIdx": 665
            }
        },
        {
            "opName": "makeFaceEdge",
            "args": {
                "aIdx": 575,
                "bIdx": 366
            }
        }
    ]
};

it("hunt bucket eadf787efa: makeFaceEdge invariant-violation: Face <id>: innerLoops[<n>] vertex <id> falls outside outer loop (fourth cause)", async () => {
    await expectCleanReplay("kernel/phase-2", "eadf787efa", CASE);
}, 120_000);
