// Guard for fuzz hunt bucket 93cfbdc164 (second cause), from the case a local
// fuzz hunt at seed 101 found (kernel/phase-2).
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: 93cfbdc164 -->
// The test fails if the case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "sequence": [
        {
            "opName": "addVoidShell",
            "args": {
                "minX": 0,
                "minY": 0,
                "minZ": 0,
                "extX": 1,
                "extY": 1,
                "extZ": 2
            }
        },
        {
            "opName": "addVertex",
            "args": [
                0,
                0,
                0
            ]
        },
        {
            "opName": "addVertex",
            "args": [
                0,
                0,
                0
            ]
        },
        {
            "opName": "makeEdgeVertex",
            "args": {
                "baseIdx": 0,
                "pos": [
                    0,
                    -1,
                    0
                ]
            }
        },
        {
            "opName": "splitEdge",
            "args": {
                "edgeIdx": 550,
                "pos": [
                    0,
                    0,
                    0
                ]
            }
        },
        {
            "opName": "extrudeFace",
            "args": {
                "faceIdx": 1,
                "distance": -2e-10
            }
        },
        {
            "opName": "addPolygonPrismShell",
            "args": {
                "n": 6,
                "radius": 3,
                "height": 1,
                "cx": 0,
                "cy": 0,
                "cz": 0
            }
        },
        {
            "opName": "makeFaceEdge",
            "args": {
                "aIdx": 0,
                "bIdx": 100
            }
        }
    ]
};

it("hunt bucket 93cfbdc164: makeFaceEdge apply-threw: verticesNearDraw in adoptSketchPlane@ClusterAdoption.ts (second cause)", async () => {
    await expectCleanReplay("kernel/phase-2", "93cfbdc164", CASE);
}, 120_000);
