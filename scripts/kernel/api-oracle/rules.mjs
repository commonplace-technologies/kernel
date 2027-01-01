// The API oracle's rules, in two layers, each rule with its sources:
//
//   consensus  what published API guidelines agree on, cited source by source
//   house      the kernel's own grammar (subject, verb, arguments, adjuncts,
//              reply), which goes beyond the consensus
//
// CONFLICTS lists where the sources disagree and which side the oracle
// takes. RULESET is bumped whenever a rule or a choice changes; every
// release is then scored again, so the trend stays comparable.

export const RULESET = '11';

export const SOURCES = {
    rust: { title: 'Rust API Guidelines (checklist)', url: 'https://rust-lang.github.io/api-guidelines/checklist.html' },
    fdg: { title: 'Framework Design Guidelines (Cwalina, Abrams), as published by Microsoft', url: 'https://learn.microsoft.com/dotnet/standard/design-guidelines/' },
    fdgCaps: { title: 'Framework Design Guidelines: capitalization conventions', url: 'https://learn.microsoft.com/dotnet/standard/design-guidelines/capitalization-conventions' },
    aip140: { title: 'Google AIP-140, field names', url: 'https://google.aip.dev/140' },
    aip141: { title: 'Google AIP-141, quantities', url: 'https://google.aip.dev/141' },
    aip193: { title: 'Google AIP-193, errors', url: 'https://google.aip.dev/193' },
    gts: { title: 'Google TypeScript Style Guide', url: 'https://google.github.io/styleguide/tsguide.html' },
    tsDos: { title: "TypeScript handbook, declaration files: Do's and Don'ts", url: 'https://www.typescriptlang.org/docs/handbook/declaration-files/do-s-and-don-ts.html' },
    tsNarrow: { title: 'TypeScript handbook: narrowing, discriminated unions', url: 'https://www.typescriptlang.org/docs/handbook/2/narrowing.html' },
    bloch: { title: 'Joshua Bloch, How to Design a Good API and Why it Matters (OOPSLA 2006)', url: 'https://www.infoq.com/presentations/effective-api-design' },
    semver: { title: 'Semantic Versioning 2.0.0', url: 'https://semver.org/' },
    zalgo: { title: 'Isaac Z. Schlueter, Designing APIs for Asynchrony (2013)', url: 'https://blog.izs.me/2013/08/designing-apis-for-asynchrony/' },
    grammar: { title: 'Kernel API grammar (draft, not adopted)', url: null },
};

export const CONFLICTS = [
    { topic: 'Two-letter acronyms', sides: 'Framework Design Guidelines capitalize both letters (IOStream); the Google TypeScript Style Guide treats every acronym as a word (loadHttpUrl).', taken: 'Acronyms of three or more letters are flagged; two-letter ones are not scored.' },
    { topic: 'Field-name case', sides: 'Google AIP-140 uses lower_snake_case; TypeScript and the Google TypeScript Style Guide use lowerCamelCase.', taken: 'lowerCamelCase, the host language\'s convention.' },
    { topic: 'Unit abbreviations', sides: 'Framework Design Guidelines avoid abbreviations; Google AIP-141 accepts unit abbreviations as suffixes (distance_km).', taken: 'Unit suffixes (Deg, Rad, Mm) are accepted; other abbreviations are flagged.' },
    { topic: 'Surface size', sides: 'Bloch: when in doubt, leave it out. Wolfram Language: a very large, uniform surface.', taken: 'Size is reported, not scored.' },
    { topic: 'Defaults', sides: 'Rust C-CUSTOM-TYPE favors explicit arguments; Wolfram Language favors Automatic defaults.', taken: 'Not scored in the consensus layer; the house layer asks that every adjunct declare its default.' },
    { topic: 'Compatibility', sides: 'Semver allows breaking changes in a major version; Wolfram Language almost never breaks a released name.', taken: 'Deprecated names still shipped are reported as debt, not scored.' },
];

