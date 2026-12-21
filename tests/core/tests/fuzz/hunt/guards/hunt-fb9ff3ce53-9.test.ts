// Guard for fuzz hunt bucket fb9ff3ce53, the smallest cases runs 63 and 64
// hit (seed 57, verbs/frame) after the operand lengths became diameters.
// Both must replay clean.
import { it } from 'vitest';
import { expectCleanReplay } from '../guard';

// A loft with a twisted wall minus a box whose side holds the wall's
// bottom edge. The wall (a hyperbolic paraboloid) meets that side in the
// bottom edge and in a second line, crossing it at a node. Moved, the
// span of the second line next to the node was solved at a vanishing
// step from its end onto the bottom edge, 2.7e-4 away: the imprint read
// a crossing there, split the edge short of its vertex, and the exact
// engine refused. A span's point must now stay within reach of its
// nearer end.
const CASE_NODE_SLIDE: unknown = {"steps":[{"op":"loft","size":[3,1,1],"top":[1,-1,4],"turn":2,"circle":false},{"op":"net","size":[3,1,2],"turn":0},{"op":"combine","kind":"subtract","a":0,"b":0}]};

// The same shape larger: the wall's end ruling lies in the box's side, so
// the held-ruling residual is zero along it, and next to the node a
// bracket between the span's ends holds two roots and no sign change.
// Moved, no solve found the span's own root and the curve had no chart.
// The root nearest the linear guess is now found by a growing window.
const CASE_RULING_IN_FACE: unknown = {"steps":[{"op":"loft","size":[3,2,2],"top":[1,-2,4],"turn":2,"circle":false},{"op":"net","size":[3,5,2],"turn":0},{"op":"combine","kind":"subtract","a":0,"b":0}]};

it("hunt bucket fb9ff3ce53: combine frame: combine/frame:motion (span solved onto the other branch at a node)", async () => {
    await expectCleanReplay("verbs/frame", "fb9ff3ce53", CASE_NODE_SLIDE);
}, 120_000);

it("hunt bucket fb9ff3ce53: combine frame: combine/frame:motion (wall ruling lying in a box face)", async () => {
    await expectCleanReplay("verbs/frame", "fb9ff3ce53", CASE_RULING_IN_FACE);
}, 120_000);
