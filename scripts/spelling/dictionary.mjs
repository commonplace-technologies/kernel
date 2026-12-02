// The UK spellings the repository does not use, each with its American
// form. Read by us-spelling.mjs.
//
// Generated from stems rather than listed word by word, so an inflection
// (`neighbouring`, `recognisers`, `kilometres`) is covered with its root.
// A word that is American too stays out: `analyses` (the plural of
// analysis), `towards`, `disc`, `dialogue`, and every -ise word whose
// American form is -ise as well (`promise`, `exercise`, `otherwise`).
const map = new Map();
const add = (uk, us) => { if (uk !== us) map.set(uk, us); };

// -our -> -or
const OUR = ['colour', 'behaviour', 'neighbour', 'favour', 'honour', 'flavour', 'labour', 'ardour', 'harbour',
    'humour', 'rumour', 'vapour', 'armour', 'odour', 'savour', 'splendour', 'valour', 'vigour', 'rigour',
    'clamour', 'candour', 'endeavour', 'parlour', 'saviour', 'tumour', 'demeanour', 'fervour'];
const OUR_SUFFIX = ['', 's', 'ed', 'ing', 'ings', 'ful', 'fully', 'less', 'able', 'ably', 'hood', 'hoods', 'ly', 'al', 'ally',
    'ite', 'ites', 'ist', 'ists', 'er', 'ers', 'way', 'ways', 'ation', 'ise', 'ised', 'ize', 'ized', 'ry'];
const PRE = ['', 're', 'un', 'dis', 'mis', 'multi', 'bi', 'non', 'sub', 'de', 'pre', 'over', 'under', 'auto', 'hyper', 'inter'];
for (const s of OUR) {
    const us = s.replace(/our$/, 'or');
    for (const p of PRE) for (const x of OUR_SUFFIX) {
        let ukx = x, usx = x;
        if (x === 'ise' || x === 'ised') usx = x.replace('is', 'iz');
        add(p + s + ukx, p + us + usx);
    }
}

// -tre -> -ter
const TRE = ['centre', 'metre', 'fibre', 'litre', 'mitre', 'calibre', 'lustre', 'sombre', 'spectre', 'theatre',
    'meagre', 'ochre', 'sabre', 'reconnoitre', 'manoeuvre'];
const TRE_PRE = ['', 're', 'un', 'epi', 'circum', 'in', 'ortho', 'bary', 'off', 'de', 'kilo', 'milli', 'centi',
    'micro', 'nano', 'deci', 'deka', 'deca', 'hecto', 'giga', 'mega', 'tera', 'pico', 'per', 'sub', 'self'];
for (const s of TRE) {
    const usBase = s === 'manoeuvre' ? 'maneuver' : s.replace(/re$/, 'er');
    for (const p of TRE_PRE) {
        if (s !== 'centre' && s !== 'metre' && s !== 'mitre' && p !== '') continue;
        if (s === 'centre' && ['kilo', 'milli', 'centi', 'micro', 'nano', 'deci', 'deka', 'deca', 'hecto', 'giga', 'mega', 'tera', 'pico', 'per'].includes(p)) continue;
        if (s === 'metre' && !['', 'kilo', 'milli', 'centi', 'micro', 'nano', 'deci', 'deka', 'deca', 'hecto', 'giga', 'mega', 'tera', 'pico', 'per'].includes(p)) continue;
        if (s === 'mitre' && !['', 'un', 're'].includes(p)) continue;
        const ub = s.slice(0, -2); // centr
        add(p + s, p + usBase);
        add(p + s + 's', p + usBase + 's');
        add(p + ub + 'ed', p + usBase + 'ed');
        add(p + ub + 'ing', p + usBase + 'ing');
        add(p + ub + 'ings', p + usBase + 'ings');
        add(p + ub + 'eline', p + usBase + 'line');
        add(p + s + 'line', p + usBase + 'line');
        add(p + s + 'lines', p + usBase + 'lines');
        add(p + s + 'point', p + usBase + 'point');
        add(p + s + 'points', p + usBase + 'points');
        add(p + s + 'piece', p + usBase + 'piece');
        add(p + s + 'd', p + usBase + 'ed');
    }
}
add('fibreglass', 'fiberglass');

