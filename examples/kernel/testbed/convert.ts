/**
 * Moves a script written for kernel 0.1 to 0.2: the renames and moves in
 * `docs/kernel/MIGRATING_0.2.md`, applied where they are mechanical, and a
 * note with the 0.2 form where they need a person (a mesh read from
 * inside, a Boolean that returned a new mesh). No DOM: the page calls it,
 * and Node tests it.
 *
 * It reads the script as text, not as a syntax tree: names in comments
 * and strings are left alone (a refusal code in a string is the one
 * exception), and a change is made only where its context says what the
 * name is (an operand name inside that verb's call, a field after `.`).
 */

/** One edit the converter made. */
export interface Change {
    /** The script line (1-based) it was made on, before converting. */
    line: number;
    from: string;
    to: string;
}

/** A 0.1 use the converter left for a person, with the 0.2 form. */
export interface Note {
    line: number;
    /** The 0.1 name as written. */
    name: string;
    /** What to write in 0.2, from the migration guide. */
    message: string;
}

export interface Conversion {
    source: string;
    changes: Change[];
    notes: Note[];
}

// --- The tables (docs/kernel/MIGRATING_0.2.md) -------------------------------------

/** Names exported by 0.1 under another name in 0.2. */
const RENAMED_EXPORTS: Record<string, string> = {
    HalfEdgeMesh: 'Model',
    kernelTessellation: 'tessellate',
    kernelQuery: 'query',
    paperPageSVG: 'paperPageSvg',
    paperPDF: 'paperPdf',
    paperPagesPDF: 'paperPagesPdf',
    OffsetOperands: 'OffsetParams',
    readMaterialLibrary: 'validateMaterialLibrary',
    ReadWorkers: 'Workers',
    ReadWorkerLike: 'WorkerLike',
    ReadWorkerScope: 'WorkerScope',
    StlWriteBody: 'PlacedModel',
    FoldUnits: 'LengthUnit',
};

/** Names 0.2 removed with no one-word replacement: what to do instead. */
const REMOVED_EXPORTS: Record<string, string> = {
    meshUnion: 'use the unite verb: await unite(model, { other }) edits model as one undoable step; run it on model.clone() to keep the original.',
    meshDifference: 'use the subtract verb: await subtract(model, { other }) edits model as one undoable step; run it on model.clone() to keep the original.',
    meshIntersection: 'use the intersect verb: await intersect(model, { other }) edits model as one undoable step; run it on model.clone() to keep the original.',
    detectSubRegionDispatch: 'the offset verb pushes, pulls and cuts a region inside a face.',
    subRegionOffset: 'the offset verb pushes, pulls and cuts a region inside a face.',
    carveSubRegionThroughHost: 'the offset verb pushes, pulls and cuts a region inside a face.',
    setMeshPostconditionGate: 'remove it: the check after every edit is always on.',
    setMeshPostconditionRefusalHandler: "read the verb's result: error.code 'postcondition-refused', with the broken rules in error.violations.",
    setMeshPostconditionSkipHandler: "read the verb's notices: the warning 'postcondition-skipped'.",
    MeshHostContext: 'pass the Model itself as the verb\'s subject.',
    KernelBoundingBox: 'query(model).bounds(): { min, max } as [x, y, z], or null.',
    Vec3Target: 'query(model).bounds(): { min, max } as [x, y, z], or null.',
    Face: 'a face is an id now: query(model).faceIds(), query(model).face(id).',
    HalfEdge: 'an edge is an id now: query(model).edgeIds(), query(model).edge(id).',
    Vertex: 'a corner is an id now: query(model).vertexIds(), query(model).position(id).',
    FaceLoopSelector: 'removed with the mesh: read loops through query(model).face(id).outline and .holes.',
    ContainmentResult: 'removed with the mesh.',
};
for (const name of ['loadEditLane', 'loadImprint', 'loadSurfaceArea']) {
    REMOVED_EXPORTS[name] = 'remove it: the main entry loads every part, and await loadKernel() finishes it.';
}
for (const name of ['Vector3', 'Matrix4', 'Box3', 'Euler', 'Line3', 'Matrix3', 'Plane', 'Quaternion', 'Ray', 'Sphere', 'Vector2']) {
    REMOVED_EXPORTS[name] = 'not on the main entry: the verbs take plain [x, y, z]. A host imports it from @commonplace-technologies/kernel/math.';
}
for (const name of ['checkMaterialBuild', 'sheetStockFromMaterial', 'validateMaterial', 'thickenPattern']) {
    REMOVED_EXPORTS[name] = 'moved to @commonplace-technologies/kernel/fabrication, which a testbed script cannot reach.';
}

