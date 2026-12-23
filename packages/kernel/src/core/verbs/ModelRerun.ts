/**
 * Run one copy's edits again on the other copy (phase 3 of the diff and
 * three-way merge design: tier 2).
 *
 * Where two copies of one save cannot be merged record by record (both
 * cut one face, or one moved a face the other drew on), the edits one
 * side made (`theirs`, as its save records them in `since.edits`) are run
 * again, in order, on the other side's model (`ours`). An edit names the
 * model's entities by id and its points by place, both as they stood on
 * `theirs`' side, so each is carried over first:
 *
 * - **Ids of the base.** An entity of `base` still in `ours` keeps its id;
 *   one `ours` joined into another is named by the one it went into (from
 *   `ours`' `became` since `base`). One `ours` removed cannot be carried:
 *   the edit is not run.
 * - **Ids `theirs` made.** `theirs`' edits are first run again on `base`,
 *   drawing ids as `theirs`' session drew them (its tag, from the counter
 *   it started at), until the result is `theirs`' saved model record for
 *   record: then each id an edit there drew is known, and the same edit run
 *   on `ours` draws its counterpart, in the same order.
 * - **Points.** A point that lay on a plane of `base` that `ours` moved
 *   along its normal (a face pushed) moves with it, as a line drawn on a
 *   face follows the face.
 *
 * The result is checked as a record merge is (`checkMergedMesh`) and is
 * shown to the person merging before it is kept; nothing here changes
 * `base`, `ours` or `theirs`.
 * @internal
 */
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { loadMesh, saveMesh, type MeshDocument, type MeshEdit } from '../half-edge/MeshDocument';
import { drawEntityIdsAs, entityIdMark, entityIdOf, entityIdParts, entityIdTag } from '../half-edge/EntityId';
import { carrierBand } from '../half-edge/CarrierSync';
import { meshVerbContext } from '../commands/ModelHistory';
import { runNamedVerb } from '../kernelCanRun';
import { checkMergedMesh, type ModelMergeConflict } from './ModelMerge';
import { diffSavedModels, type SavedMeshForm } from './ModelDiff';
import { parseBecame } from './BecameSince';
import type { VerbBecame } from './VerbBecame';

/**
 * Why `theirs`' edits could not be run on `ours`.
 * - `no-edits`: `theirs` does not record its edits since `base`.
 * - `not-reproduced`: run again on `base`, the edits do not make
 *   `theirs`' model, so the ids they name cannot be carried over.
 * - `operand-gone`: an edit names an entity `ours` removed, or one an
 *   earlier edit made that has no counterpart on `ours`.
 * - `refused`: an edit, carried over, was refused on `ours`.
 * @internal
 */
export type ModelRerunFailure = 'no-edits' | 'not-reproduced' | 'operand-gone' | 'refused';

/**
 * `theirs`' edits run again on `ours`: the model they make, the edits as
 * they ran (ids and points carried over), and the checks' conflicts; or
 * why they could not run, and at which edit.
 * @internal
 */
export interface ModelRerun {
    readonly mesh: SavedMeshForm | null;
    /** The edits as run on `ours`, carried over, in order. */
    readonly ran: readonly MeshEdit[];
    readonly failure: ModelRerunFailure | null;
    /** The edit (its place in `theirs`' `since.edits`) that could not run, with the verb's refusal when it refused. */
    readonly at?: number;
    readonly refusal?: { readonly code: string; readonly message: string };
    /** Conflicts the checks found in the model the edits made. */
    readonly conflicts: readonly ModelMergeConflict[];
}

type Form = Record<string, unknown>;
type Point = [number, number, number];

/** Operand keys that hold a point, and those that hold a list of points. */
const POINT_KEYS = new Set(['center', 'start', 'end', 'point', 'through', 'mid', 'from', 'to', 'at']);
const POINTS_KEYS = new Set(['points', 'corners', 'controlPoints']);

function idsOf(form: Form): Set<string> {
    const out = new Set<string>();
    for (const v of Object.values(form)) if (Array.isArray(v)) for (const r of v) if (r && typeof r === 'object' && typeof (r as { id?: unknown }).id === 'string') out.add((r as { id: string }).id);
    return out;
}

function same(a: unknown, b: unknown): boolean {
    if (a === b) return true;
    if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
    if (Array.isArray(a) !== Array.isArray(b)) return false;
    if (Array.isArray(a)) return a.length === (b as unknown[]).length && a.every((x, i) => same(x, (b as unknown[])[i]));
    const ka = Object.keys(a).filter((k) => (a as Form)[k] !== undefined);
    const kb = Object.keys(b).filter((k) => (b as Form)[k] !== undefined);
    return ka.length === kb.length && ka.every((k) => same((a as Form)[k], (b as Form)[k]));
}

