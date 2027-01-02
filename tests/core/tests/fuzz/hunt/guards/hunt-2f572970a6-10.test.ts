// Guard for fuzz hunt bucket 2f572970a6, tenth case: hunt run of 2 Jan 2027, verbs/survey.
// Two boxes and a skin sheet 4,400 km from the origin; a push joined the boxes, and putting the
// sheet back read its match band as 1e-6 of the distance from the origin (4.4 units), so it laid
// the sheet's edges on result edges half a unit off and merged their corners: faces bent out of plane.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

const CASE: unknown = {"steps":[{"op":"box","root":true,"at":[2,1,2],"size":[3,1,4],"turn":0,"jitter":0},{"op":"box","root":true,"at":[0,0,2],"size":[3,2,1],"turn":0,"jitter":0},{"op":"skin","a":0,"b":8},{"op":"push","face":28,"steps":4,"reach":2}],"place":{"scale":1,"origin":[487146,4398257,1609]}};

it('hunt bucket 2f572970a6 (2 Jan case): push postcondition-refused', async () => {
    await expectCleanReplay('verbs/survey', '2f572970a6', CASE);
}, 120_000);
