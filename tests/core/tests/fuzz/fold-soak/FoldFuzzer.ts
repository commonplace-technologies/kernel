/**
 * The fold fuzzer: random sequences of Mark Crease and Fold on multi-crease
 * patterns (`foldPatterns.ts`: Miura-ori, waterbomb grids, flat-foldable
 * vertices, random line arrangements), through the public verbs with the
 * postcondition gate on: driven creases with or without the marks'
 * branch, every mark part of the way, panels rigid or bending, contact
 * stopping or passing, folds from a folded state, undo, and the model
 * saved and loaded back.
 *
 * A step fails when:
 *   - the verb threw (`threw`), or refused and still changed the model
 *     (`refusal-changed-model`);
 *   - it committed, and the validator finds a problem the mesh did not
 *     have before (`invalid`);
 *   - the fold was not an isometry of the sheet: an edge changed length
 *     (`stretched`), the panels' area changed (`area`), a vertex's sector
 *     angles stopped summing to 360° (`not-developable`), or the faces are
 *     no longer a sheet (`sheet-lost`);
 *   - it reached its goal and the driven crease is not at the angle asked
 *     (`missed-angle`);
 *   - it was asked to stop where panels meet, no fold before it passed
 *     through, and its panels pass through each other (`passed-through`);
 *   - undo does not give back the model as it was, or redo as it was after
 *     (`undo` / `redo`);
 *   - the model saved (`saveMesh`) and loaded back (`loadMesh`) is not the
 *     same sheet with the same marks (`save-load`).
 * Every other refusal (`locked`, `contact`, `nothing-to-fold`, …) is an
 * answer, counted by its code.
 * @internal
 */
// (Loads the arrangement: a loop a crease closes is filled from it, ADR-080 W23.)
import '../../../../../packages/kernel/src/core/arrangement/ArrangementFaceSync';
import { fold, markCrease, MeshHistory, type VerbResult } from '../../../../../packages/kernel/src/kernel';
import { HalfEdgeMesh } from '../../../../../packages/kernel/src/core/half-edge/HalfEdgeMesh';
import { kernelQuery } from '../../../../../packages/kernel/src/core/half-edge/KernelQuery';
import { validateMesh } from '../../../../../packages/kernel/src/core/half-edge/MeshValidator';
import { readFoldSheet, type FoldSheet } from '../../../../../packages/kernel/src/core/folding/FoldSheet';
import { checkFoldSheet } from '../../../../../packages/kernel/src/core/folding/FoldChecks';
import { FOLD_MIN_STEP } from '../../../../../packages/kernel/src/core/math/tolerances/folding';
import { PanelContact } from '../../../../../packages/kernel/src/core/folding/PanelContact';
import { creasePattern, drawCreasePattern, type PatternSpec } from './foldPatterns';
import { loadMesh, saveMesh } from '../../../../../packages/kernel/src/core/half-edge/MeshDocument';
import { meshVerbContext } from '../../../../../packages/kernel/src/core/kernelApi';

/**
 * One step of a fold sequence.
 * @internal
 */
export type FoldStep =
    | { op: 'mark'; creases: readonly number[]; kinds: readonly number[]; degrees: number }
    | { op: 'fold'; crease: number; degrees: number; followMarks: boolean; contact: 'stop' | 'pass'; bend: boolean }
    | { op: 'progress'; progress: number; contact: 'stop' | 'pass'; bend: boolean }
    | { op: 'undo' }
    | { op: 'file' };

/**
 * A fold sequence: a pattern and what is done to it.
 * @internal
 */
export interface FoldSequence {
    readonly pattern: PatternSpec;
    readonly steps: readonly FoldStep[];
}

/**
 * Why a step failed.
 * @internal
 */
export type FoldFailureKind =
    | 'setup' | 'threw' | 'refusal-changed-model' | 'invalid' | 'stretched' | 'area'
    | 'not-developable' | 'sheet-lost' | 'missed-angle' | 'passed-through' | 'undo' | 'redo' | 'save-load';

