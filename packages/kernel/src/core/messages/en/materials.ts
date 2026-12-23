/**
 * English sentences for materials, sheet stock and linear stock read
 * from JSON: `validateMaterial`, `validateSheetStock`,
 * `validateLinearStock`, `sheetStockFromMaterial` and a material library.
 * @internal
 */

/** What is being read: a material, a sheet stock or a linear stock. */
const THING = { thing: 'term' } as const;

/**
 * The material and stock entries.
 * @internal
 */
export const MATERIALS_EN = {
    'not-an-object': {
        message: '{$thing :term} must be an object.',
        note: 'thing: term.a-material, term.a-sheet-stock or term.a-linear-stock, at the start of the sentence.',
        params: THING,
    },
    'missing-field#id': {
        message: '{$thing :term} needs an id.',
        note: 'thing: term.a-material, term.a-sheet-stock or term.a-linear-stock, at the start of the sentence.',
        params: THING,
    },
    'missing-field': {
        message: 'The {$kind :term} {$id} has no {$field}.',
        note: 'kind: term.material, term.sheet-stock or term.linear-stock. field: a field name as the file writes it (name, stretch, stock, seams, minBendRadius), not translated.',
        params: { kind: 'term', id: 'text', field: 'text' },
    },
    'invalid-field': {
        message: 'In the {$kind :term} {$id}, {$field} must be {$rule :term}.',
        note: 'kind: term.material, term.sheet-stock or term.linear-stock. field: a field name as the file writes it, not translated. rule: one of the term.rule-… phrases.',
        params: { kind: 'term', id: 'text', field: 'text', rule: 'term' },
    },
    'inconsistent-fields#short-side': {
        message: 'In the {$kind :term} {$id}, the width is the short side, but it is longer than the length.',
        params: { kind: 'term', id: 'text' },
    },
    'inconsistent-fields#depth': {
        message: 'In the linear stock {$id}, the depth is the larger side, but the width is larger.',
        params: { id: 'text' },
    },
    'inconsistent-fields#limits-equal': {
        message: 'The material {$id} has no main direction, so its along and across stretch limits must be equal.',
        params: { id: 'text' },
    },
    'inconsistent-fields#radii-equal': {
        message: 'The {$kind :term} {$id} has no grain, so its two bend radii must be equal.',
        params: { kind: 'term', id: 'text' },
    },
    'inconsistent-fields#kerf': {
        message: 'In the {$kind :term} {$id}, the kerf is as wide as the stock, so nothing is left to cut.',
        params: { kind: 'term', id: 'text' },
    },
    'inconsistent-fields#lengths-order': {
        message: 'In the linear stock {$id}, the lengths must run from shortest to longest.',
        params: { id: 'text' },
    },
    'not-a-sheet': {
        message: 'The material {$id} comes on a roll, not in sheets.',
        params: { id: 'text' },
    },
    'no-bend-limit': {
        message: 'The material {$id} has no bend limit, so it cannot be a sheet stock.',
        params: { id: 'text' },
    },
    'not-a-library': {
        message: 'A material library is an array of materials, or an object with a materials array.',
    },
    'duplicate-id': {
        message: 'The material {$id} is listed more than once; the first is kept.',
        params: { id: 'text' },
    },
    'term.a-material': { message: 'A material' },
    'term.a-sheet-stock': { message: 'A sheet stock' },
    'term.a-linear-stock': { message: 'A linear stock' },
    'term.material': { message: 'material' },
    'term.sheet-stock': { message: 'sheet stock' },
    'term.linear-stock': { message: 'linear stock' },
    'term.rule-text': { message: 'text' },
    'term.rule-positive': { message: 'more than 0' },
    'term.rule-positive-length': { message: 'a length more than 0' },
    'term.rule-length-or-zero': { message: 'a length of 0 or more' },
    'term.rule-strain': { message: 'a strain from 0 to below 1' },
    'term.rule-k-factor': { message: 'a fraction from 0 to 0.5' },
    'term.rule-stress': { message: 'a stress more than 0, in pascals' },
    'term.rule-shear-angle': { message: 'an angle between 0 and 90 degrees' },
    'term.rule-strain-limit': { message: 'an object with tension and compression strains' },
    'term.rule-bend': { message: 'an object with axisAlong and axisAcross radii more than 0' },
    'term.rule-fold': { message: 'an object with axisAlong and axisAcross radii of 0 or more' },
    'term.rule-fold-radius': { message: 'an object with axisAlongGrain and axisAcrossGrain radii of 0 or more' },
    'term.rule-compensation': { message: 'an object with along and across fractions and decompensateFixedEdges' },
    'term.rule-direction': { message: 'grain, warp or none' },
    'term.rule-grain': { message: 'length or none' },
    'term.rule-stock-form': { message: 'sheet or roll' },
    'term.rule-sheet-size': { message: 'a sheet with a length and a width more than 0' },
    'term.rule-roll-width': { message: 'a roll with a width more than 0' },
    'term.rule-roll-length': { message: 'a length more than 0, when a roll gives one' },
    'term.rule-seam-type': { message: 'one of butt, lap, flap, sewn or welded' },
    'term.rule-lengths': { message: 'a list of lengths, each more than 0' },
} as const;
