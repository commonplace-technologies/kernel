/**
 * The one operand parse every public verb and `canRun` run before the
 * verb (contract in `docs/kernel/REFUSALS.md`, "The general codes"):
 * operands that are not the verb's public shape refuse with
 * `invalid-operands` and a sentence naming the field, never `threw`,
 * never a misleading sentence from deeper in the verb, and never a
 * silent run. A field the verb does not take is refused too.
 *
 * Each verb's schema is the one its own module declares (the MCP tools
 * and the verbs' own checks read the same), except where the verb has
 * none: the Booleans, `move` and `transformEntities`, written here.
 * `kernelApi.types.test.ts` checks that every operand object the public
 * type allows passes its schema's type.
 * @internal
 */
import { z } from 'zod';
import type { KernelVerbName } from './kernelCanRun';
import { drawArcParams, drawCenterRadiusArcParams, drawTwoPointArcParams } from './verbs/arcVerb';
import { bicubicPatchParams } from './verbs/bicubicPatchVerb';
import { drawCircleParams, drawEllipseParams } from './verbs/circleVerb';
import { cuboidParams } from './verbs/cuboidVerb';
import { drawCurveParams } from './verbs/curveVerb';
import { foldCurvedCreaseParams } from './verbs/curvedFoldVerb';
import { makeDevelopableParams, tangentDevelopableParams } from './verbs/developableVerb';
import { eraseEntitiesParams } from './verbs/eraseEntitiesVerb';
import { filletCornerParams } from './verbs/filletCornerVerb';
import { filletSolidEdgeParams } from './verbs/filletSolidEdgeVerb';
import { foldParams, markCreaseParams } from './verbs/foldVerb';
import { flipGrainParams, propagateGrainParams, rationalizeGrainParams } from './verbs/grainVerb';
import { imprintIntersectionsParams } from './verbs/imprintIntersectionsVerb';
import { foldLayersParams } from './verbs/layerFoldVerb';
import { drawPolylineParams } from './verbs/lineVerb';
import { loftParams } from './verbs/loftVerb';
import { mergeTrianglesParams } from './verbs/mergeTrianglesVerb';
import { foldUpNetParams, layOutNetParams } from './verbs/netVerb';
import { offsetCheckParams, offsetParams } from './verbs/offsetVerb';
import { patchFillParams } from './verbs/patchFillVerb';
import { pathSweepParams } from './verbs/pathSweepVerb';
import { plotPointsParams } from './verbs/pointVerb';
import { drawRectangleParams } from './verbs/rectangleVerb';
import { revolveParams } from './verbs/revolveVerb';
import { skinParams } from './verbs/skinVerb';

/** A `HalfEdgeMesh`, read by its tag so a second copy of the package's class still passes. */
const mesh = z.custom<import('./half-edge/HalfEdgeMesh').HalfEdgeMesh>(
    (v) => typeof v === 'object' && v !== null && (v as { type?: unknown }).type === 'half-edge' && (v as { faces?: unknown }).faces instanceof Map,
    { message: 'Expected a HalfEdgeMesh.' },
);

/** A `Mat4Like`: an object whose `elements` are the matrix's 16 numbers (an array or a typed array). */
const mat4 = z.object({
    elements: z.custom<ArrayLike<number>>(
        (v) => (Array.isArray(v) || (ArrayBuffer.isView(v) && !(v instanceof DataView)))
            && (v as ArrayLike<unknown>).length === 16
            && Array.from(v as ArrayLike<unknown>).every((n) => typeof n === 'number'),
        { message: 'Expected the matrix\'s 16 numbers, column by column.' },
    ),
});

const combineParams = z.object({ other: mesh, exactOnly: z.boolean().optional() });

const transformMove = {
    matrix: mat4,
    options: z.object({
        bend: z.enum(['twist', 'flat', 'fold']).optional(),
        foldVariant: z.number().optional(),
        curved: z.enum(['hold', 'follow']).optional(),
        arcRule: z.enum(['angle', 'radius', 'tangent']).optional(),
        twistCurved: z.boolean().optional(),
    }).optional(),
    imprint: z.boolean().optional(),
};
const transformEntitiesParams = z.union([
    z.object({ entityIds: z.array(z.string()), ...transformMove }),
    z.object({ ids: z.array(z.string()).describe('The earlier name of entityIds, read until 0.2.0.'), ...transformMove }),
]);

/**
 * Each public verb's operand schema, by the name `canRun` takes.
 * @internal
 */