/** Fields and methods renamed with the same meaning: `.old` becomes `.new`. */
const RENAMED_MEMBERS: Record<string, string> = {
    getUndoStackSize: 'undoCount',
    peekLastCommand: 'lastStep',
    getRecentHistory: 'recentSteps',
    getOccupiedBounds: 'occupiedBounds',
    getRoot: 'root',
    getDefinitionFromPath: 'definitionAt',
    getActiveCamera: 'activeCamera',
    countU: 'uCount',
    countV: 'vCount',
    tA: 'firstParameter',
    tB: 'secondParameter',
    foldSteps: 'foldStepCount',
    rulingNumQuads: 'rulingQuadCount',
    colouredBodies: 'coloredBodies',
    colouredFaces: 'coloredFaces',
    linearRel: 'linearRatio',
    planarityRel: 'planarityRatio',
    resolutionRel: 'resolutionRatio',
    foldVariants: 'foldVariantCount',
    curvedFacets: 'curvedFacetCount',
    leftFaceted: 'stillFacetedCount',
    closedComponents: 'closedComponentCount',
    misalignmentBefore: 'misalignmentBeforeDegrees',
    misalignmentAfter: 'misalignmentAfterDegrees',
};

/** Fields that held radians in 0.1 and hold degrees under a new name in 0.2: a read is converted back to radians, so the script means what it did. */
const DEGREE_FIELDS: Record<string, string> = {
    startAngle: 'startDegrees',
    sweepAngle: 'sweepDegrees',
    phase: 'phaseDegrees',
    halfAngle: 'halfAngleDegrees',
    axisAngleToGrain: 'grainDegrees',
};

/** `.counts()` fields. */
const COUNT_FIELDS: Record<string, string> = { faces: 'faceCount', edges: 'edgeCount', vertices: 'vertexCount' };

/** Mesh reads with no 0.2 field of the same shape. */
const MESH_READS: Record<string, string> = {
    faces: 'query(model).faceIds() for the ids, query(model).counts().faceCount for how many.',
    halfEdges: 'query(model).edgeIds().',
    vertices: 'query(model).vertexIds(), and query(model).position(id) for where.',
    getFaceVertices: 'query(model).face(id).outline: vertex ids in loop order.',
    getBoundingBox: 'query(model).bounds(): { min, max } as [x, y, z], or null for an empty model.',
    toJSON: 'saveModel(model).',
    fromJSON: 'loadModel(document), which answers { ok, model }.',
    position: 'query(model).position(id): [x, y, z].',
    commandManager: 'undo(model) and redo(model); a Model keeps its history inside.',
};

/** Operand names a verb renamed, by the verb as the script calls it. */
const RENAMED_OPERANDS: [RegExp, Record<string, string>][] = [
    [/\b(?:erase|merge|transformEntities)$/, { ids: 'entityIds' }],
    [/\bimprint$/, { faceA: 'firstFaceId', faceB: 'secondFaceId' }],
    [/\bskin$/, { railAId: 'firstRailEdgeId', railBId: 'secondRailEdgeId' }],
    [/\bdevelop$/, { sMin: 'nearDistance', sMax: 'farDistance' }],
    [/\bdraw\.cuboid$/, { shape: 'kind' }],
    [/\bpaperFit$/, { sharpAngle: 'sharpDegrees' }],
];

