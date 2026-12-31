/**
 * English sentences for the Booleans (Unite, Subtract, Intersect), the
 * imprint that cuts faces where they cross, and drawing on a plane
 * (the arrangement).
 * @internal
 */
import type { MessageCatalog } from '../say';

/**
 * The Booleans', the imprint's and the arrangement's English entries.
 * @internal
 */
export const BOOLEANS_EN = {
    // A Boolean's warning when the other model was made to coarser
    // tolerances than the edited one (John, 2026-12-31: the edited model
    // governs; warn when the incoming model is coarser).
    'other-coarser': {
        message: '.input {$why :string} .match $why flatness {{The other model lets a face lie {$theirs :distance} off flat; this model allows {$ours :distance}. The result follows this model.}} * {{The other model joins points {$theirs :distance} apart; this model joins them only within {$ours :distance}. The result follows this model.}}',
        detail: 'A gap or step in the other model smaller than its tolerance may come through as a gap or step.',
        note: 'why: weld (points joined) or flatness (faces flat). theirs: the other model\'s tolerance; ours: the edited model\'s, both at the other model\'s size.',
        params: { why: 'text', theirs: 'distance', ours: 'distance' },
    },
    // Why a face was left uncut by an imprint (IMPRINT_SKIP_MESSAGES).
    'face-not-in-mesh': { message: 'That face is not part of this model any more.' },
    'face-kind-unsupported': {
        message: 'This kind of face (a decal or a window pane) cannot be cut.',
        detail: 'Cut the wall it lies on, or redraw it as a flat or ruled face.',
    },
    'rails-not-carried': {
        message: 'This curved face is built on a kind of curve that cannot be cut.',
        detail: 'Redraw its edges as arcs or cubic curves.',
    },
    'off-face': { message: 'The curve does not lie on this face.' },
    'outside-face': { message: 'The curve lies outside this face.' },
    'wraps-band': {
        message: 'The curve runs across the seam of this wall, or all the way around it along a curve the wall cannot be divided at.',
        detail: 'Draw the cut so it stays on one side of the seam, or cut it with a flat face.',
    },
    'band-hosts-features': {
        message: 'The cut runs through something drawn on this wall (a circle or a window), which cannot be cut with it.',
        detail: 'Erase it, cut the wall, and draw it again.',
    },
    'edge-unreadable': { message: 'An edge of this face could not be read.', detail: 'Try again once the model has finished loading.' },
    'runs-beside-edge': { message: 'The cut runs alongside an edge of this face, too close to tell where it crosses it, but not on it.' },
    'curve-unsplittable': { message: 'This circle crosses an edge of the face, and it cannot be cut there.', detail: 'Move it clear of the edge.' },
    'on-boundary': { message: 'The curve runs along the edge of this face.' },
    // Why two faces could not be intersected (INTERSECT_REFUSAL_MESSAGES).
    'not-loaded': { message: 'The exact geometry is still loading.', detail: 'Try again in a moment.' },
    'surface-unresolved': {
        message: 'One of the faces cannot be read: a decal or window pane whose wall is gone, or a face whose edges do not close.',
        detail: 'Redraw it, or include its wall.',
    },
    'no-intersection': { message: 'The two faces do not cross.' },
    'faces-overlap': { message: 'The two faces lie on each other and their outlines already match (or one of them is a decal or a window pane), so there is nothing to divide.' },
    'faces-overlap#one-shell': {
        message: 'The two faces lie on each other and bound one solid, so dividing them would leave two faces of that solid in one place.',
        detail: 'Move one of the faces off the other, or erase the part of the solid that lies on itself.',
    },
    'surface-kind-unsupported': {
        message: 'The curve where these faces meet could not be followed exactly on both surfaces, so it cannot be kept as an edge.',
        detail: 'Cut them by a flat or ruled face instead.',
    },
    // An imprint kept with a crossing it did not cut (CommitImprint, CommitImprintStep).
    'imprint.closes-inside-out': { message: 'Cutting it where it crosses the surface would close part of the surface inside out.' },
    'imprint.crossing-not-cut': { message: 'The change was kept, but one crossing was not cut.' },
    'self-crossing.resolved': { message: 'The solid crossed itself. It is kept as the solid its surface encloses.' },
    'self-crossing.cut': { message: 'The surface crosses itself. It is cut where it does, so each part is a face of its own.' },
    'self-crossing.kept': {
        message: '.input {$kind :string} .match $kind rulings {{The change was kept, but the surface crosses itself near {$at}: two of its straight lines meet there.}} touch {{The change was kept. It touches itself at {$at}.}} overlap {{The change was kept, but it lies on itself near {$at}.}} solid {{The change was kept, but the solid crosses itself near {$at}, so its inside is unclear there: Booleans and Solidify may read it wrongly.}} * {{The change was kept, but the surface crosses itself near {$at} and could not be cut there.}}',
        detail: '.input {$more :number} .match $more 0 {{}} 1 {{It does so in one more place.}} * {{It does so in {$more} more places.}}',
        note: 'A notice. kind: rulings, touch, overlap, solid, or surface. at: a point, as (x, y, z) with each length written by the host. more: how many other places.',
        params: { kind: 'text', at: 'text', more: 'number' },
    },
    // What to do instead, after a notice that the result crosses itself, by verb.
    'self-crossing.hint#sweep': { message: 'Use a path whose turns are wider than the profile, or a smaller profile.' },
    'self-crossing.hint#loft': { message: 'Loft between profiles whose corners run the same way around, or add a profile between them.' },
    'self-crossing.hint#skin': { message: 'Skin edges that do not wind around each other, or split one edge and skin the parts.' },
    'self-crossing.hint#revolve': { message: 'Move the axis so that no two points of the profile lie at the same height and distance from it.' },
    'self-crossing.hint#developableBrush': { message: 'Draw the two rails so they do not wind around each other.' },
    // A Boolean refused (MeshBoolean, BooleanGroups).
    'boolean.no-faces': { message: 'One of the selected solids has no faces.' },
    'boolean.untessellated': { message: 'A selected solid could not be turned into triangles for the operation.' },
    'boolean.failed': { message: 'These solids could not be combined, so the model was left unchanged.' },
    'boolean.exact-refused': {
        message: 'The kernel could not work out exactly where these solids meet, so the model was left unchanged.',
        detail: 'Move one of them slightly and try again.',
    },
    'boolean.loading': {
        message: 'The part of the kernel that combines solids is still loading.',
        detail: 'Try again in a moment.',
    },
    'boolean.still-faceted': {
        message: '.input {$count :number} .match $count 1 {{One face of a curved surface would be left as facets.}} * {{{$count} faces of curved surfaces would be left as facets.}}',
        params: { count: 'number' },
    },
    'boolean.empty': {
        message: '.input {$op :string} .match $op intersection {{The two solids do not overlap, so their intersection is empty.}} difference {{Subtracting leaves nothing: the solids do not overlap, or the second fully contains the first.}} * {{The union is empty.}}',
        detail: 'The model was left unchanged.',
        note: 'op: intersection, difference or union.',
        params: { op: 'text' },
    },
    'boolean.keeps-nothing': {
        message: '.input {$op :string} .match $op intersection {{The intersection keeps no piece of either solid.}} difference {{The subtraction keeps no piece of either solid.}} * {{The union keeps no piece of either solid.}}',
        note: 'op: intersection, difference or union.',
        params: { op: 'text' },
    },
    'boolean.open-result': {
        message: 'These solids could not be combined into a closed solid, so the model was left unchanged.',
        detail: 'Move one of them slightly and try again.',
    },
    'boolean.pinched': {
        message: 'The result would touch itself at a single point here in a way the kernel cannot build, so the model was left unchanged.',
        detail: 'Move one of the solids so they overlap or stay apart there.',
    },
    'boolean.tolerance-over-cap': {
        message: 'This part of the imported model is not accurate enough to cut here: its edges stand off their surfaces by more than the kernel accepts on a body this small, so the model was left unchanged.',
    },
    'boolean.sliver': {
        message: 'One of these solids only grazes the other here, by less than the kernel can tell apart at this size, so the solids could not be combined and the model was left unchanged.',
        detail: 'Move one of them so they overlap by more, or not at all, and try again.',
    },
    'boolean.self-crossing-operand': {
        message: "This solid's surface passes through or folds onto itself, so it does not bound one volume and cannot be cut.",
        detail: 'Repair the model where its faces cross or overlap and try again.',
    },
    'boolean.sub-tolerance-edge': {
        message: 'One of these solids has an edge shorter than the kernel can tell apart at this size (a face moved by less than the tolerance), so the solids could not be combined and the model was left unchanged.',
        detail: 'Move that face by more, or back to where it was, and try again.',
    },
    'boolean.inside-out': {
        message: '.input {$which :string} .match $which both {{Both solids are inside out (faces point inward), so the operation cannot tell their inside from their outside.}} first {{The first solid is inside out (faces point inward), so the operation cannot tell its inside from its outside.}} * {{The second solid is inside out (faces point inward), so the operation cannot tell its inside from its outside.}}',
        note: 'which: both, first or second.',
        params: { which: 'text' },
    },
    'boolean.pending': { message: 'The exact Boolean has not answered yet.' },
    'curved-wall.loading': { message: 'The curved-wall tools are still loading.', detail: 'Try again in a moment.' },
    // A push that would lay a wall on its neighbor (GrownFaceOverlap).
    'meets-wall#open-surface': {
        message: 'Pushing this face of an open surface would lay a wall on the surface beside it, which is not supported.',
        detail: 'Try a shorter distance.',
    },
    'push.wall-on-wall': { message: 'That push would lay a wall on the wall beside it.', detail: 'Try a shorter distance.' },
    // A Boolean on chosen bodies (`bodyIds`, `cutterBodyIds`).
    'unknown-body': {
        message: 'There is no body {$id} in the model.',
        params: { id: 'id' },
    },
    'same-operand#bodies': {
        message: 'A body cannot be both cut and the cutter.',
    },
    'invalid-operands#no-tool': {
        message: 'A Boolean needs another model, cutter bodies or bodies to join.',
        detail: 'Give `other`, `cutterBodyIds` or `bodyIds`.',
    },
    'invalid-operands#two-tools': {
        message: 'Give the cutter as another model or as bodies of this one, not both.',
    },
    'invalid-operands#keep-cutter': {
        message: '`keepCutter` keeps cutter bodies, and none were named.',
        detail: 'Name them in `cutterBodyIds`, or leave `keepCutter` out.',
    },
    'invalid-operands#no-subject': {
        message: 'There is no body here for the Boolean to change.',
    },
    'invalid-operands#one-body': {
        message: 'Name at least two bodies to join or meet, or another model to combine them with.',
    },
    // Drawing on a plane refused (ArrangementRejection).
    'arrangement.damaged-input': { message: 'The geometry on this plane is damaged, so this was not drawn.' },
    'arrangement.internal': { message: 'The faces this makes could not be worked out, so it was not drawn.' },
} as const satisfies MessageCatalog;
