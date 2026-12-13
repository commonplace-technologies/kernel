// Guard for fuzz hunt bucket 0886239d13, second cause: run-33 case cut at the fillet (step 5).
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: 0886239d13 -->
// It is `it.fails` while the bucket reproduces. The fix's PR flips it to `it`.
// The test fails if the case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "sequence": [
        {
            "opName": "addVertex",
            "args": [
                -1.0633972229866033e-19,
                -1.6757748126983643,
                -1.7711955205246932e-36
            ]
        },
        {
            "opName": "makeEdgeVertex",
            "args": {
                "baseIdx": 900,
                "pos": [
                    -6.368633092625437e-26,
                    -2.9658070417574157e-30,
                    4.263041019439697
                ]
            }
        },
        {
            "opName": "splitEdge",
            "args": {
                "edgeIdx": 343,
                "pos": [
                    0.0003623032825998962,
                    4.446317012490875e-12,
                    0.9835184216499329
                ]
            }
        },
        {
            "opName": "makeFaceEdge",
            "args": {
                "aIdx": 238,
                "bIdx": 36
            }
        },
        {
            "opName": "splitEdge",
            "args": {
                "edgeIdx": 320,
                "pos": [
                    1.2422027850789163e-08,
                    -6.220918447041868e-09,
                    -0.45442995429039
                ]
            }
        },
        {
            "opName": "filletEdgePair",
            "args": {
                "faceIdx": 828,
                "cornerIdx": 326,
                "radiusFrac": 0.07447115331888199
            }
        }
    ]
};

it("hunt bucket 0886239d13 (2): near-sliver quad, corner 1e-5 off the opposite side, filletEdgePair invariant-violation: Face <id>: half-edge <id> in loop has face=null instead of <id>", async () => {
    await expectCleanReplay("kernel/L1+L2", "0886239d13", CASE);
}, 120_000);