// Names the kernel does not choose, left out of the rules named: by owner
// (`owners`, `entry`) or by the exact finding (`names`). Each one says who
// fixes the name instead.
export const EXEMPTIONS = [
    { rules: ['C3', 'C5', 'C6', 'C7', 'C8', 'H3', 'H4'], owners: ['Box3', 'Euler', 'Line3', 'Matrix3', 'Matrix4', 'Plane', 'Quaternion', 'Ray', 'Sphere', 'Vector2', 'Vector3', 'SphericalLike', 'CylindricalLike', 'BufferAttributeLike'], reason: 'The ./math entry ports three.js math on purpose (the 12-09 vector and matrix ruling): its names and signatures follow three.js, so code moves between the two unchanged.' },
    { rules: ['C2'], names: ['setFromSphericalCoords', 'setFromCylindricalCoords', 'minVal', 'maxVal'], reason: 'The same three.js names, as C2 lists them (by name, not owner).' },
    { rules: ['C2'], names: ['kFactor'], reason: 'The sheet-metal trade word (DIN 6935), kept by the 12-15 word review (row k2).' },
    { rules: ['C2'], names: ['startDistAlong'], reason: 'The IFC 4.3 attribute name (StartDistAlong), kept by the 12-15 word review (row k3).' },
    { rules: ['C2'], names: ['writeObj', 'ObjWriteOptions', 'ObjWriteResult'], reason: 'OBJ is the Wavefront format\'s name, not short for object; named as writeStl and writeStep name theirs (approved 2026-12-30).' },
    { rules: ['H3'], owners: ['ArcCurveJSON', 'DevelopedArcJSON', 'EllipseCurveJSON', 'GeodesicCircleJSON', 'UVArcJSON'], reason: 'The saved file format keeps its field names and radians: changing them is a format version, not a rename (the 12-15 word review left the *JSON types as they are).' },
    { rules: ['C8'], owners: ['ReadWorkerLike', 'ReadWorkerScope'], reason: 'These mirror the platform Worker: the kernel assigns their onmessage and onerror handlers, so those slots stay writable.' },
    { rules: ['C5'], owners: ['StrainUse', 'MaterialStrainUse'], reason: 'Its shear is a fraction of the material\'s shear limit, not an angle.' },
    { rules: ['H4'], owners: ['TriangleLike'], reason: 'The structural twin of three.js Triangle, read beside the ./math port.' },
    { rules: ['H5'], owners: ['StockForm'], reason: 'The material-library file format keeps its field names, as the *JSON model format does.' },
    { rules: ['C10', 'H5'], names: ['(develop)', '(checkFlatFold)', '(viewDrawing)', '(develop): none', '(checkFlatFold): none', '(viewDrawing): none'], reason: 'Model | HalfEdgeMesh: a host may still pass the mesh where it now passes the model, until the removal release takes the mesh out (plan: the model behind a handle, M8).' },
    { rules: ['C7'], names: ['reconcile (4)'], reason: 'A three-way merge reads three copies (base, mine, yours) by nature; the fourth is its options. The sentence reconcile(base, mine, yours) was kept by the 12-23 word review.' },
    { rules: ['H5'], owners: ['ToolContent'], reason: 'kernel-mcp ToolContent is fixed by the Model Context Protocol, which names its discriminant type.' },
];

const words = (name) => name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').split(/[\s_.\-]+/).filter(Boolean).map((w) => w.toLowerCase());
const last = (n) => n.split('.').at(-1);
const isConstCase = (n) => /^[A-Z0-9_]+$/.test(n);
// Abbreviations the guidelines ask to spell out. Left out on purpose, as
// near-universal in TypeScript APIs: id, ids, ctx, params, min, max, json;
// and unit suffixes (deg, rad, mm), which AIP-141 accepts.
const ABBREVIATIONS = new Set(['rel', 'num', 'cnt', 'idx', 'calc', 'tmp', 'temp', 'dir', 'len', 'pos', 'prev', 'cur', 'curr', 'val', 'vals', 'pts', 'pt', 'vec', 'mat', 'tol', 'eps', 'dist', 'coord', 'coords', 'mgr', 'msg', 'cfg', 'opts', 'args', 'src', 'dst', 'str', 'obj', 'fn', 'cb', 'elt', 'elem']);
const UNIT_WORDS = /(Degrees|Radians|Deg|Rad|^degrees$|^radians$)/;
// Words that name an angle, matched as whole words of a name (so `triangles` and
// the count `areaSweeps` are not angles, while `sweepAngle` and `maxShear` are).
const ANGLE_WORDS = new Set(['angle', 'sweep', 'rotation', 'heading', 'tilt', 'bearing', 'azimuth', 'theta', 'phi', 'shear', 'misalignment']);
const ANGLE_NAME = { test: (n) => words(n).some((w) => ANGLE_WORDS.has(w)) };
// Names JavaScript itself calls: JSON.stringify calls toJSON, and fromJSON is its pair.
const PLATFORM_NAMES = new Set(['toJSON', 'fromJSON']);
const ADJUNCT_WORDS = new Set(['exactOnly', 'dryRun', 'orientation', 'contact', 'bend', 'whole', 'followMarks', 'imprint', 'allowedStrain', 'options', 'checkOnly', 'refitCurvedFaces', 'exactFirst', 'tolerance', 'maxDeviation']);
const isParamsOwner = (o) => /(Params|Operands)$/.test(o);
const isVerbFn = (f) => /VerbResult</.test(f.returns);