/** How-words a verb now takes in its options, the third argument. */
const MOVED_TO_OPTIONS: [RegExp, string[]][] = [
    [/\b(?:unite|subtract|intersect)$/, ['exactOnly']],
    [/\bsweep$/, ['orientation']],
    [/\bfold$/, ['followMarks', 'whole', 'contact', 'bend', 'allowedStrain']],
    [/\bfoldUpNet$/, ['contact']],
    [/\b(?:transformEntities|planTransform)$/, ['imprint', 'bend', 'foldVariant', 'curved', 'arcRule', 'twistCurved']],
];

/** Refusal codes 0.2 renamed. A string holding exactly one of them is changed. */
const RENAMED_CODES: Record<string, string> = {
    'offset.face-too-far': 'too-far', 'offset.frame-inset-too-far': 'too-far',
    'offset.carve-not-exact': 'removes-solid',
    'offset.fuse-not-exact': 'meets-wall', 'offset.sheet-wall-overlap': 'meets-wall',
    'offset.island-undercut': 'undercuts',
    'offset.void-through-wall': 'through-void-wall',
    'offset.self-crossing-solid': 'self-crossing-solid',
    'offset.degenerate-face': 'degenerate-face',
    'offset.cannot-slant': 'cannot-slant',
    'offset.curved-push-unsupported': 'curved-pull-unsupported',
    'offset.strip-through-unsupported': 'through-unsupported',
    'offset.rail-drill-unavailable': 'not-in-build', 'offset.rail-sweep-unavailable': 'not-in-build',
    'offset.frame-inset-curved': 'inset-not-flat', 'offset.frame-inset-not-flat': 'inset-not-flat',
    'offset.frame-outset-off-face': 'outset-off-face',
    'offset.frame-inset-failed': 'unknown-face',
    'offset.not-a-chain': 'not-a-chain',
    'offset.mixed-selection': 'mixed-selection',
    'offset-ladder-intersection-edge': 'edge-between-curved-faces', 'offset-ladder-curve-kind': 'edge-between-curved-faces',
    'offset-surface-not-a-rail-pair': 'surface-cannot-offset',
    'offset-past-focal': 'past-center',
    'sweep.path-folds-back': 'path-folds-back', 'sweep.curved-profile-path': 'path-curve-kind',
    'sweep.translation-path': 'translation-path', 'sweep.walls-fold-flat': 'walls-fold-flat',
    'ellipse-on-curved-wall': 'host-kind-unsupported',
    'skin-rejected': 'cannot-build', 'patch-rejected': 'cannot-build', 'kernel-rejected': 'cannot-build',
    'has-hole': 'has-holes', 'face-has-holes': 'has-holes', 'face-too-few-corners': 'too-few-corners', 'face-curved-edges': 'curved-edge',
    'invalid-operand': 'invalid-solid',
};
for (const code of ['offset-ladder-zero', 'offset-group-zero', 'offset.frame-inset-zero', 'offset.rejected']) RENAMED_CODES[code] = 'zero-distance';
for (const code of ['offset-ladder-loading', 'offset.composer-loading', 'offset.join-loading', 'offset.rail-sweep-loading']) RENAMED_CODES[code] = 'loading';
for (const code of [
    'offset-ladder-refused', 'offset-group-refused', 'offset-wall-refused', 'offset-chain-refused', 'offset.composer-failed',
    'offset.sweep-failed', 'offset.sub-region-failed', 'offset.through-cut-failed', 'offset.rail-offset-failed',
    'offset.rail-sweep-failed', 'offset.patch-push-refused', 'offset.invalid-result',
]) RENAMED_CODES[code] = 'cannot-build';

/** Names a conversion removes from the script's calls, so they leave its `const { … } = kernel;` too. */
const GONE = new Set(['meshVerbContext', 'computeMassProperties']);

/** The add-on packages, by the name a testbed script has them under. */
const PACKAGES: Record<string, string> = {
    '@commonplace-technologies/kernel': 'kernel',
    '@commonplace-technologies/kernel-step': 'step',
    '@commonplace-technologies/kernel-ifc': 'ifc',
};

