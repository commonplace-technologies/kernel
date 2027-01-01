/**
 * English sentences for the draw verbs' refusals (`draw.*`).
 * @internal
 */
import type { MessageCatalog } from '../say';

/**
 * The draw verbs' English entries.
 * @internal
 */
export const DRAW_EN = {
    'point-touch': {
        message: 'The outline stays as lines: it meets a solid only at a corner.',
        detail: 'Draw it apart from the solid, or along one of its edges.',
        note: 'Notice from Rectangle and a closed Line: the outline closes, but one of its corners is a corner of a solid, and a face there would make that corner non-manifold (ADR-034, ADR-110 ruling 5), so no face is made.',
    },
    'invalid-operands#not-finite': {
        message: 'Every coordinate must be a finite number.',
        note: 'invalid-operands: a point given to a draw verb has a coordinate that is not a number, or is infinite.',
    },
    'collinear-points': {
        message: 'The three points are in a line, so they make no arc.',
    },
    'zero-chord': {
        message: 'The two ends are the same point.',
        note: 'An arc or curve whose start and end coincide.',
    },
    'zero-normal': {
        message: 'The normal has no length.',
        note: 'A direction given as the plane\'s normal is the zero vector.',
    },
    'zero-radius': {
        message: 'The start is on the center.',
        note: 'Center-Radius Arc: the start point is the center, so the arc has no radius.',
    },
    'start-off-plane': {
        message: 'The start is not in the arc\'s plane, the plane through the center square to the normal.',
    },
    'zero-sweep': {
        message: 'The sweep is zero.',
    },
    'full-turn': {
        message: 'A whole turn is a circle.',
        detail: 'Draw it with Circle.',
    },
    'draw.rectangle/invalid-operands': {
        message: '.input {$why :string} .match $why both {{Give the corners, or the origin, x axis, normal, width and depth, not both.}} frame {{Give the corners, or all of the origin, x axis, normal, width and depth.}} * {{Every number must be finite.}}',
        note: 'why: both (both forms given), frame (part of the second form missing), or not-finite.',
        params: { why: 'text' },
    },
    'degenerate-rectangle': {
        message: '.input {$why :string} .match $why normal {{The normal has no length.}} axis {{The x axis runs along the normal.}} * {{A side has no length.}}',
        note: 'why: side (a side of length zero), normal (a zero normal) or axis (the x axis along the normal).',
        params: { why: 'text' },
    },
    'not-a-rectangle': {
        message: 'The corners are not a rectangle.',
        detail: 'Give four corners in one plane, with opposite sides equal and right angles.',
    },
    'degenerate-height': {
        message: 'A height of {$height :distance} raises nothing.',
        params: { height: 'distance' },
    },
    'degenerate-base': {
        message: '.input {$why :string} .match $why normal {{The sector\'s normal has no length.}} radius {{The sector has no radius: its rim is on its center.}} * {{The base corners enclose no area.}}',
        note: 'why: area (the four corners enclose nothing), normal or radius (of a circular sector base).',
        params: { why: 'text' },
    },
    'non-planar-base': {
        message: 'The base corners do not lie on one plane.',
    },
    'rim-off-plane': {
        message: 'The rim is not in the plane through the center, square to the normal.',
    },
    'invalid-sweep': {
        message: 'A sweep of {$degrees :number maximumFractionDigits=1}° is not between 0° and 360°.',
        params: { degrees: 'number' },
    },
    'draw.line/invalid-operands': {
        message: '.input {$why :string} .match $why closed {{A closed polyline needs at least three points.}} * {{Every coordinate must be a finite number.}}',
        note: 'why: closed (fewer than three points for a closed polyline) or not-finite.',
        params: { why: 'text' },
    },
    'zero-length-segment': {
        message: '.input {$why :string} .match $why closes {{Segment {$segment :integer} ends where it starts.}} * {{Segment {$segment :integer} has no length.}}',
        note: 'segment: the segment\'s number, counted from 1. why: closes (it ends at its own start) or short.',
        params: { why: 'text', segment: 'number' },
    },
    'unknown-face': {
        message: 'There is no face {$face} in the model.',
        params: { face: 'id' },
    },
    'not-a-ruled-host': {
        message: 'Face {$face} is neither a ruled face nor a trimmed-rail wall.',
        params: { face: 'id' },
    },
    'unknown-edge': {
        message: 'There is no edge {$edge} in the model.',
        params: { edge: 'id' },
    },
    'degenerate-face': {
        message: 'That face has no plane to draw in.',
    },
    'normal-off-host': {
        message: 'The normal is not the face\'s normal.',
        note: 'A circle drawn on a given face with a normal that does not match the face.',
    },
    'center-off-host': {
        message: 'The center is not in the face\'s plane.',
    },
    'start-off-circle': {
        message: 'The start is not on the circle.',
        detail: 'Give a point the radius away from the center, in the circle\'s plane, or on the wall when the circle is drawn on one.',
    },
    'radius-too-small': {
        message: '.input {$which :string} .match $which first {{The first semi-axis must be at least {$min :distance} long in the ellipse\'s plane.}} second {{The second semi-axis must be at least {$min :distance}.}} * {{The radius must be at least {$min :distance}.}}',
        note: 'min: the smallest size the model can draw. which: radius (a circle), first or second (an ellipse\'s semi-axes).',
        params: { which: 'text', min: 'distance' },
    },
    'unsupported-host': {
        message: 'A circle cannot be drawn on that curved face.',
    },
    'draw.ellipse/host-kind-unsupported': {
        message: 'An ellipse cannot be drawn on a curved wall.',
        detail: 'Draw a circle there, or the ellipse on a flat face.',
    },
} as const satisfies MessageCatalog;