/**
 * @internal
 */
export interface FoldFailure {
    kind: FoldFailureKind;
    /** `kind` and the first message, numbers stripped: the class a failure belongs to. */
    signature: string;
    index: number;
    step: FoldStep | null;
    messages: string[];
}

/**
 * What a sequence did.
 * @internal
 */
export interface FoldRun {
    failure: FoldFailure | null;
    /** Refusal codes and outcomes met, for telemetry. */
    outcomes: string[];
    /** False when the spec drew no clean pattern (the run checked nothing). */
    drawn: boolean;
}

/** Lengths and areas are compared to this part of the sheet's size. */
const ISOMETRY_REL = 1e-9;

/**
 * A driven crease that reached its goal is within this of it, degrees:
 * the fold drive's least step (`FOLD_MIN_STEP`). A drive that brings
 * creases shut as it ends (a sheet folded flat) reports `reached` once the
 * driven crease is within that step of its goal, as the kernel's shut
 * creases are within it of 180°.
 */
const ANGLE_DEGREES = (FOLD_MIN_STEP * 180) / Math.PI;

const json = (mesh: HalfEdgeMesh) => JSON.stringify(mesh.toJSON());

const strip = (s: string) => s.replace(/-?\d+(\.\d+)?(e-?\d+)?/g, '#');

function problemsOf(mesh: HalfEdgeMesh): Set<string> {
    // Rule 20 (opt-in) stays off: it reads a crease folded shut (±180°), which
    // the kernel accepts and rule 36 exempts (`foldedStacks`), as a
    // zero-dihedral fold.
    // A rule tag (`[rule36]`) stays whole, in front.
    return new Set(validateMesh(mesh).map((p) => {
        const rule = p.match(/\[rule\s*(\d+[a-z]?)\]/i);
        return rule ? `[rule${rule[1]}] ${strip(p.replace(rule[0], ''))}` : strip(p);
    }));
}

/** Every edge's length, by its two vertex ids (sorted). */
function edgeLengths(mesh: HalfEdgeMesh): Map<string, number> {
    const out = new Map<string, number>();
    for (const h of mesh.halfEdges.values()) {
        const a = h.twin?.vertex ?? h.prev?.vertex;
        if (!a) continue;
        const key = a.id < h.vertex.id ? `${a.id}|${h.vertex.id}` : `${h.vertex.id}|${a.id}`;
        if (!out.has(key)) out.set(key, a.position.distanceTo(h.vertex.position));
    }
    return out;
}

function totalArea(mesh: HalfEdgeMesh): number {
    const q = kernelQuery(mesh)!;
    return q.faceIds().reduce((s, id) => s + (q.face(id)?.area ?? 0), 0);
}

function sheetOf(mesh: HalfEdgeMesh): FoldSheet | null {
    const q = kernelQuery(mesh)!;
    const read = readFoldSheet(q, q.faceIds());
    return read.ok ? read.sheet : null;
}

/**
 * Run `sequence` on a fresh document, checking each step; stop at the
 * first failure.
 * @internal
 */