/** Readers whose refusal moved under `error`, and whose `mesh` is `model`. */
const READERS = /^(?:readStep|readIfc|readStl|readFold|readDxf|paperFit)$/;

/** The 0.2 names a conversion can bring in, which the script then takes from `kernel`. */
const KERNEL_NAMES = new Set(['Model', 'query', 'tessellate', 'saveModel', 'loadModel', 'undo', 'redo', 'paperPageSvg', 'paperPdf', 'paperPagesPdf', 'validateMaterialLibrary']);

// --- Reading the script ----------------------------------------------------------

/** Where the script is code, as opposed to comment or string: one flag per character. */
function codeMask(source: string): { code: Uint8Array; strings: [number, number][] } {
    const code = new Uint8Array(source.length);
    const strings: [number, number][] = [];
    /** Template literals open, by the brace depth of each `${`. */
    const templates: number[] = [];
    let depth = 0;
    let i = 0;
    const templateText = (from: number): number => {
        let j = from;
        while (j < source.length && source[j] !== '`' && !(source[j] === '$' && source[j + 1] === '{')) j += source[j] === '\\' ? 2 : 1;
        return j;
    };
    while (i < source.length) {
        const c = source[i];
        const next = source[i + 1];
        if (c === '/' && next === '/') { const end = source.indexOf('\n', i); i = end < 0 ? source.length : end; continue; }
        if (c === '/' && next === '*') { const end = source.indexOf('*/', i + 2); i = end < 0 ? source.length : end + 2; continue; }
        if (c === '"' || c === "'") {
            let j = i + 1;
            while (j < source.length && source[j] !== c && source[j] !== '\n') j += source[j] === '\\' ? 2 : 1;
            strings.push([i + 1, j]);
            i = j + 1;
            continue;
        }
        if (c === '`' || (c === '}' && templates.length > 0 && templates[templates.length - 1] === depth)) {
            if (c === '}') templates.pop();
            const j = templateText(i + 1);
            if (source[j] === '$') { templates.push(depth); i = j + 2; } else i = j + 1;
            continue;
        }
        if (c === '{') depth++;
        if (c === '}') depth--;
        code[i] = 1;
        i++;
    }
    return { code, strings };
}

const lineAt = (source: string, index: number): number => {
    let line = 1;
    for (let i = 0; i < index; i++) if (source.charCodeAt(i) === 10) line++;
    return line;
};

/** The index just past the bracket that closes the one at `open`, in code. */
function closing(source: string, code: Uint8Array, open: number): number {
    const pairs: Record<string, string> = { '(': ')', '[': ']', '{': '}' };
    const stack: string[] = [];
    for (let i = open; i < source.length; i++) {
        if (!code[i]) continue;
        const c = source[i];
        if (pairs[c]) stack.push(pairs[c]);
        else if (c === stack[stack.length - 1]) { stack.pop(); if (stack.length === 0) return i + 1; }
    }
    return -1;
}

/** The top-level comma-separated parts of `source[from, to)`, as index ranges. */
function parts(source: string, code: Uint8Array, from: number, to: number): [number, number][] {
    const out: [number, number][] = [];
    let start = from;
    for (let i = from; i < to; i++) {
        if (!code[i]) continue;
        const c = source[i];
        if (c === '(' || c === '[' || c === '{') { i = closing(source, code, i) - 1; if (i < 0) return out; continue; }
        if (c === ',') { out.push([start, i]); start = i + 1; }
    }
    if (source.slice(start, to).trim() !== '') out.push([start, to]);
    return out;
}