// -ise / -isation -> -ize / -ization (explicit stems; "is" is the trailing part)
const ISE = `amort anonym apolog atom author binar canonical capital categor central character civil colon commercial
computer conceptual container contextual critic crystall custom decentral delocal demagnet dematerial demon
denormal depolar depriorit desensit deserial destabil desynchron detoken diagonal digit discret dramat dual
econom emphas energ equal external factor familiar fertil final formal fossil fractional galvan general global
harmon homogen hybrid hypothes ideal immun individual industrial initial internal ital italic item jeopard
legitim lemmat lexical liber linear local magnet marginal material maxim mechan memo memor mesmer metabol
miniatur minim miscategor mobil modern modular moistur monet moral motor national natural neutral normal notar
optim organ orthogonal orthonormal ostrac oxid panel parallel parameter parametr parenthes pasteur patron
penal person personal polar polygon polymer popular pressur priorit procedural programmat proportional public
pulver quant radical random raster rational real recogn regular reinitial relativ renormal reorgan reparameter
reparametr revital sanit schematic scrutin sensit serial signal singular skeleton social spatial special
stabil standard steril styl subsid summar symbol symmetr sympath synchron synthes systemat temporal terror
themat theor token tranquill triangular trivial unit urban util vandal vapor vector verbal virtual visual
vocal voxel`.split(/\s+/).filter(Boolean);
const ISE_SUFFIX = [['ise', 'ize'], ['ised', 'ized'], ['ises', 'izes'], ['ising', 'izing'], ['isation', 'ization'],
    ['isations', 'izations'], ['iser', 'izer'], ['isers', 'izers'], ['isable', 'izable'], ['isably', 'izably'], ['isability', 'izability'],
    ['isational', 'izational']];
const ISE_PRE = ['', 're', 'un', 'de', 'non', 'mis', 'over', 'under', 'pre', 'auto', 'sub', 'hyper', 'self'];
for (const s of new Set(ISE)) for (const p of ISE_PRE) for (const [u, a] of ISE_SUFFIX) add(p + s + u, p + s + a);

// -yse -> -yze (not "analyses": that is also the plural of analysis)
for (const s of ['anal', 'paral', 'catal', 'electrol', 'dial', 'hydrol', 'psychoanal']) {
    for (const p of ['', 're', 'un', 'over', 'under', 'pre']) {
        add(p + s + 'yse', p + s + 'yze');
        add(p + s + 'ysed', p + s + 'yzed');
        add(p + s + 'ysing', p + s + 'yzing');
        add(p + s + 'yser', p + s + 'yzer');
        add(p + s + 'ysers', p + s + 'yzers');
        add(p + s + 'ysable', p + s + 'yzable');
    }
}

// doubled l
const LL = ['model', 'label', 'cancel', 'travel', 'signal', 'level', 'tunnel', 'channel', 'fuel', 'total', 'marshal',
    'bevel', 'panel', 'dial', 'spiral', 'equal', 'counsel', 'funnel', 'shovel', 'parcel', 'pencil', 'quarrel', 'rival',
    'swivel', 'jewel', 'barrel', 'chisel', 'duel', 'enamel', 'grovel', 'libel', 'marvel', 'model', 'pixel',
    'ravel', 'unravel', 'revel', 'snorkel', 'tassel', 'towel', 'trowel', 'tinsel', 'yodel', 'cudgel', 'dishevel',
    'gravel', 'hostel', 'initial', 'lapel', 'medal', 'pedal', 'refuel', 'remodel', 'relabel', 'mislabel', 'unlabel',
    'sandal', 'stencil', 'vial', 'voxel', 'tunnel', 'shrivel', 'snivel', 'spancel', 'imperil', 'apparel', 'carol',
    'gambol', 'grovel', 'patrol'];