export async function runFoldSequence(sequence: FoldSequence): Promise<FoldRun> {
    const outcomes: string[] = [];
    const pattern = creasePattern(sequence.pattern);
    if (!pattern) return { failure: null, outcomes, drawn: false };
    const mesh = new HalfEdgeMesh();
    const ctx = meshVerbContext(mesh, new MeshHistory());
    const fail = (kind: FoldFailureKind, index: number, step: FoldStep | null, messages: string[]): FoldRun => ({
        failure: { kind, signature: `${kind}: ${strip(messages[0] ?? '')}`.slice(0, 200), index, step, messages: [pattern.name, ...messages] },
        outcomes,
        drawn: true,
    });
    try {
        drawCreasePattern(mesh, pattern);
    } catch (e) {
        return fail('setup', -1, null, [`drawing the pattern threw: ${(e as Error).message}`]);
    }
    const first = sheetOf(mesh);
    if (!first) {
        const q = kernelQuery(mesh)!;
        const read = readFoldSheet(q, q.faceIds());
        return fail('setup', -1, null, [`the drawn pattern is not a sheet: ${read.ok ? '' : `${read.reason} ${read.detail ?? ''}`}`]);
    }
    const setupProblems = [...problemsOf(mesh)];
    if (setupProblems.length) return fail('setup', -1, null, [`the drawn pattern is invalid: ${setupProblems.join('; ')}`]);
    const scale = first.scale;
    const area0 = totalArea(mesh);
    const lengths0 = edgeLengths(mesh);
    // Whether a committed fold has let panels pass through (contact: 'pass'),
    // after which the sheet may lie through itself. Undo does not clear it.
    let passed = false;

    for (let index = 0; index < sequence.steps.length; index++) {
        const step = sequence.steps[index];
        if (step.op === 'undo') {
            if (ctx.commandManager.canUndo()) ctx.commandManager.undo();
            continue;
        }
        const sheet = sheetOf(mesh);
        if (!sheet) return fail('sheet-lost', index, step, ['the faces are no longer a sheet before this step']);
        if (step.op === 'file') {
            const messages = saveLoadRoundTrip(mesh, sheet);
            if (messages.length) return fail('save-load', index, step, messages);
            continue;
        }
        const creases = sheet.creases.filter((c) => !c.virtual);
        if (creases.length === 0) continue;
        const before = json(mesh);
        const problemsBefore = problemsOf(mesh);
        let result: VerbResult<unknown>;
        let driven: string | null = null;
        // Undo steps the step committed (a mark of both kinds is two).
        let steps = 1;
        try {
            if (step.op === 'mark') {
                const edgeIds = step.creases.map((k) => creases[k % creases.length].edgeId);
                // One verb per kind: mountains, then valleys.
                const kinds = step.creases.map((_, j) => (step.kinds[j % step.kinds.length] % 2 === 0 ? 'mountain' : 'valley'));
                const ids = (kind: string) => edgeIds.filter((_, j) => kinds[j] === kind);
                result = { ok: false, error: { code: 'nothing-marked', message: 'no crease of either kind', kind: 'internal' }, notices: [], created: { vertices: [], halfEdges: [], faces: [] }, removed: { vertices: [], halfEdges: [], faces: [] }, became: { faces: [], halfEdges: [], bodies: [] } };
                steps = 0;
                for (const kind of ['mountain', 'valley'] as const) {
                    if (ids(kind).length === 0) continue;
                    const r = await markCrease(ctx, { edgeIds: ids(kind), kind, degrees: step.degrees });
                    if (r.ok) steps++;
                    else if (json(mesh) !== before && steps === 0) return fail('refusal-changed-model', index, step, [`mark refused (${r.error?.code}) and changed the model`]);
                    if (r.ok || !result.ok) result = r as VerbResult<unknown>;
                }
            } else if (step.op === 'fold') {
                driven = creases[step.crease % creases.length].edgeId;
                result = await fold(ctx, {
                    faceIds: [...mesh.faces.keys()],
                    angles: [{ edgeId: driven, degrees: step.degrees }],
                }, { followMarks: step.followMarks, contact: step.contact, bend: step.bend });
            } else {
                result = await fold(ctx, { faceIds: [...mesh.faces.keys()], progress: step.progress }, { contact: step.contact, bend: step.bend });
            }
        } catch (e) {
            return fail('threw', index, step, [`${step.op} threw: ${(e as Error).message}`]);
        }
        if (!result.ok) {
            outcomes.push(`refused ${result.error?.code ?? '?'}`);
            if (json(mesh) !== before) return fail('refusal-changed-model', index, step, [`${step.op} refused (${result.error?.code}) and changed the model`]);
            continue;
        }
        const value = result.value as { outcome?: string; angles?: Record<string, number> } | undefined;
        outcomes.push(`${step.op} ${value?.outcome ?? 'ok'}`);
        const after = json(mesh);

        const newProblems = [...problemsOf(mesh)].filter((p) => !problemsBefore.has(p));
        if (newProblems.length) return fail('invalid', index, step, newProblems);

        const now = edgeLengths(mesh);
        for (const [key, was] of lengths0) {
            const is = now.get(key);
            if (is !== undefined && Math.abs(is - was) > ISOMETRY_REL * scale) {
                return fail('stretched', index, step, [`an edge changed length: ${was} -> ${is}`]);
            }
        }
        const area = totalArea(mesh);
        if (Math.abs(area - area0) > ISOMETRY_REL * scale * scale) return fail('area', index, step, [`the panels' area changed: ${area0} -> ${area}`]);
        const folded = sheetOf(mesh);
        if (!folded) return fail('sheet-lost', index, step, [`after ${step.op} the faces are no longer a sheet`]);
        const torn = checkFoldSheet(folded).filter((p) => p.check === 'developable');
        if (torn.length) return fail('not-developable', index, step, torn.map((p) => `vertex ${p.vertexId} sectors miss 360° by ${p.by}°`));

        if (step.op !== 'mark') {
            if (step.contact === 'pass') passed = true;
            // Through by more than the check resolves: read back, the sheet is
            // split as the model now has it (a bent panel's triangles drawn
            // as edges, an unbent one whole), which may read a panel that
            // stopped on another a hair through it.
            else if (!passed && new PanelContact(folded).penetrates(folded.positions, undefined, true)) {
                return fail('passed-through', index, step, [`${step.op} stopping at contact left panels through each other (${value?.outcome})`]);
            }
        }

        if (step.op === 'fold' && value?.outcome === 'reached' && driven) {
            const h = mesh.halfEdges.get(driven);
            const reached = value.angles?.[driven] ?? (h?.twin ? value.angles?.[h.twin.id] : undefined);
            if (reached === undefined || Math.abs(Math.abs(reached) - Math.abs(step.degrees)) > ANGLE_DEGREES) {
                return fail('missed-angle', index, step, [`reached, but the driven crease is at ${reached}° for ${step.degrees}°`]);
            }
        }

        for (let k = 0; k < steps; k++) ctx.commandManager.undo();
        if (json(mesh) !== before) return fail('undo', index, step, [`undo of ${step.op} did not restore the model`]);
        for (let k = 0; k < steps; k++) ctx.commandManager.redo();
        if (json(mesh) !== after) return fail('redo', index, step, [`redo of ${step.op} did not restore the model`]);
    }
    return { failure: null, outcomes, drawn: true };
}

/** The model saved and loaded back: the same records, the same panels, the same number of each mark, still a sheet. */
function saveLoadRoundTrip(mesh: HalfEdgeMesh, sheet: FoldSheet): string[] {
    const saved = JSON.stringify(saveMesh(mesh));
    const back = loadMesh(JSON.parse(saved));
    if (!back.ok) return [`loadMesh refused its own save: ${back.error.code}: ${back.error.message}`];
    const other = back.mesh;
    const marks = (m: HalfEdgeMesh) => {
        const out: string[] = [];
        for (const h of m.halfEdges.values()) if (h.crease && h.twin && h.id < h.twin.id) out.push(h.crease.kind);
        return out.sort().join(',');
    };
    const messages: string[] = [];
    if (JSON.stringify(saveMesh(other)) !== saved) messages.push('the model loaded back saves differently');
    if (other.faces.size !== sheet.panelIds.length) messages.push(`loaded back ${other.faces.size} panels of ${sheet.panelIds.length}`);
    if (marks(other) !== marks(mesh)) messages.push(`loaded back marks ${marks(other)} for ${marks(mesh)}`);
    if (!sheetOf(other)) messages.push('loaded back no sheet');
    return messages;
}