export const VERB_OPERANDS = {
    'draw.line': drawPolylineParams,
    'draw.rectangle': drawRectangleParams,
    'draw.points': plotPointsParams,
    'draw.circle': drawCircleParams,
    'draw.ellipse': drawEllipseParams,
    'draw.arc': drawArcParams,
    'draw.arcTwoPoint': drawTwoPointArcParams,
    'draw.arcCenterRadius': drawCenterRadiusArcParams,
    'draw.curve': drawCurveParams,
    'draw.cuboid': cuboidParams,
    loft: loftParams,
    revolve: revolveParams,
    skin: skinParams,
    sweep: pathSweepParams,
    imprint: imprintIntersectionsParams,
    merge: mergeTrianglesParams,
    erase: eraseEntitiesParams,
    unite: combineParams,
    subtract: combineParams,
    intersect: combineParams,
    move: z.object({ matrix: mat4 }),
    transformEntities: transformEntitiesParams,
    offset: offsetParams,
    develop: z.union([makeDevelopableParams, tangentDevelopableParams]),
    regrain: z.union([flipGrainParams, propagateGrainParams, rationalizeGrainParams]),
    markCrease: markCreaseParams,
    fold: foldParams,
    foldCurvedCrease: foldCurvedCreaseParams,
    foldLayers: foldLayersParams,
    layOutNet: layOutNetParams,
    foldUpNet: foldUpNetParams,
    fillet: z.union([filletSolidEdgeParams, filletCornerParams]),
    patch: z.union([patchFillParams, bicubicPatchParams]),
} as const satisfies { [V in KernelVerbName]: z.ZodType };

/**
 * The amount `canRun` lets a host leave out, by verb, and a stand-in the
 * parse reads in its place (`CanRunOperands`); Offset's own check schema
 * leaves its amounts optional already.
 */
const CAN_RUN_AMOUNT: Partial<Record<KernelVerbName, string>> = { revolve: 'degrees', fillet: 'radius' };

/**
 * Why `params` are not verb `verb`'s operands, as the sentence an
 * `invalid-operands` refusal carries, or `null` when they are: not an
 * object, a number that is not finite, a field of the wrong shape, a
 * field missing, or a field the verb does not take. With `canRun`, the
 * verb's amount may be left out.
 * @internal
 */
export function operandFault(verb: KernelVerbName, params: unknown, options: { canRun?: boolean } = {}): string | null {
    const finite = finiteFault(params);
    if (finite) return `${verb}: ${finite}`;
    let schema: z.ZodType = VERB_OPERANDS[verb];
    let input = params as Record<string, unknown>;
    if (options.canRun) {
        if (verb === 'offset') schema = offsetCheckParams;
        const amount = CAN_RUN_AMOUNT[verb];
        if (amount && input[amount] === undefined) input = { ...input, [amount]: 1 };
    }
    const parsed = schema.safeParse(input);
    if (!parsed.success) {
        const said = issueSentence(parsed.error.issues[0], input, schema);
        const more = parsed.error.issues.length - 1;
        return `${verb}: ${said}${more > 0 ? ` (and ${more} more)` : ''}`;
    }
    const extra = extraField(params, parsed.data, 'operands');
    return extra ? `${verb}: ${extra} is not an operand ${verb} takes.` : null;
}

/**
 * Why `params` hold a number that is not finite (or are not an object), or
 * `null`. Plain objects, arrays, typed arrays, and the fields of points
 * (`x`, `y`, `z`) and matrices (`elements`) are read; other objects are
 * the kernel's own (a mesh, a context) and are not walked.
 */
function finiteFault(params: unknown): string | null {
    if (params === null || typeof params !== 'object' || Array.isArray(params)) {
        return `The operands must be an object, not ${describe(params)}.`;
    }
    const seen = new Set<object>();
    const walk = (v: unknown, path: string, depth: number): string | null => {
        if (typeof v === 'number') return Number.isFinite(v) ? null : `${path} is ${v}, not a finite number.`;
        if (v === null || typeof v !== 'object' || depth > 16 || seen.has(v)) return null;
        seen.add(v);
        if (ArrayBuffer.isView(v) || Array.isArray(v)) {
            const a = v as unknown as ArrayLike<unknown>;
            for (let i = 0; i < a.length; i++) { const r = walk(a[i], `${path}[${i}]`, depth + 1); if (r) return r; }
            return null;
        }
        const keys = isPlain(v) ? Object.keys(v) : (['x', 'y', 'z', 'elements'] as const).filter((k) => k in v);
        for (const k of keys) { const r = walk((v as Record<string, unknown>)[k], `${path}.${k}`, depth + 1); if (r) return r; }
        return null;
    };
    return walk(params, 'operands', 0);
}

/**
 * The first field of `input` the parse dropped (zod strips fields an
 * object schema does not name), as its path, or `null`. Walks plain
 * objects and arrays only where the parse kept their shape; a field set
 * to `undefined` is the same as one left out.
 */
function extraField(input: unknown, output: unknown, path: string): string | null {
    if (Array.isArray(input) && Array.isArray(output)) {
        for (let i = 0; i < input.length && i < output.length; i++) {
            const r = extraField(input[i], output[i], `${path}[${i}]`);
            if (r) return r;
        }
        return null;
    }
    if (!isPlain(input) || !isPlain(output)) return null;
    for (const [k, v] of Object.entries(input)) {
        if (v === undefined) continue;
        if (!(k in output)) return `${path}.${k}`;
        const r = extraField(v, (output as Record<string, unknown>)[k], `${path}.${k}`);
        if (r) return r;
    }
    return null;
}