/**
 * A saved form without the ids a run draws at random rather than from
 * the counter (each step's `operationId` in a face's `lineage`), which no
 * second run can draw again.
 */
function withoutRunIds(x: unknown): unknown {
    if (Array.isArray(x)) return x.map(withoutRunIds);
    if (x && typeof x === 'object') {
        const out: Form = {};
        for (const [k, v] of Object.entries(x)) if (k !== 'operationId') out[k] = withoutRunIds(v);
        return out;
    }
    return x;
}

function isPoint(x: unknown): x is Point {
    return Array.isArray(x) && x.length === 3 && x.every((c) => typeof c === 'number' && Number.isFinite(c));
}

function loaded(doc: MeshDocument | Form): HalfEdgeMesh | null {
    const result = loadMesh(doc, { tolerances: 'keep' });
    return result.ok ? result.mesh : null;
}

/** Each record id drawn while `run` ran, in the order drawn (this process's counter). */
async function drawnWhile<T>(run: () => Promise<T>): Promise<{ value: T; drawn: [number, number] }> {
    const from = entityIdMark();
    const value = await run();
    return { value, drawn: [from, entityIdMark()] };
}

/** The plane moves `ours` made to `base`'s plane carriers: id → shift along the plane's normal. */
function planeMoves(base: HalfEdgeMesh, ours: HalfEdgeMesh): { normal: Point; offset: number; shift: number }[] {
    const b = base.records.carriers, o = ours.records.carriers;
    if (!b || !o) return [];
    const out: { normal: Point; offset: number; shift: number }[] = [];
    for (const [id, c] of b.carriers) {
        if (c.kind !== 'plane') continue;
        const now = o.plane(id);
        if (!now) continue;
        const [ax, ay, az] = c.normal, [bx, by, bz] = now.normal;
        // Only a plane moved along its own normal: a turned plane carries no point.
        if (ax !== bx || ay !== by || az !== bz) continue;
        if (now.offset !== c.offset) out.push({ normal: [ax, ay, az], offset: c.offset, shift: now.offset - c.offset });
    }
    return out;
}

/**
 * Run `theirs`' edits since `base` again on `ours`. All three are saved
 * documents of one model: `ours` and `theirs` copies of `base`, edited
 * apart. Resolves to the model the edits make, or to why they could not
 * run.
 * @internal
 */
