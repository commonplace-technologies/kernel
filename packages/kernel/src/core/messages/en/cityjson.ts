/**
 * English sentences for the CityJSON reader (kernel-cityjson): why a file
 * was not read, and its ledger entries. A ledger sentence follows a count
 * and a subject ("12 surfaces: …"), so it does not repeat them. CityJSON's
 * own words (CityJSONFeature, transform) stay as written in every language.
 * @internal
 */
import type { MessageCatalog } from '../say';

/**
 * The CityJSON reader's English entries.
 * @internal
 */
export const CITYJSON_EN = {
    'unreadable#cityjson-not-json': { message: 'The file is not JSON, so it is not a CityJSON file.' },
    'unreadable#cityjson-not-cityjson': { message: 'The file is JSON but not a CityJSON object.' },
    'unreadable#cityjson-version': {
        message: 'CityJSON version {$version} is not one this reader knows; it reads 1.0, 1.1 and 2.0.',
        note: 'version: as the file writes it, or (none).',
        params: { version: 'text' },
    },
    'unreadable#cityjson-transform': { message: "The file's transform is not three scales and three translations." },
    'unreadable#cityjson-sequence-transform': { message: 'The file is a CityJSON text sequence with no transform, which a sequence must state.' },
    'unreadable#cityjson-feature': {
        message: 'Line {$line :integer} of the text sequence is not a CityJSONFeature.',
        params: { line: 'number' },
    },
    'unreadable#cityjson-object': {
        message: 'City object {$id} is not a JSON object.',
        params: { id: 'id' },
    },
    'unreadable#cityjson-boundaries': {
        message: "A geometry of city object {$id} has boundaries that are not lists of rings of vertex numbers.",
        params: { id: 'id' },
    },
    'unreadable#cityjson-vertex': {
        message: 'City object {$id} names vertex {$index :integer}, which the file does not hold.',
        params: { id: 'id', index: 'number' },
    },
    'unreadable#cityjson-instance': {
        message: 'A geometry instance of city object {$id} has no template, reference point or matrix the file holds.',
        params: { id: 'id' },
    },
    'rejected#cityjson-degrees': {
        message: "The file's reference system ({$crs}) gives positions in degrees, not lengths. Convert it to a projected system first.",
        note: 'crs: the reference system as the file names it, such as EPSG:4979.',
        params: { crs: 'id' },
    },
    'ledger.read.cityjson-bent': { message: 'Were not flat, so each came in as triangles on its own corners. No corner moved.' },
    'ledger.read.cityjson-repeated': { message: 'Were stated twice in a row, and each came in once.' },
    'ledger.read.cityjson-degenerate': { message: 'Had fewer than three distinct corners, so they enclose nothing, and were left out.' },
    'ledger.read.cityjson-open-solids': { message: 'Are solids in the file that do not close, and each came in as a sheet.' },
    'ledger.read.cityjson-units-assumed': {
        message: "Meters: the file's reference system ({$crs}) is taken to be in meters. Give the unit if it is not.",
        params: { crs: 'id' },
    },
    'ledger.read.cityjson-units-unstated': { message: 'Meters: the file names no reference system, so its unit is taken to be meters. Give the unit if it is not.' },
    'ledger.read.cityjson-units-given': {
        message: 'In {$unit :term}, as given when the file was read.',
        note: 'unit: term.unit-mm, term.unit-cm, term.unit-m, term.unit-in or term.unit-ft.',
        params: { unit: 'term' },
    },
    'ledger.read.cityjson-origin': {
        message: 'Each body stands about the map point {$easting :number}, {$northing :number}, {$height :number} (easting, northing, height in the file\'s unit), which its matrix is relative to.',
        params: { easting: 'number', northing: 'number', height: 'number' },
    },
} as const satisfies MessageCatalog;