function isPlain(v: unknown): v is Record<string, unknown> {
    if (v === null || typeof v !== 'object' || Array.isArray(v)) return false;
    const proto = Object.getPrototypeOf(v);
    return proto === Object.prototype || proto === null;
}

/** `v` in a few words: "a string", "an object", "undefined". */
function describe(v: unknown): string {
    if (v === null) return 'null';
    if (v === undefined) return 'missing';
    if (Array.isArray(v)) return `an array of ${v.length}`;
    if (typeof v === 'string') return `the string ${JSON.stringify(v.length > 24 ? `${v.slice(0, 24)}…` : v)}`;
    if (typeof v === 'object') return isPlain(v) && 'x' in v ? 'an { x, y, z } object' : 'an object';
    return `${typeof v === 'number' ? 'the number' : 'the'} ${String(v)}`;
}

type Issue = z.core.$ZodIssue;
type Key = PropertyKey;

function pathText(path: readonly Key[]): string {
    return path.reduce<string>((s, k) => (typeof k === 'number' ? `${s}[${k}]` : `${s}.${String(k)}`), 'operands');
}

function valueAt(root: unknown, path: readonly Key[]): unknown {
    let v = root;
    for (const k of path) {
        if (v === null || typeof v !== 'object') return undefined;
        v = (v as Record<Key, unknown>)[k];
    }
    return v;
}

/** The schema at `path` under `schema`, through objects, arrays, tuples and optional/default wrappers; `null` past a union. */
function schemaAt(schema: z.ZodType, path: readonly Key[]): z.ZodType | null {
    let s: z.ZodType | null = schema;
    const unwrap = (t: z.ZodType): z.ZodType => {
        const def = t._zod.def as { type: string; innerType?: z.ZodType; in?: z.ZodType };
        if ((def.type === 'optional' || def.type === 'default' || def.type === 'nullable' || def.type === 'prefault' || def.type === 'readonly') && def.innerType) return unwrap(def.innerType);
        if (def.type === 'pipe' && def.in) return unwrap(def.in);
        return t;
    };
    for (const k of path) {
        if (!s) return null;
        const def = unwrap(s)._zod.def as { type: string; shape?: Record<string, z.ZodType>; element?: z.ZodType; items?: z.ZodType[] };
        if (def.type === 'object' && def.shape && typeof k === 'string') s = def.shape[k] ?? null;
        else if (def.type === 'array' && def.element) s = def.element;
        else if (def.type === 'tuple' && def.items && typeof k === 'number') s = def.items[k] ?? null;
        else return null;
    }
    return s ? unwrap(s) : null;
}

/** What a schema expects, in words, for a wrong-type sentence. */
function expectedText(issue: Extract<Issue, { code: 'invalid_type' }>, schema: z.ZodType | null): string {
    if (issue.expected === 'tuple') {
        if (!schema) return 'an array';
        const items = (schema._zod.def as { items?: z.ZodType[] }).items ?? [];
        const numbers = items.every((t) => (t._zod.def as { type: string }).type === 'number');
        if (numbers && items.length === 3) return 'an [x, y, z] array';
        return `an array of ${items.length}`;
    }
    const article = /^[aeiou]/.test(issue.expected) ? 'an' : 'a';
    return `${article} ${issue.expected}`;
}

/** One zod issue as a sentence naming its field. */
function issueSentence(issue: Issue, input: unknown, schema: z.ZodType, prefix: readonly Key[] = []): string {
    const path = [...prefix, ...issue.path];
    const at = pathText(path);
    const got = valueAt(input, path);
    switch (issue.code) {
        case 'invalid_type':
            if (got === undefined) return `${at} is missing.`;
            return `${at} must be ${expectedText(issue, schemaAt(schema, path))}, not ${describe(got)}.`;
        case 'invalid_union': {
            if (issue.errors.length === 0) return `${at} is ${describe(got)}; ${issue.message.replace(/^Invalid /, 'expected a valid ').replace(/\.?$/, '.')}`;
            // The form the operands came closest to: a field the form
            // needs and the operands lack says it is the wrong form, so it
            // weighs most; then the fewest issues.
            const weight = (errors: readonly Issue[]) => errors.reduce(
                (w, i) => w + (i.code === 'invalid_type' && valueAt(input, [...path, ...i.path]) === undefined ? 10 : 1), 0,
            );
            const closest = (issue.errors as Issue[][]).reduce((a, b) => (weight(b) < weight(a) ? b : a));
            return closest.map((i) => issueSentence(i as Issue, input, schema, path)).join(' ');
        }
        case 'unrecognized_keys':
            return `${pathText([...path, issue.keys[0] ?? ''])} is not an operand this verb takes.`;
        default:
            return `${at}: ${issue.message.replace(/\.?$/, '.')}`;
    }
}