/** How a function says it failed (collect.mjs reads it from the return type), or null. */
function failureConvention(f) {
    if (f.failure === 'result' || f.failure === 'error-union' || f.failure === 'string' || f.failure === 'null') return f.failure;
    if (/^boolean$/.test(f.returns) && /^(validate|try|execute)/i.test(last(f.name))) return 'boolean-check';
    return null;
}

// C11's model: a result union on `ok` for what can be refused, and null for a lookup that finds nothing.
const ERROR_MODEL = new Set(['result', 'null']);
// The command pattern's execute answers whether the command ran (false: it changed nothing),
// which is that pattern's contract, not a failure convention.
const COMMAND_EXECUTE = new Set(['MeshHistory.execute', 'CommandExecutor.execute']);

const rule = (o) => o;

export const RULES = [
    // ---------------- consensus ----------------
    rule({ id: 'C1', layer: 'consensus', title: 'Acronyms are cased as words', sources: ['gts', 'fdgCaps', 'rust'],
        check: ({ names, functions, fields }) => {
            const items = [...new Set([...names.map((n) => n.name), ...functions.map((f) => last(f.name)), ...fields.map((f) => f.name)])].filter((n) => !isConstCase(n) && !PLATFORM_NAMES.has(n));
            return { items: items.length, violations: items.filter((n) => /[A-Z]{3,}/.test(n)) };
        } }),
    rule({ id: 'C2', layer: 'consensus', title: 'Whole words, not abbreviations', sources: ['fdg', 'bloch'],
        check: ({ names, functions, fields }) => {
            const items = [...new Set([...names.map((n) => n.name), ...functions.map((f) => last(f.name)), ...fields.map((f) => f.name), ...functions.flatMap((f) => f.params.map((p) => p.name))])].filter((n) => !isConstCase(n));
            return { items: items.length, violations: items.filter((n) => words(n).some((w) => ABBREVIATIONS.has(w)) || /^[a-tw][A-Z]/.test(n)) };
        } }),
    rule({ id: 'C3', layer: 'consensus', title: 'No get or peek prefix on accessors', sources: ['rust'],
        check: ({ functions }) => ({ items: functions.length, violations: functions.filter((f) => /^(get|peek)[A-Z]/.test(last(f.name)) && f.params.length <= 1).map((f) => f.name) }) }),
    rule({ id: 'C4', layer: 'consensus', title: 'Counts end in Count', sources: ['aip141'],
        check: ({ fields }) => {
            const nums = fields.filter((f) => f.number);
            return { items: nums.length, violations: nums.filter((f) => /^(num|n)[A-Z]/.test(f.name) || (/^\s*(how many|the number of)/i.test(f.doc) && !/Count$/.test(f.name) && !/^count$/.test(f.name))).map((f) => `${f.owner}.${f.name}`) };
        } }),
    rule({ id: 'C5', layer: 'consensus', title: 'Angles name their unit', sources: ['aip141'],
        check: ({ fields, functions }) => {
            const angle = [...fields.filter((f) => f.number && ANGLE_NAME.test(f.name)).map((f) => ({ k: `${f.owner}.${f.name}`, n: f.name })),
                ...functions.flatMap((f) => f.params.filter((p) => ANGLE_NAME.test(p.name) && /number/.test(p.type)).map((p) => ({ k: `${f.name}(${p.name})`, n: p.name })))];
            return { items: angle.length, violations: angle.filter((a) => !UNIT_WORDS.test(a.n)).map((a) => a.k) };
        } }),
    rule({ id: 'C6', layer: 'consensus', title: 'No boolean positional parameters', sources: ['rust', 'fdg'],
        check: ({ functions }) => {
            const ps = functions.flatMap((f) => f.params.map((p) => ({ f, p })));
            return { items: ps.length, violations: ps.filter(({ p }) => p.boolean).map(({ f, p }) => `${f.name}(${p.name})`) };
        } }),
    rule({ id: 'C7', layer: 'consensus', title: 'Three parameters or fewer', sources: ['bloch'],
        check: ({ functions }) => ({ items: functions.length, violations: functions.filter((f) => f.params.length > 3).map((f) => `${f.name} (${f.params.length})`) }) }),
    rule({ id: 'C8', layer: 'consensus', title: 'Public data is read-only', sources: ['bloch', 'gts'],
        check: ({ fields }) => {
            // VerbParamsMap maps verb names to types: not data.
            const data = fields.filter((f) => f.owner !== 'VerbParamsMap');
            return { items: data.length, violations: data.filter((f) => !f.readonly || f.mutableArray).map((f) => `${f.owner}.${f.name}`) };
        } }),
    rule({ id: 'C9', layer: 'consensus', title: 'No any in public types', sources: ['tsDos'],
        check: ({ functions, fields }) => {
            const types = [...functions.flatMap((f) => [{ k: `${f.name} returns`, t: f.returns }, ...f.params.map((p) => ({ k: `${f.name}(${p.name})`, t: p.type }))]), ...fields.map((f) => ({ k: `${f.owner}.${f.name}`, t: f.type }))];
            return { items: types.length, violations: types.filter((x) => /\bany\b/.test(x.t)).map((x) => x.k) };
        } }),
    rule({ id: 'C10', layer: 'consensus', title: 'Unions of objects are discriminated', sources: ['tsNarrow', 'rust'],
        check: ({ unions }) => ({ items: unions.length, violations: unions.filter((u) => !u.discriminated).map((u) => u.name) }) }),
    rule({ id: 'C19', layer: 'consensus', title: 'A first use reads a result without a non-null assertion', sources: ['tsNarrow'],
        // The README and the verb guide show what a developer types first. Testing a
        // result's `ok` must prove its `value` (or its `error`): an example that still
        // needs `result.value!` or `result.error?.code` is a type that does not narrow,
        // or a guide that teaches a hedge. Declarations alone cannot show this (C10 saw
        // no union while VerbResult was one interface with an optional value).
        check: ({ firstUse }) => {
            if (!firstUse) return null;
            const violations = [];
            for (const b of firstUse) {
                b.code.split('\n').forEach((text, i) => {
                    for (const m of text.matchAll(/\b(\w+)\.(value|error)(!|\?\.)/g)) violations.push(`${b.file}:${b.line + i} ${m[0]}`);
                });
            }
            return { items: firstUse.length, violations };
        } }),
    rule({ id: 'C11', layer: 'consensus', title: 'One error model', sources: ['aip193', 'bloch'], metric: 'conventions',
        check: ({ functions }) => {
            const by = new Map();
            for (const f of functions) {
                if (COMMAND_EXECUTE.has(f.name)) continue;
                const c = failureConvention(f);
                if (c) by.set(c, [...(by.get(c) ?? []), f.name]);
            }
            // Two conventions are the model: a result union for what can be refused, null for a
            // lookup that finds nothing (not a failure). Any other convention is a violation.
            const n = by.size;
            const others = [...by].filter(([c]) => !ERROR_MODEL.has(c));
            return { items: n, score: others.length ? 2 / Math.max(n, 3) : 1, violations: others.map(([c, fs]) => `${c}: ${fs.length} (${fs.slice(0, 3).join(', ')}${fs.length > 3 ? ', …' : ''})`), detail: Object.fromEntries([...by].map(([c, fs]) => [c, fs.length])) };
        } }),
    rule({ id: 'C12', layer: 'consensus', title: 'Error codes in one format', sources: ['aip193'],
        check: ({ codes }) => {
            const all = [...new Set(codes.flatMap((c) => c.codes))];
            // A verb's own name as a prefix, in that verb's own list (offset-ladder-zero under offset).
            const prefixed = new Set(codes.flatMap((r) => r.codes.filter((c) => c.startsWith(`${r.verb.split('.').at(-1).toLowerCase()}-`))));
            return { items: all.length, violations: all.filter((c) => !/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(c) || prefixed.has(c)) };
        } }),
    rule({ id: 'C13', layer: 'consensus', title: 'One code per meaning', sources: ['bloch', 'aip193'],
        check: ({ codes }) => {
            const all = [...new Set(codes.flatMap((c) => c.codes))];
            const verbs = codes.map((c) => c.verb.split('.').at(-1).toLowerCase());
            const norm = (c) => {
                let s = c.replace(/^[a-z]+\./, '');
                for (const v of verbs) if (s.startsWith(`${v}-`)) s = s.slice(v.length + 1);
                return s.replace(/^(face|has|is|non)-/, '').replace(/-(face|faces)$/, '').replace(/s\b/g, '').replace(/-+/g, '-');
            };
            const groups = new Map();
            for (const c of all) groups.set(norm(c), [...(groups.get(norm(c)) ?? []), c]);
            const dup = [...groups.values()].filter((g) => g.length > 1);
            return { items: all.length, violations: dup.flatMap((g) => g.slice(1).map((c) => `${c} ~ ${g[0]}`)) };
        } }),
    rule({ id: 'C14', layer: 'consensus', title: 'Arguments are validated: bad input is refused, never thrown or run', sources: ['rust', 'bloch'], dynamic: true,
        check: ({ calls }) => (calls ? { items: calls.length, violations: calls.filter((c) => !c.pass).map((c) => `${c.verb}: ${c.mutation} -> ${c.got}`) } : null) }),
    rule({ id: 'C15', layer: 'consensus', title: 'Error codes are typed, not string', sources: ['tsDos', 'bloch'],
        check: ({ functions }) => {
            const vs = functions.filter(isVerbFn);
            return { items: vs.length, violations: vs.filter((f) => f.codeIsString).map((f) => f.name) };
        } }),
    rule({ id: 'C16', layer: 'consensus', title: 'A family is all sync or all async', sources: ['zalgo'],
        check: ({ functions }) => {
            const fam = (re) => functions.filter((f) => !f.name.includes('.') && re.test(f.name));
            const out = { items: 0, violations: [] };
            for (const re of [/^read[A-Z]/, /^write[A-Z]/]) {
                const fs = fam(re);
                if (fs.length < 2) continue;
                const asyncN = fs.filter((f) => f.async).length;
                const minority = asyncN * 2 >= fs.length ? fs.filter((f) => !f.async) : fs.filter((f) => f.async);
                out.items += fs.length;
                out.violations.push(...minority.map((f) => `${f.name} (${f.async ? 'async' : 'sync'})`));
            }
            return out;
        } }),
    rule({ id: 'C17', layer: 'consensus', title: 'The model comes first', sources: ['bloch'],
        check: ({ functions }) => {
            const fs = functions.filter((f) => !f.name.includes('.') && f.params.some((p) => /(HalfEdgeMesh|MeshVerbContext|EditContext)\b/.test(p.type)));
            return { items: fs.length, violations: fs.filter((f) => !/(HalfEdgeMesh|MeshVerbContext|EditContext)\b/.test(f.params[0].type)).map((f) => f.name) };
        } }),
    rule({ id: 'C18', layer: 'consensus', title: 'Everything public is documented', sources: ['bloch', 'rust'],
        check: ({ names, functions, fields }) => {
            const items = [...names.map((n) => ({ k: n.name, d: n.documented })), ...functions.filter((f) => f.name.includes('.')).map((f) => ({ k: f.name, d: f.documented })), ...fields.map((f) => ({ k: `${f.owner}.${f.name}`, d: f.documented }))];
            return { items: items.length, violations: items.filter((x) => !x.d).map((x) => x.k) };
        } }),
    // ---------------- house ----------------
    rule({ id: 'H1', layer: 'house', title: 'How-words are adjuncts, never among the arguments', sources: ['grammar'],
        check: ({ fields }) => {
            const ps = fields.filter((f) => isParamsOwner(f.owner));
            return { items: ps.length, violations: ps.filter((f) => ADJUNCT_WORDS.has(f.name)).map((f) => `${f.owner}.${f.name}`) };
        } }),
    rule({ id: 'H2', layer: 'house', title: 'An id argument is named role + kind + Id', sources: ['grammar'],
        check: ({ fields }) => {
            const ids = fields.filter((f) => isParamsOwner(f.owner) && (f.string || f.stringArray) && /\bid(s)?\b|half-edge|face|edge|vertex/i.test(f.doc + f.name));
            return { items: ids.length, violations: ids.filter((f) => !/(Id|Ids)$/.test(f.name) || /^(ids|id)$/.test(f.name) || /[A-Z](Id|Ids)$/.test(f.name.replace(/(Face|Edge|Vertex|HalfEdge|Entity|Body|Crease|Corner)(Id|Ids)$/, ''))).map((f) => `${f.owner}.${f.name}`) };
        } }),
    rule({ id: 'H3', layer: 'house', title: 'One angle unit', sources: ['grammar'], metric: 'units',
        check: ({ fields }) => {
            const ang = fields.filter((f) => f.number && (ANGLE_NAME.test(f.name) || UNIT_WORDS.test(f.name)));
            const unit = (f) => (/radian/i.test(f.doc + f.name) ? 'radians' : /degree/i.test(f.doc + f.name) ? 'degrees' : null);
            const deg = ang.filter((f) => unit(f) === 'degrees'), rad = ang.filter((f) => unit(f) === 'radians');
            const minority = deg.length >= rad.length ? rad : deg;
            return { items: deg.length + rad.length, violations: minority.map((f) => `${f.owner}.${f.name} (${unit(f)})`), detail: { degrees: deg.length, radians: rad.length } };
        } }),
    rule({ id: 'H4', layer: 'house', title: 'Points in: Point3 or Vector3Like; out: Point3; one matrix type', sources: ['grammar'], metric: 'shapes',
        check: ({ fields }) => {
            const shape = (t) => (/^(readonly )?\[number, number, number\]$/.test(t) ? (t.startsWith('readonly') ? 'readonly tuple' : 'mutable tuple')
                : /^Point3$/.test(t) ? 'Point3' : /Vec3Like$/.test(t) ? 'Vec3Like' : /^Vector3$/.test(t) ? 'Vector3' : /^Vec3$/.test(t) ? 'Vec3'
                    : /Mat4Like|Matrix4$/.test(t) ? `matrix ${t}` : null);
            const pts = fields.map((f) => ({ f, s: shape(f.type) })).filter((x) => x.s);
            const counts = {};
            for (const { s } of pts) counts[s] = (counts[s] ?? 0) + 1;
            const ok = new Set(['Point3', 'Vector3Like', 'Vec3Like', 'readonly tuple']);
            return { items: pts.length, violations: pts.filter((x) => !ok.has(x.s) && !x.s.startsWith('matrix')).map((x) => `${x.f.owner}.${x.f.name}: ${x.s}`), detail: counts };
        } }),
    rule({ id: 'H5', layer: 'house', title: 'Variants are told apart by kind', sources: ['grammar'],
        check: ({ unions }) => ({ items: unions.length, violations: unions.filter((u) => u.discriminant !== 'kind' && u.discriminant !== 'ok').map((u) => `${u.name}: ${u.discriminant ?? 'none'}`) }) }),
];

