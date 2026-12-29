/**
 * English sentences for kernel-civil's LandXML reader: why a file was not
 * read, why one of its alignments was not, and its ledger. A ledger
 * sentence follows a count and a subject ("12 triangles: …"), so it does
 * not repeat them. An element name a sentence quotes (CoordGeom, Spiral)
 * is LandXML's own, which stays as written in every language.
 * @internal
 */
import type { MessageCatalog } from '../say';

const SEGMENT_NOTE = "segment: the element's place among its parent's children, counted from 0. element: the LandXML element's name, as written in the file.";

/**
 * The LandXML reader's English entries.
 * @internal
 */
export const LANDXML_EN = {
    // The file as a whole.
    'landxml.not-xml': {
        message: 'The file is not well-formed XML (line {$line :integer}).',
        params: { line: 'number' },
    },
    'landxml.not-landxml': {
        message: 'The file is XML, but its root element is {$root}, not LandXML.',
        note: 'root: the element name, as written in the file.',
        params: { root: 'id' },
    },
    'landxml.no-unit': { message: 'The file states no unit: a LandXML file names its unit in its Units element, as Metric or Imperial.' },
    'landxml.unknown-unit': {
        message: 'The file states its unit as {$unit}, which is not one LandXML 1.2 names.',
        note: 'unit: the unit, as written in the file.',
        params: { unit: 'id' },
    },
    'landxml.geographic': {
        message: "The file's coordinates are in {$crs}, a system of latitudes and longitudes. The kernel does no map projection: convert the file to a projected system first.",
        note: 'crs: the coordinate system, as the file names it (EPSG:4326).',
        params: { crs: 'id' },
    },

    // One plan feature or parcel.
    'landxml.plan-spiral': {
        message: 'Its Spiral (item {$segment :integer}) is not drawn: the kernel draws lines and arcs, and a spiral is neither.',
        note: SEGMENT_NOTE,
        params: { segment: 'number' },
    },
    'landxml.plan-arc-not-level': {
        message: 'Its Curve (item {$segment :integer}) has ends at different heights, so it is not a flat arc.',
        note: SEGMENT_NOTE,
        params: { segment: 'number' },
    },
    'landxml.plan-arc-radius': {
        message: 'Its Curve (item {$segment :integer}) has a start and an end at different distances from its center, so it is not an arc.',
        note: SEGMENT_NOTE,
        params: { segment: 'number' },
    },
    'landxml.plan-not-drawn': {
        message: 'The kernel did not draw it ({$code}).',
        note: 'code: the drawing verb\'s refusal code.',
        params: { code: 'id' },
    },

    // One alignment.
    'landxml.alignment-element': {
        message: 'Its {$element} (item {$segment :integer}) is not read by this importer.',
        note: SEGMENT_NOTE,
        params: { element: 'id', segment: 'number' },
    },
    'landxml.alignment-spiral': {
        message: 'Its segment {$segment :integer} is a spiral of type {$type}, which this importer does not read.',
        note: "segment: the element's place among CoordGeom's children, counted from 0. type: LandXML's spiType, as written in the file.",
        params: { segment: 'number', type: 'id' },
    },
    'landxml.alignment-number': {
        message: 'Its {$element} (item {$segment :integer}) is missing a number it needs ({$fields}), or states one that is not a number.',
        note: `${SEGMENT_NOTE} fields: the attribute names, as written in the file.`,
        params: { element: 'id', segment: 'number', fields: 'id' },
    },
    'landxml.alignment-point': {
        message: 'Its {$element} (item {$segment :integer}) is missing one of its points (Start, End, Center or PI).',
        note: SEGMENT_NOTE,
        params: { element: 'id', segment: 'number' },
    },
    'landxml.alignment-misses': {
        message: 'Its segments, built from their start points, lengths and radii, miss the end points the file states by up to {$miss :distance}, more than the rounding of its coordinates explains.',
        params: { miss: 'distance' },
    },
    'landxml.alignment-empty': { message: 'It has no horizontal geometry (no CoordGeom, or nothing in it).' },

    // The ledger.
    'ledger.read.landxml-hidden': { message: 'Marked invisible in the file, and left out of the surface.' },
    'ledger.read.landxml-missing': { message: 'Name a point the surface does not list, and were left out; the rest of the surface is kept.' },
    'ledger.read.landxml-breaklines': { message: 'Kept as edges between the triangles either side, so the surface is never merged across them.' },
    'ledger.read.landxml-breaklines-off': { message: "Do not lie along an edge of the surface's triangles, so they change nothing in the surface as the file triangulates it." },
    'ledger.read.landxml-segments': {
        message: "Built from their start points, lengths and radii, each turned about its start to meet the end point the file states; the largest miss left is {$miss :distance}. The file's direction attributes are not read: programs write them in different conventions.",
        params: { miss: 'distance' },
    },
    'ledger.read.landxml-stations': {
        message: "State a station that differs from the one their place along the alignment gives, by up to {$off :distance}. Stations come from the alignment's start station and its station equations.",
        params: { off: 'distance' },
    },
    'ledger.read.landxml-alignment-refused': {
        message: 'Not read. {$why}',
        note: 'why: a sentence from this catalog saying why (landxml.alignment-…, or a civil refusal).',
        params: { why: 'text' },
    },
    'ledger.read.landxml-grid-split': { message: 'Have four corners that do not lie in one plane, so each was split into two triangles along its shorter diagonal. The file does not say which diagonal its program meant.' },
    // The length units LandXML names that the file writers' terms do not.
    'term.unit-km': { message: 'kilometers' },
    'term.unit-ftUS': { message: 'US survey feet' },
    'term.unit-mi': { message: 'miles' },
} as const satisfies MessageCatalog;