/** Every call in code: its callee as written (`draw.cuboid`), and its argument parentheses. */
function* calls(source: string, code: Uint8Array): Generator<{ callee: string; open: number; close: number }> {
    const re = /([A-Za-z_$][\w$]*(?:\s*\.\s*[A-Za-z_$][\w$]*)*)\s*\(/g;
    for (const m of source.matchAll(re)) {
        const open = m.index + m[0].length - 1;
        if (!code[m.index] || !code[open]) continue;
        const close = closing(source, code, open);
        if (close > 0) yield { callee: m[1].replace(/\s+/g, ''), open, close };
    }
}

// --- Converting -----------------------------------------------------------------

interface Edit { start: number; end: number; text: string }

class Pass {
    readonly edits: Edit[] = [];
    readonly mask: ReturnType<typeof codeMask>;
    constructor(readonly source: string, readonly changes: Change[], readonly notes: Note[]) {
        this.mask = codeMask(source);
    }
    isCode(i: number): boolean { return this.mask.code[i] === 1; }
    edit(start: number, end: number, text: string, record = true): void {
        if (this.edits.some((e) => start < e.end && e.start < end)) return;
        this.edits.push({ start, end, text });
        if (record) this.changes.push({ line: lineAt(this.source, start), from: this.source.slice(start, end), to: text });
    }
    note(index: number, name: string, message: string): void {
        const line = lineAt(this.source, index);
        if (!this.notes.some((n) => n.line === line && n.name === name)) this.notes.push({ line, name, message });
    }
    apply(): string {
        let out = this.source;
        for (const e of [...this.edits].sort((a, b) => b.start - a.start)) out = out.slice(0, e.start) + e.text + out.slice(e.end);
        return out;
    }
}

/** `import { a, b as c } from '@commonplace-technologies/kernel'` becomes `const { a, b: c } = kernel;`: a script has the packages in scope. */
function importsToScope(p: Pass): void {
    const re = /import\s+(type\s+)?\{([^}]*)\}\s*from\s*['"](@commonplace-technologies\/[\w-]+)['"];?/g;
    for (const m of p.source.matchAll(re)) {
        if (!p.isCode(m.index)) continue;
        const scope = PACKAGES[m[3]];
        if (!scope) { p.note(m.index, m[3], 'a testbed script has kernel, step and ifc in scope, and no other package.'); continue; }
        if (m[1]) { p.edit(m.index, m.index + m[0].length, '', false); continue; }
        const names = m[2].split(',').map((n) => n.trim()).filter((n) => n && !n.startsWith('type '))
            .map((n) => n.replace(/\s+as\s+/, ': '));
        p.edit(m.index, m.index + m[0].length, `const { ${names.join(', ')} } = ${scope};`);
    }
    for (const m of p.source.matchAll(/import\s+\*\s+as\s+([\w$]+)\s+from\s*['"](@commonplace-technologies\/[\w-]+)['"];?/g)) {
        const scope = PACKAGES[m[2]];
        if (p.isCode(m.index) && scope) p.edit(m.index, m.index + m[0].length, m[1] === scope ? '' : `const ${m[1]} = ${scope};`);
    }
}

/** `meshVerbContext(x)` and `computeMassProperties(x)`: the model is the subject now. */
function contextCalls(p: Pass): void {
    for (const call of calls(p.source, p.mask.code)) {
        const name = call.callee;
        const inner = p.source.slice(call.open + 1, call.close - 1).trim();
        const start = call.open - name.length;
        if (p.source.slice(start, call.open) !== name) continue;
        if (name === 'meshVerbContext') p.edit(start, call.close, inner);
        else if (name === 'computeMassProperties') p.edit(start, call.close, `query(${inner}).massProperties()`);
    }
}

/** Operand renames and how-words moved to the options, inside each verb's call. */
function operands(p: Pass): void {
    for (const call of calls(p.source, p.mask.code)) {
        const args = parts(p.source, p.mask.code, call.open + 1, call.close - 1);
        const operandArg = args[1];
        if (!operandArg) continue;
        const text = p.source.slice(operandArg[0], operandArg[1]);
        const brace = operandArg[0] + text.indexOf('{');
        if (text.trim()[0] !== '{') continue;
        const end = closing(p.source, p.mask.code, brace);
        const props = parts(p.source, p.mask.code, brace + 1, end - 1);
        const keyOf = (range: [number, number]): { key: string; at: number } | null => {
            const m = /^\s*([A-Za-z_$][\w$]*)\s*(:|,|$)/.exec(p.source.slice(range[0], range[1]));
            return m ? { key: m[1], at: range[0] + m[0].indexOf(m[1]) } : null;
        };
        for (const [verb, renames] of RENAMED_OPERANDS) {
            if (!verb.test(call.callee)) continue;
            for (const range of props) {
                const k = keyOf(range);
                if (k && renames[k.key]) p.edit(k.at, k.at + k.key.length, renames[k.key]);
            }
        }
        if (/\bdraw\.arcCenterRadius$/.test(call.callee)) {
            for (const range of props) {
                const m = /^(\s*)sweep\s*:\s*([\s\S]*?)(\s*)$/.exec(p.source.slice(range[0], range[1]));
                if (m) p.edit(range[0], range[1], `${m[1]}sweepDegrees: ${degrees(m[2])}${m[3]}`);
            }
        }
        for (const [verb, keys] of MOVED_TO_OPTIONS) {
            if (!verb.test(call.callee)) continue;
            const moved = props.filter((r) => { const k = keyOf(r); return k !== null && keys.includes(k.key); });
            if (moved.length === 0) continue;
            const words = moved.map((r) => p.source.slice(r[0], r[1]).trim());
            const kept = props.filter((r) => !moved.includes(r)).map((r) => p.source.slice(r[0], r[1]).trim());
            const options = args[2] ? p.source.slice(args[2][0], args[2][1]).trim() : null;
            if (options !== null && !/^\{[\s\S]*\}$/.test(options)) { p.note(call.open, call.callee, `${words.join(', ')} go in the options, the third argument.`); continue; }
            const merged = options === null ? `{ ${words.join(', ')} }` : `{ ${[...words, options.slice(1, -1).trim()].filter(Boolean).join(', ')} }`;
            const end2 = args[2] ? args[2][1] : operandArg[1];
            p.edit(operandArg[0], end2, ` { ${kept.join(', ')} }, ${merged}`);
        }
    }
}

/** A cuboid's base written apart from the call (`base: { shape: 'rectangle', … }`): its `shape` is `kind`. */
function baseShape(p: Pass): void {
    for (const m of p.source.matchAll(/\bbase\s*:\s*\{\s*(shape)\s*:/g)) {
        const at = m.index + m[0].lastIndexOf('shape');
        if (p.isCode(at)) p.edit(at, at + 'shape'.length, 'kind');
    }
}

/**
 * The TypeScript a host's code carries and a testbed script (JavaScript)
 * cannot: `as const`, a `!` that says a value is there, and a parameter's
 * or a variable's plain type. Anything more is left, and the run says
 * where it stopped.
 */
function typesToScript(p: Pass): void {
    const strip = (re: RegExp, keep: (m: RegExpMatchArray) => string): void => {
        for (const m of p.source.matchAll(re)) if (p.isCode(m.index)) p.edit(m.index, m.index + m[0].length, keep(m), false);
    };
    strip(/\s+as\s+const\b/g, () => '');
    strip(/([\w$)\]])!(?=[.)\],;\s])/g, (m) => m[1]);
    strip(/([(,]\s*[\w$]+)\s*:\s*(?:number|string|boolean|unknown|any)(?:\[\])?(?=\s*[,)=])/g, (m) => m[1]);
    strip(/((?:const|let|var)\s+[\w$]+)\s*:\s*(?:number|string|boolean|unknown|any)(?:\[\])?(?=\s*=)/g, (m) => m[1]);
}