/** Every refusal code the verb guide's table lists, by verb. */
export function parseCodes(markdown) {
    const start = markdown.indexOf('| Verb | Its own codes |');
    if (start < 0) return [];
    const out = [];
    for (const line of markdown.slice(start).split('\n').slice(2)) {
        if (!line.startsWith('|')) break;
        const [, verb, list] = line.split('|').map((s) => s.trim());
        out.push({ verb: verb.replace(/`/g, ''), codes: [...list.matchAll(/`([^`]+)`/g)].map((m) => m[1]) });
    }
    return out;
}

export function score(surface) {
    const results = [];
    const owners = (x) => new Set(x.names ? [] : x.owners ?? surface.names.filter((n) => n.entry === x.entry).map((n) => n.name));
    const exempt = EXEMPTIONS.map((x) => ({ rules: new Set(x.rules), owners: owners(x), names: new Set(x.names ?? []) }));
    const head = (v) => (typeof v === 'string' ? v.split(/[.:( ]/)[0] : '');
    for (const r of RULES) {
        const res = r.check(surface);
        const skip = exempt.filter((x) => x.rules.has(r.id));
        if (res && skip.length) res.violations = res.violations.filter((v) => !skip.some((x) => x.owners.has(head(v)) || x.names.has(v)));
        if (!res) { results.push({ id: r.id, layer: r.layer, title: r.title, sources: r.sources, skipped: true }); continue; }
        const s = res.score ?? (res.items ? 1 - res.violations.length / res.items : 1);
        results.push({ id: r.id, layer: r.layer, title: r.title, sources: r.sources, items: res.items, violationCount: res.violations.length, score: Math.max(0, s), violations: res.violations, detail: res.detail });
    }
    // Call checks need the checkout's verbs running, so past releases have none: they are
    // reported on their own and left out of the layer scores, which stay comparable.
    const dynamic = new Set(RULES.filter((r) => r.dynamic).map((r) => r.id));
    const mean = (layer) => { const xs = results.filter((r) => r.layer === layer && !r.skipped && !dynamic.has(r.id)); return xs.length ? xs.reduce((a, r) => a + r.score, 0) / xs.length : null; };
    return { ruleset: RULESET, consensus: mean('consensus'), house: mean('house'), results };
}