for (const s of LL) {
    if (s === 'patrol' || s === 'carol') continue;
    for (const p of ['', 're', 'un', 'mis', 'pre', 'over', 'sub']) {
        add(p + s + 'led', p + s + 'ed');
        add(p + s + 'ling', p + s + 'ing');
        add(p + s + 'lings', p + s + 'ings');
        if (['model', 'travel', 'label', 'counsel', 'level', 'signal', 'jewel', 'marvel', 'revel', 'channel'].includes(s)) {
            add(p + s + 'ler', p + s + 'er');
            add(p + s + 'lers', p + s + 'ers');
        }
    }
}
add('marvellous', 'marvelous');
add('jewellery', 'jewelry');
add('counsellor', 'counselor'); add('counsellors', 'counselors');
add('fulfil', 'fulfill'); add('fulfils', 'fulfills'); add('fulfilment', 'fulfillment'); add('fulfilments', 'fulfillments');
add('enrolment', 'enrollment'); add('instalment', 'installment'); add('instalments', 'installments');
add('skilful', 'skillful'); add('skilfully', 'skillfully'); add('wilful', 'willful'); add('wilfully', 'willfully');
add('distil', 'distill'); add('distils', 'distills');
add('focussed', 'focused'); add('focussing', 'focusing'); add('focusses', 'focuses'); add('unfocussed', 'unfocused');
add('benefitted', 'benefited'); add('benefitting', 'benefiting');

const MISC = {
    grey: 'gray', greys: 'grays', greyed: 'grayed', greying: 'graying', greyish: 'grayish', greyscale: 'grayscale',
    greyness: 'grayness', greyout: 'grayout',
    licence: 'license', licences: 'licenses', licenced: 'licensed', licencing: 'licensing', sublicence: 'sublicense',
    defence: 'defense', defences: 'defenses', offence: 'offense', offences: 'offenses',
    practise: 'practice', practised: 'practiced', practises: 'practices', practising: 'practicing',
    catalogue: 'catalog', catalogues: 'catalogs', catalogued: 'cataloged', cataloguing: 'cataloging', uncatalogued: 'uncataloged',
    analogue: 'analog', analogues: 'analogs',
    programme: 'program', programmes: 'programs',
    aluminium: 'aluminum', whilst: 'while', amongst: 'among', learnt: 'learned', unlearnt: 'unlearned', spelt: 'spelled',
    artefact: 'artifact', artefacts: 'artifacts', ageing: 'aging',
    judgement: 'judgment', judgements: 'judgments', acknowledgement: 'acknowledgment', acknowledgements: 'acknowledgments',
    manoeuvre: 'maneuver', manoeuvres: 'maneuvers', manoeuvred: 'maneuvered', manoeuvring: 'maneuvering',
    manoeuvrable: 'maneuverable', manoeuvrability: 'maneuverability',
    sceptical: 'skeptical', sceptic: 'skeptic', sceptics: 'skeptics', scepticism: 'skepticism',
    storey: 'story', storeys: 'stories', multistorey: 'multistory',
    mould: 'mold', moulds: 'molds', moulded: 'molded', moulding: 'molding', mouldings: 'moldings',
    anticlockwise: 'counterclockwise', maths: 'math',
    kerb: 'curb', kerbs: 'curbs', cheque: 'check', cheques: 'checks', tyre: 'tire', tyres: 'tires',
    plough: 'plow', ploughs: 'plows', ploughed: 'plowed', cosy: 'cozy', draught: 'draft', draughts: 'drafts',
    aeroplane: 'airplane', aeroplanes: 'airplanes', sulphur: 'sulfur', mediaeval: 'medieval',
    encyclopaedia: 'encyclopedia', speciality: 'specialty', specialities: 'specialties',
    orientated: 'oriented', disorientated: 'disoriented',
    gaol: 'jail', pyjamas: 'pajamas', moustache: 'mustache',
};
for (const [k, v] of Object.entries(MISC)) add(k, v);

/** Lowercase UK word -> lowercase American word. */
export const UK_TO_US = map;
/** Hyphenated phrases handled before word replacement. */
export const PHRASES = [[/\banti-clockwise\b/gi, 'counterclockwise']];
