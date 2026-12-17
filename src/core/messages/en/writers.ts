/**
 * English sentences for the ledger a file writer returns: what went into
 * the file exactly, what changed on the way out, and what the format
 * could not hold. Each sentence follows a count and a subject ("12
 * faces: …"), so it does not repeat them.
 * @internal
 */

/**
 * The writer ledger entries.
 * @internal
 */
export const WRITERS_EN = {
    'ledger.write.exact-surfaces': {
        message: 'Written on their exact surfaces.',
    },
    'ledger.write.fitted-surfaces': {
        message: 'Written on surfaces fitted within {$tolerance :distance}; the largest gap is {$worst :distance}.',
        params: { tolerance: 'distance', worst: 'distance' },
    },
    'ledger.write.exact-curves': {
        message: 'Written on their exact curves.',
    },
    'ledger.write.fitted-curves': {
        message: 'Written on curves fitted within {$tolerance :distance}.',
        params: { tolerance: 'distance' },
    },
    'ledger.write.sampled-curves': {
        message: 'Written as curves through points sampled along them.',
    },
    'ledger.write.faces-left-out': {
        message: 'Left out of the file: they could not be written as surfaces the format holds.',
    },
    'ledger.write.triangles': {
        message: '.input {$triangles :integer} .match $triangles one {{Written as one triangle.}} * {{Written as {$triangles} triangles; curved faces lie within the chord tolerance of their surfaces.}}',
        params: { triangles: 'number' },
    },
    'ledger.write.stl-holds-triangles': {
        message: 'STL holds triangles only, so the exact surfaces, the edges and the faces\' names are not in the file.',
    },
    'ledger.write.faces-no-triangles': {
        message: 'Gave no triangles, so they are not in the file.',
    },
    'ledger.write.units': {
        message: 'Lengths are written in {$unit :term}.',
        note: 'unit: term.unit-mm, term.unit-cm, term.unit-m, term.unit-in or term.unit-ft.',
        params: { unit: 'term' },
    },
    'term.unit-mm': { message: 'millimeters' },
    'term.unit-cm': { message: 'centimeters' },
    'term.unit-m': { message: 'meters' },
    'term.unit-in': { message: 'inches' },
    'term.unit-ft': { message: 'feet' },
} as const;