/** A sweep in radians as degrees: `Math.PI / 2` reads 90, anything else is converted where it is. */
function degrees(radians: string): string {
    const r = radians.replace(/\s+/g, '');
    if (r === 'Math.PI') return '180';
    const over = /^Math\.PI\/(\d+(?:\.\d+)?)$/.exec(r);
    if (over) return String(+(180 / Number(over[1])).toFixed(10));
    const times = /^(\d+(?:\.\d+)?)\*Math\.PI(?:\/(\d+(?:\.\d+)?))?$/.exec(r);
    if (times) return String(+((Number(times[1]) * 180) / Number(times[2] ?? 1)).toFixed(10));
    if (/^-?\d+(?:\.\d+)?$/.test(r)) return String(+((Number(r) * 180) / Math.PI).toFixed(6));
    return `(${radians}) * 180 / Math.PI`;
}

/** `console.log` prints to the browser's console, which the page does not show: a script prints with `print`. */
function consoleLog(p: Pass): void {
    for (const m of p.source.matchAll(/\bconsole\s*\.\s*log\b/g)) if (p.isCode(m.index)) p.edit(m.index, m.index + m[0].length, 'print');
}

/** Exported names: renamed in code, or a note for what has no one-word replacement. */
function exportedNames(p: Pass): void {
    for (const m of p.source.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)/g)) {
        const name = m[1];
        if (!p.isCode(m.index)) continue;
        // A key in an object literal (`{ Face: 1 }`) is not the export.
        if (/^\s*:/.test(p.source.slice(m.index + name.length)) && !/\{\s*$|,\s*$/.test(p.source.slice(0, m.index))) continue;
        if (Object.hasOwn(RENAMED_EXPORTS, name)) p.edit(m.index, m.index + name.length, RENAMED_EXPORTS[name]);
        else if (Object.hasOwn(REMOVED_EXPORTS, name) && /\bkernel\b|^[A-Z]|\(/.test(name + p.source.slice(m.index + name.length, m.index + name.length + 1))) {
            p.note(m.index, name, REMOVED_EXPORTS[name]);
        }
    }
}

/** Fields and methods after `.`, and reader results. */
function members(p: Pass): void {
    const readerResults = new Set<string>();
    for (const m of p.source.matchAll(/(?:const|let|var)\s+([\w$]+)\s*=\s*(?:await\s+)?(?:[\w$]+\.)?([\w$]+)\s*\(/g)) {
        if (p.isCode(m.index) && READERS.test(m[2])) readerResults.add(m[1]);
    }
    for (const m of p.source.matchAll(/\.\s*([A-Za-z_$][\w$]*)/g)) {
        const name = m[1];
        const at = m.index + m[0].length - name.length;
        if (!p.isCode(at) || !p.isCode(m.index)) continue;
        // A spread (`...faces`) is no member read.
        if (p.source[m.index - 1] === '.') continue;
        const before = /([\w$)\]]+)\s*$/.exec(p.source.slice(Math.max(0, m.index - 100), m.index))?.[1] ?? '';
        if (before === '') continue;
        if (Object.hasOwn(RENAMED_MEMBERS, name)) { p.edit(at, at + name.length, RENAMED_MEMBERS[name]); continue; }
        if (Object.hasOwn(DEGREE_FIELDS, name)) {
            // A read keeps its radians; the edit says so where it is made.
            const from = holderStart(p.source, m.index);
            if (from < m.index && p.isCode(from)) p.edit(from, at + name.length, `(${p.source.slice(from, m.index).trim()}.${DEGREE_FIELDS[name]} * Math.PI / 180)`);
            continue;
        }
        if (Object.hasOwn(COUNT_FIELDS, name) && /counts\(\s*\)\s*$/.test(p.source.slice(Math.max(0, m.index - 20), m.index))) { p.edit(at, at + name.length, COUNT_FIELDS[name]); continue; }
        if (readerResults.has(before) && (name === 'code' || name === 'message')) { p.edit(at, at + name.length, `error.${name}`); continue; }
        if (readerResults.has(before) && name === 'mesh') { p.edit(at, at + name.length, 'model'); continue; }
        if (Object.hasOwn(MESH_READS, name) && name !== 'position' && !(name === 'faces' && /^\.\s*(?:length|map|filter|forEach)/.test(p.source.slice(at + name.length)))) {
            if (name === 'faces' || name === 'halfEdges' || name === 'vertices') {
                if (/^\.\s*(?:size|keys|values|get|has)\b/.test(p.source.slice(at + name.length))) p.note(at, name, MESH_READS[name]);
            } else p.note(at, name, MESH_READS[name]);
        } else if (name === 'position' && /^[\w$]*(?:vertex|Vertex|v)$/.test(before)) p.note(at, name, MESH_READS.position);
    }
}

