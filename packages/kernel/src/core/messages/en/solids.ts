/**
 * English sentences for the verbs that build solids from profiles:
 * Revolve, Loft, Sweep and Skin, and the notice for faces that are not
 * developable.
 * @internal
 */
import type { MessageCatalog } from '../say';

/**
 * Revolve, Loft, Sweep and Skin's English entries.
 * @internal
 */
export const SOLIDS_EN = {
    'revolve/has-holes': {
        message: 'Face {$face} has holes, so it cannot be a Revolve profile.',
        params: { face: 'id' },
    },
    'revolve/too-few-corners': {
        message: 'Face {$face} has fewer than three corners, so it cannot be a Revolve profile.',
        params: { face: 'id' },
    },
    'revolve/curved-edge': {
        message: 'Face {$face} has an edge that is not a line, arc, ellipse or cubic Bézier, so it cannot be a Revolve profile.',
        params: { face: 'id' },
    },
    'profile-not-a-wire': {
        message: 'Edge {$edge} bounds a face, so it cannot be part of a wire profile.',
        detail: 'A wire profile is made of free edges, with no face on either side.',
        params: { edge: 'id' },
    },
    'profile-not-open-chain': {
        message: 'The profile edges do not form one open chain.',
        detail: 'Give edges that run end to end, with two ends and no branches or loops.',
    },
    'revolve/invalid-operands': {
        message: '.input {$why :string} .match $why missing {{Revolve needs an angle in degrees.}} * {{Revolve turns through more than 0° and at most 360°, not {$degrees :number}°.}}',
        note: 'why: missing (no angle given) or range. degrees: the angle given.',
        params: { why: 'text', degrees: 'number' },
    },
    'loft/same-face': {
        message: 'Each profile can be named only once. Pick a different face for each.',
    },
    'unknown-corner': {
        message: 'No vertex has the id {$vertex}.',
        params: { vertex: 'id' },
    },
    'loft/not-in-operand#corner': {
        message: 'Vertex {$vertex} is not a corner of face {$face}.',
        params: { vertex: 'id', face: 'id' },
    },
    'loft/invalid-operands': {
        message: 'A target corner can be given only when there is one target.',
    },
    'chain-unequal-counts': {
        message: 'Lofting through three or more profiles needs the same number of corners on every profile.',
    },
    'chain-curved': {
        message: 'Profiles with curved edges loft two at a time.',
    },
    'loft/inner-loops': {
        message: 'A profile has a hole, so it cannot be lofted.',
    },
    'loft/non-line-edge': {
        message: 'A profile has an edge where two surfaces meet, which a loft cannot follow.',
    },
    'loft/too-few-corners': {
        message: 'A profile has fewer than three corners.',
    },
    'loft/empty': {
        message: 'Name a source profile and at least one target profile.',
    },
    'rail-misses-profile': {
        message: 'A guide rail must run from a corner of the first profile to the matching corner of the last, through the matching corner of every profile between.',
    },
    'rail-curve-kind': {
        message: 'A guide rail can be made only of lines, arcs, ellipses and Béziers, not of a curve on a surface or where two surfaces meet.',
    },
    'rails-share-corner': {
        message: 'Two guide rails start at the same corner. Keep one.',
    },
    'rail-not-a-wire': {
        message: 'A guide rail must be made of loose edges, not the edges of a face.',
    },
    'curved-unpaired': {
        message: 'A profile with a curved edge lofts only to a profile with the same number of edges, without guide rails.',
        detail: 'Add or remove corners so the edges pair up.',
    },
    'degenerate-profile': {
        message: 'The profiles\' corners could not be paired, because a profile has no length or no area.',
    },
    'uncorrespondable-profiles': {
        message: 'Corners {$first :integer} and {$second :integer} of the source profile fall on the same point of the target, so the profiles cannot be paired.',
        detail: 'Use profiles with closer corner counts, or fewer corners on the source near there.',
        note: 'first, second: corner numbers on the source profile, counted from 1.',
        params: { first: 'number', second: 'number' },
    },
    'loft/cannot-build': {
        message: 'These profiles could not be lofted. Nothing was changed.',
    },
    'loft.rail-faceted': {
        message: 'The rail is followed exactly, but the walls beside it are faceted at 15°.',
        detail: 'An arc or ellipse rail is followed exactly only when the profiles are the same shape along it.',
    },
    'not-developable': {
        message: '.input {$count :number} .match $count 1 {{One face is not developable: it will not unfold flat.}} * {{{$count} faces are not developable: they will not unfold flat.}}',
        note: 'count: how many of the new faces are not developable.',
        params: { count: 'number' },
    },
    'path-not-a-wire': {
        message: 'Edge {$edge} bounds a face, so it cannot be part of the path.',
        detail: 'A path is made of free edges, with no face on either side.',
        params: { edge: 'id' },
    },
    'path-not-open-chain': {
        message: 'The path edges do not form one chain.',
        detail: 'Give edges that run end to end, either with two ends or closed in one loop, and with no branches.',
    },
    'developableBrush.ruled-fallback': {
        message: 'These rails do not make a developable surface, so a general ruled face was made instead.',
        detail: '.input {$why :string} .match $why degenerate {{The worst Lang–Röschel ratio is {$ratio :number maximumSignificantDigits=3}, and a corner ruling has no length.}} bound {{The worst Lang–Röschel ratio is {$ratio :number maximumSignificantDigits=3}. No chain of plane, cylinder, cone and tangent-developable pieces spans them, and a fitted chain would move the second rail by {$deviation :distance}, more than the tolerance of {$tolerance :distance}.}} crossing {{The worst Lang–Röschel ratio is {$ratio :number maximumSignificantDigits=3}. No chain of plane, cylinder, cone and tangent-developable pieces spans them, and a fitted chain\'s rulings would cross between the rails.}} no-chain {{The worst Lang–Röschel ratio is {$ratio :number maximumSignificantDigits=3}, and no chain of plane, cylinder, cone and tangent-developable pieces spans them.}} * {{The worst Lang–Röschel ratio is {$ratio :number maximumSignificantDigits=3}.}}',
        note: 'A notice. ratio: how far the rails are from developable (0 is developable). why: degenerate, bound, crossing, no-chain, or none. deviation, tolerance: lengths.',
        params: { why: 'text', ratio: 'number', deviation: 'distance', tolerance: 'distance' },
    },
    'developableBrush.fitted': {
        message: '.input {$count :number} .match $count 1 {{One cone or cylinder face was fitted along the rails.}} * {{{$count} cone and cylinder faces were fitted along the rails.}}',
        detail: '.input {$twisted :string} .match $twisted yes {{No developable surface passes through both rails, so the second rail moved by at most {$deviation :distance}, within the tolerance of {$tolerance :distance}.}} * {{The second rail moved by at most {$deviation :distance}, within the tolerance of {$tolerance :distance}.}}',
        note: 'A notice. count: how many faces. twisted: yes when the rails twist (no developable surface passes through both), else no. deviation, tolerance: lengths.',
        params: { count: 'number', twisted: 'text', deviation: 'distance', tolerance: 'distance' },
    },
    'developableBrush.creased': {
        message: '.input {$folds :number} .match $folds 1 {{{$count} cone faces were made that meet both rails exactly, folded along one ruling by {$angle :number maximumFractionDigits=1}°.}} * {{{$count} cone faces were made that meet both rails exactly, folded along {$folds} rulings by at most {$angle :number maximumFractionDigits=1}°.}}',
        detail: 'No developable surface passes through both rails, so the sheet is folded instead of bent.',
        note: 'A notice. count: how many faces. folds: how many rulings between them fold. angle: the largest fold, in degrees (0 is flat).',
        params: { count: 'number', folds: 'number', angle: 'number' },
    },
    'developableBrush.chain': {
        message: '.input {$count :number} .match $count 1 {{One {$pieces :term} face was made.}} * {{{$count} developable faces were made along shared rulings: {$pieces :term}.}}',
        note: 'A notice. count: how many faces. pieces: the kind of each face, in order (term.piece-… phrases).',
        params: { count: 'number', pieces: 'term' },
    },
    'term.piece-plane': { message: 'flat' },
    'term.piece-cylinder': { message: 'cylinder' },
    'term.piece-cone': { message: 'cone' },
    'term.piece-tangent-developable': { message: 'tangent-developable' },
} as const satisfies MessageCatalog;
