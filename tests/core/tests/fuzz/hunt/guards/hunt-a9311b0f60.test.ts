// Guard for fuzz hunt bucket a9311b0f60 (hunt run 81, verbs/frame): a push crash.
// A push onto the part's back deleted a swept part; its sweep record, naming the gone vertices,
// was saved but skipped on load, so the state written in place did not read as its load.
// Issue: the open `fuzz-hunt` issue whose body carries <!-- fuzz-hunt-bucket: a9311b0f60 -->
// The test fails if the case still fails, in this bucket or another.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {
    "steps": [
        {
            "op": "box",
            "root": false,
            "at": [
                6,
                3,
                3
            ],
            "size": [
                5,
                1,
                6
            ],
            "turn": 0,
            "jitter": 0
        },
        {
            "op": "box",
            "root": false,
            "at": [
                5,
                0,
                6
            ],
            "size": [
                4,
                6,
                4
            ],
            "turn": 1,
            "jitter": 0
        },
        {
            "op": "sweep",
            "size": 2,
            "path": [
                [
                    -1,
                    -3,
                    2
                ]
            ],
            "circle": false
        },
        {
            "op": "fold",
            "size": [
                6,
                2,
                0
            ],
            "crease": 4,
            "degrees": -0.001
        },
        {
            "op": "sweep",
            "size": 3,
            "path": [
                [
                    -2,
                    2,
                    -3
                ],
                [
                    -1,
                    0,
                    -2
                ],
                [
                    1,
                    -1,
                    1
                ]
            ],
            "circle": true
        },
        {
            "op": "skin",
            "a": 285,
            "b": 857
        },
        {
            "op": "cylinder",
            "root": true,
            "at": [
                1,
                3,
                4
            ],
            "radius": 4,
            "height": 6,
            "axis": 0,
            "wedge": 1,
            "jitter": 4
        },
        {
            "op": "box",
            "root": false,
            "at": [
                2,
                5,
                0
            ],
            "size": [
                1,
                2,
                3
            ],
            "turn": 2,
            "jitter": 0
        },
        {
            "op": "skin",
            "a": 569,
            "b": 15
        },
        {
            "op": "push",
            "face": 15,
            "steps": -4,
            "reach": 1
        }
    ]
};

it('hunt a9311b0f60: replays clean', async () => {
    await expectCleanReplay('verbs/frame', 'a9311b0f60', CASE);
}, 120_000);