/** Where the expression a `.` reads from starts: names, dots, and balanced calls and indexes, walking back. */
function holderStart(source: string, dot: number): number {
    let i = dot;
    while (i > 0) {
        const c = source[i - 1];
        if (/[\w$.]/.test(c)) { i--; continue; }
        if (c === ')' || c === ']') {
            const open = c === ')' ? '(' : '[';
            let depth = 0;
            let j = i - 1;
            for (; j >= 0; j--) {
                if (source[j] === c) depth++;
                else if (source[j] === open && --depth === 0) break;
            }
            if (j < 0) break;
            i = j;
            continue;
        }
        break;
    }
    return i;
}

/** Refusal codes in strings. */
function codes(p: Pass): void {
    for (const [start, end] of p.mask.strings) {
        const text = p.source.slice(start, end);
        if (Object.hasOwn(RENAMED_CODES, text)) p.edit(start, end, RENAMED_CODES[text]);
    }
}

/** The names the conversion brought in, added to the script's `const { … } = kernel;`. */
function scope(source: string): string {
    const mask = codeMask(source);
    const used = new Set<string>();
    for (const m of source.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)/g)) if (mask.code[m.index] && KERNEL_NAMES.has(m[1])) used.add(m[1]);
    const head = /const\s*\{([^}]*)\}\s*=\s*kernel\s*;/.exec(source);
    const declared = new Set((head?.[1] ?? '').split(',').map((n) => n.trim().split(/\s*:\s*/).pop()!).filter(Boolean));
    // A name declared by the script itself is its own.
    const own = new Set([...source.matchAll(/(?:const|let|var|function|class)\s+([\w$]+)/g)].map((m) => m[1]));
    const missing = [...used].filter((n) => !declared.has(n) && !own.has(n)).sort();
    if (missing.length === 0) {
        if (!head) return source;
    }
    if (head) {
        const names = [...new Set([...head[1].split(',').map((n) => n.trim()).filter((n) => n && !GONE.has(n)), ...missing])];
        return source.slice(0, head.index) + `const { ${names.join(', ')} } = kernel;` + source.slice(head.index + head[0].length);
    }
    return `const { ${missing.join(', ')} } = kernel;\n${source}`;
}

