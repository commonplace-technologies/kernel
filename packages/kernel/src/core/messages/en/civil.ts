/**
 * English sentences for kernel-civil's refusals: an alignment's design
 * parameters that cannot be built, and a distance or station past its
 * ends. A field a sentence names is the input's own field name, which
 * stays as written in every language.
 * @internal
 */
import type { MessageCatalog } from '../say';

/**
 * kernel-civil's English entries.
 * @internal
 */
export const CIVIL_EN = {
    // The alignment as a whole.
    'civil.no-horizontal': { message: 'The alignment has no horizontal segments.' },
    'civil.zero-length': { message: 'The alignment has zero length.' },
    'civil.rail-head-distance': { message: 'The rail head distance must be greater than zero.' },
    'civil.not-finite': {
        message: '{$field} is not a finite number.',
        note: "field: the input's field name, as written in code (startStation, distanceAlong, point[0]).",
        params: { field: 'id' },
    },
    'civil.not-finite#segment': {
        message: 'In segment {$segment :integer}, {$field} is not a finite number.',
        note: "segment: the segment's index, counted from 0. field: the input's field name, as written in code.",
        params: { segment: 'number', field: 'id' },
    },

    // Distances and stations.
    'civil.outside': {
        message: 'A distance along of {$distance :number maximumFractionDigits=3} is outside the alignment, which runs from 0 to {$length :number maximumFractionDigits=3}.',
        params: { distance: 'number', length: 'number' },
    },
    'civil.outside-vertical': {
        message: 'A distance along of {$distance :number maximumFractionDigits=3} is outside the vertical alignment.',
        params: { distance: 'number' },
    },
    'civil.no-vertical': { message: 'This alignment has no vertical alignment, so it has no height.' },
    'civil.cant-too-large': {
        message: 'At a distance along of {$distance :number maximumFractionDigits=3}, the cant difference is larger than the rail head distance.',
        params: { distance: 'number' },
    },

    // Segments.
    'civil.unknown-kind': {
        message: '.input {$part :string} .match $part cant {{Segment {$segment :integer} is a cant segment of kind {$kind}, which this package does not read.}} vertical {{Segment {$segment :integer} is a vertical segment of kind {$kind}, which this package does not read.}} * {{Segment {$segment :integer} is a horizontal segment of kind {$kind}, which this package does not read.}}',
        note: "part: cant, vertical or horizontal. segment: the segment's index, counted from 0. kind: the IFC 4.3 kind, as written in the file.",
        params: { part: 'text', segment: 'number', kind: 'id' },
    },
    'civil.unknown-kind#parent-curve': {
        message: 'A segment is cut from a curve of kind {$kind}, which this package does not read.',
        note: 'kind: the parent curve kind, as written in code.',
        params: { kind: 'id' },
    },
    'civil.negative-length': {
        message: 'Segment {$segment :integer} has a negative length.',
        note: "segment: the segment's index, counted from 0.",
        params: { segment: 'number' },
    },
    'civil.negative-length#horizontal': {
        message: 'Segment {$segment :integer} has a negative horizontal length.',
        note: "segment: the segment's index, counted from 0.",
        params: { segment: 'number' },
    },
    'civil.constant-radius': {
        message: '.input {$as :string} .match $as arc {{Segment {$segment :integer} is a {$named} with the same radius at both ends, so it was read as a circular arc of that radius.}} * {{Segment {$segment :integer} is a {$named} that is straight at both ends, so it was read as a straight line.}}',
        note: "segment: the segment's index, counted from 0. named: the kind the file names, clothoid or cubic parabola. as: arc or line, what it was read as.",
        params: { segment: 'number', named: 'text', as: 'text' },
    },
    'civil.arc-no-radius': {
        message: 'Segment {$segment :integer} is a circular arc with no radius.',
        note: "segment: the segment's index, counted from 0.",
        params: { segment: 'number' },
    },
    'civil.vertical-clothoid': {
        message: 'Segment {$segment :integer} is a vertical clothoid, which this package does not read: IFC 4.3 gives it one radius, too few to fix its shape.',
        note: "segment: the segment's index, counted from 0.",
        params: { segment: 'number' },
    },

    // The curves a segment is cut from.
    'civil.line-no-direction': { message: 'A line has no direction.' },
    'civil.circle-radius': { message: "A circle's radius must be greater than zero." },
    'civil.spiral-no-length': {
        message: '.input {$spiral :string} .match $spiral cosine {{A cosine spiral needs a segment longer than zero.}} * {{A sine spiral needs a segment longer than zero.}}',
        note: 'spiral: cosine or sine.',
        params: { spiral: 'text' },
    },
} as const satisfies MessageCatalog;