export async function rerunSavedModels(base: MeshDocument, ours: MeshDocument, theirs: MeshDocument): Promise<ModelRerun> {
    const fail = (failure: ModelRerunFailure, extra: Partial<ModelRerun> = {}): ModelRerun => ({ mesh: null, ran: [], failure, conflicts: [], ...extra });
    const edits = theirs.since && theirs.since.version === base.version ? theirs.since.edits : undefined;
    if (!edits) return fail('no-edits');

    // 1. Run the edits again on `base`, drawing `theirs`' ids, until the
    //    result is `theirs` record for record.
    const baseForm = base.mesh as unknown as Form, theirForm = theirs.mesh as unknown as Form;
    const baseIds = idsOf(baseForm);
    const theirNew = [...idsOf(theirForm)].filter((id) => !baseIds.has(id)).map((id) => ({ id, parts: entityIdParts(id) }));
    const tags = new Set(theirNew.map((x) => x.parts?.tag ?? null));
    const ranges: [number, number][] = [];
    if (edits.length > 0) {
        if (tags.size > 1 || tags.has(null)) return fail('not-reproduced');
        const tag = theirNew.length > 0 ? theirNew[0].parts!.tag : entityIdTag();
        const lowest = theirNew.length > 0 ? Math.min(...theirNew.map((x) => x.parts!.counter)) : 0;
        let floor = 0;
        for (const id of baseIds) {
            const p = entityIdParts(id);
            if (p && p.tag === tag && p.counter + 1 > floor) floor = p.counter + 1;
        }
        // The session's first id may be one a later edit removed: start
        // lower, a few at a time. Edits that drew no id run once, as they are.
        const starts: (number | null)[] = [];
        if (theirNew.length === 0) starts.push(null);
        else for (let start = lowest; start >= Math.max(floor, lowest - 64); start--) starts.push(start);
        let reproduced = false;
        for (const start of starts) {
            const mesh = loaded(base);
            if (!mesh) return fail('not-reproduced');
            const ctx = meshVerbContext(mesh);
            ranges.length = 0;
            const restore = start === null ? () => undefined : drawEntityIdsAs(tag, start);
            let ok = true;
            try {
                for (const edit of edits) {
                    const from = entityIdMark();
                    const run = runNamedVerb(ctx, edit.verb, edit.params);
                    const result = run ? await run : null;
                    ranges.push([from, entityIdMark()]);
                    if (!result?.ok) { ok = false; break; }
                }
            } finally {
                restore();
            }
            if (ok && same(withoutRunIds(saveMesh(mesh).mesh), withoutRunIds(theirForm))) { reproduced = true; break; }
        }
        if (!reproduced) return fail('not-reproduced');
    }

    // 2. Carry each edit over to `ours` and run it there.
    const ourMesh = loaded(ours), baseMesh = loaded(base);
    if (!ourMesh || !baseMesh) return fail('not-reproduced');
    const ourIds = idsOf(ours.mesh as unknown as Form);
    const recorded = ours.since && ours.since.version === base.version ? parseBecame(ours.since.became) : null;
    const ourLines: VerbBecame = diffSavedModels(base.mesh as unknown as SavedMeshForm, ours.mesh as unknown as SavedMeshForm, recorded).became;
    const into = new Map<string, string>();
    for (const l of [...ourLines.faces.map((x) => ({ id: x.face, kind: x.kind, from: x.from })), ...ourLines.halfEdges.map((x) => ({ id: x.halfEdge, kind: x.kind, from: x.from }))]) {
        if (l.kind === 'merged' || l.kind === 'kept') for (const f of l.from) if (!ourIds.has(f)) into.set(f, l.id);
    }
    const moves = planeMoves(baseMesh, ourMesh);
    const band = carrierBand(baseMesh);
    const tag = theirNew.length > 0 ? theirNew[0].parts!.tag : null;
    const counterpart = new Map<string, string>(); // `theirs`' made ids → `ours`' run's

    const ctx = meshVerbContext(ourMesh);
    const ran: MeshEdit[] = [];
    for (let k = 0; k < edits.length; k++) {
        let gone = false;
        const carryId = (id: string): string => {
            if (counterpart.has(id)) return counterpart.get(id)!;
            if (baseIds.has(id)) {
                if (ourIds.has(id)) return id;
                const to = into.get(id);
                if (to) return to;
                gone = true;
                return id;
            }
            const p = entityIdParts(id);
            if (p && p.tag === tag) gone = true; // made by an earlier edit, with no counterpart
            return id;
        };
        const carryPoint = (p: Point): Point => {
            const out: Point = [p[0], p[1], p[2]];
            for (const m of moves) {
                const [nx, ny, nz] = m.normal;
                if (Math.abs(nx * p[0] + ny * p[1] + nz * p[2] - m.offset) > band) continue;
                out[0] += nx * m.shift; out[1] += ny * m.shift; out[2] += nz * m.shift;
            }
            return out;
        };
        const carry = (x: unknown, key: string | null): unknown => {
            if (typeof x === 'string') return carryId(x);
            if (key !== null && POINT_KEYS.has(key) && isPoint(x)) return carryPoint(x);
            if (key !== null && POINTS_KEYS.has(key) && Array.isArray(x) && x.every(isPoint)) return x.map((p) => carryPoint(p as Point));
            if (Array.isArray(x)) return x.map((y) => carry(y, key));
            if (x && typeof x === 'object') {
                const out: Form = {};
                for (const [kk, v] of Object.entries(x)) out[kk] = carry(v, kk);
                return out;
            }
            return x;
        };
        const params = carry(edits[k].params, null);
        if (gone) return fail('operand-gone', { at: k, ran });
        const run = runNamedVerb(ctx, edits[k].verb, params);
        if (!run) return fail('refused', { at: k, ran, refusal: { code: 'unknown-verb', message: edits[k].verb } });
        const { value: result, drawn } = await drawnWhile(() => run);
        if (!result.ok) return fail('refused', { at: k, ran, refusal: { code: result.error?.code ?? 'threw', message: result.error?.message ?? '' } });
        ran.push({ verb: edits[k].verb, params });
        // The ids this edit drew on `theirs`' side, and on ours, in order.
        const [a, b] = ranges[k] ?? [0, 0];
        if (tag !== null && b - a === drawn[1] - drawn[0]) {
            const ours0 = drawn[0];
            for (let i = 0; i < b - a; i++) counterpart.set(entityIdOf(tag, a + i), entityIdOf(entityIdTag(), ours0 + i));
        }
    }
    const conflicts = checkMergedMesh(ourMesh);
    return { mesh: conflicts.length === 0 ? (saveMesh(ourMesh).mesh as unknown as SavedMeshForm) : null, ran, failure: null, conflicts };
}