/** Whether a script reads as written for 0.1: any name, operand or field the converter would change or flag. */
export function looksLike01(source: string): boolean {
    const result = convert(source);
    return result.changes.length > 0 || result.notes.length > 0;
}

/** Convert a 0.1 script to 0.2. A script already on 0.2 comes back unchanged, with no changes and no notes. */
export function convert(source: string): Conversion {
    const changes: Change[] = [];
    const notes: Note[] = [];
    // Each pass reads the previous one's text, so a later pass sees earlier edits; line numbers stay those of the original until imports move lines.
    let text = source;
    for (const step of [importsToScope, typesToScript, contextCalls, operands, baseShape, exportedNames, members, codes, consoleLog]) {
        // console.log is no 0.1 name: it is changed only in a script being converted for other reasons.
        if (step === consoleLog && changes.length === 0) continue;
        const pass = new Pass(text, changes, notes);
        step(pass);
        text = pass.apply();
    }
    if (changes.length > 0) text = scope(text);
    // An import left as a blank line, and a `kernel` destructuring repeated, read as noise.
    text = text.replace(/^\s*\n(?=\s*const \{[^}]*\} = kernel;)/, '');
    notes.sort((a, b) => a.line - b.line);
    changes.sort((a, b) => a.line - b.line);
    return { source: text, changes, notes };
}
