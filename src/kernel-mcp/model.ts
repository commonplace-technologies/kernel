/**
 * The model an MCP session edits: named bodies, each one kernel mesh, with
 * one undo history across them all and a file to save to.
 *
 * A body is a separate solid or sheet. The Booleans combine two bodies, so
 * an agent builds a cutter in a body of its own and subtracts it from
 * another. Every edit is one step on the model's history, whichever bodies
 * it touches: a step records the bodies it changed as they were before it
 * (`saveMesh`), and undo loads them back. Entity ids survive the round
 * trip, so an id read before an undo still names the same entity after it.
 */
import {
    HalfEdgeMesh,
    kernelQuery,
    loadMesh,
    meshVerbContext,
    saveMesh,
    METERS_PER_LENGTH_UNIT,
    type Body as KernelBody,
    type LengthUnit,
    type MeshDocument,
    type MeshVerbContext,
} from '@commonplace-technologies/kernel';

/** The file format this server saves: the bodies, by name, and the units. */
export const MODEL_FORMAT = 'commonplace-kernel-model';
/** The version of the model file format this server writes. A file of a later version is refused. */
export const MODEL_FORMAT_VERSION = 1;

/** The length units a model can be read in. Positions are numbers in these units. */
export const UNITS = ['mm', 'cm', 'm', 'in', 'ft'] as const satisfies readonly LengthUnit[];
/** The kernel's `LengthUnit`. */
export type Units = LengthUnit;

/** Meters in one unit, for STEP export: the kernel's `METERS_PER_LENGTH_UNIT`. */
export const METERS_PER_UNIT: Readonly<Record<Units, number>> = METERS_PER_LENGTH_UNIT;

/** A saved model: its bodies by name, and the unit its positions are in. */
export interface ModelFile {
    /** Marks the file as this server's model format. */
    readonly format: typeof MODEL_FORMAT;
    /** The format version the file was written in. */
    readonly version: number;
    /** The length unit of every position in the file. */
    readonly units: Units;
    /** The bodies, in the order they were made. */
    readonly bodies: readonly {
        /** The body's name. */
        readonly name: string;
        /** The body's geometry, as `saveMesh` writes it. */
        readonly mesh: MeshDocument;
    }[];
}

/** A body of the model: the kernel's `Body` (placed where it is), its name, and the context its verbs run in. */
export interface Body extends KernelBody {
    /** The body's name, unique in its model. */
    readonly name: string;
    readonly mesh: HalfEdgeMesh;
    /** The edit context the kernel's verbs run in when they change this body. */
    readonly ctx: MeshVerbContext;
}

/** One step of the model's history: each body it touched, as it was (null: it did not exist). */
interface Step {
    label: string;
    states: Map<string, MeshDocument | null>;
    /** The units before the step. */
    units: Units;
}

const UNDO_LIMIT = 100;

/** Body names: short, and safe in a file name. */
export const BODY_NAME = /^[A-Za-z0-9][A-Za-z0-9 _.-]{0,63}$/;

/** The model a session edits: named bodies, one undo history across all of them, and the unit positions are in. */
export class Model {
    private readonly bodies = new Map<string, Body>();
    private readonly undoStack: Step[] = [];
    private readonly redoStack: Step[] = [];
    private unitsValue: Units = 'm';
    private dirtyValue = false;

    /** The length unit positions are read in. Defaults to meters; change it with {@link Model.setUnits}. */
    get units(): Units {
        return this.unitsValue;
    }

    /**
     * Set the unit outside the history, as before.
     * @deprecated Use {@link Model.setUnits}, one undoable step; this setter goes in 0.2.0.
     */
    set units(units: Units) {
        this.unitsValue = units;
    }

    /** Changed since the last save or load; {@link Model.markSaved} clears it. */
    get dirty(): boolean {
        return this.dirtyValue;
    }

    /**
     * Set the flag directly, as before.
     * @deprecated Use {@link Model.markSaved} once the model is written; this setter goes in 0.2.0.
     */
    set dirty(dirty: boolean) {
        this.dirtyValue = dirty;
    }

    /** Say what the model's numbers mean, as one undoable step. Nothing moves. */
    async setUnits(units: Units): Promise<void> {
        if (units === this.unitsValue) return;
        await this.step('Set units', [], async () => {
            this.unitsValue = units;
            return { changed: true, result: undefined };
        });
    }

    /** Record that the model was written to its file: it is no longer {@link Model.dirty}. */
    markSaved(): void {
        this.dirtyValue = false;
    }

    /** The bodies, in the order they were made. */
    list(): Body[] {
        return [...this.bodies.values()];
    }

    /** The body named `name`, or `undefined` when there is none. */
    get(name: string): Body | undefined {
        return this.bodies.get(name);
    }

    /** Whether the model has a body named `name`. */
    has(name: string): boolean {
        return this.bodies.has(name);
    }

    /**
     * The body named `name`, made empty if there is none. Making one is not
     * a step of its own: the edit that draws into it records it.
     */
    ensure(name: string): Body {
        const found = this.bodies.get(name);
        if (found) return found;
        if (!BODY_NAME.test(name)) throw new Error(`"${name}" is not a usable body name: use letters, digits, spaces, '_', '.', '-' (at most 64).`);
        const mesh = new HalfEdgeMesh();
        const body: Body = { name, mesh, ctx: meshVerbContext(mesh) };
        this.bodies.set(name, body);
        return body;
    }

    /**
     * Run `edit` as one step of the history. `touches` names every body the
     * edit may change, made or removed. The edit says whether it changed
     * anything; when it did not (a refusal), the step is dropped, and any
     * body that `ensure` made for it and that is still empty goes too.
     */
    async step<T>(label: string, touches: readonly string[], edit: () => Promise<{ changed: boolean; result: T }>): Promise<T> {
        const units = this.unitsValue;
        const states = new Map<string, MeshDocument | null>();
        for (const name of touches) {
            const body = this.bodies.get(name);
            states.set(name, body ? saveMesh(body.mesh) : null);
        }
        let outcome: { changed: boolean; result: T };
        try {
            outcome = await edit();
        } catch (error) {
            this.restore(states);
            this.unitsValue = units;
            throw error;
        }
        if (!outcome.changed) {
            // A refused verb leaves its mesh as it was; only a body made for it goes.
            for (const [name, doc] of states) if (doc === null) this.bodies.delete(name);
            return outcome.result;
        }
        this.undoStack.push({ label, states, units });
        if (this.undoStack.length > UNDO_LIMIT) this.undoStack.shift();
        this.redoStack.length = 0;
        this.dirtyValue = true;
        return outcome.result;
    }

    /** Remove a body (as part of a step). */
    remove(name: string): void {
        this.bodies.delete(name);
    }

    /** Add a body made elsewhere, such as a copy (as part of a step). */
    adopt(name: string, mesh: HalfEdgeMesh): Body {
        if (!BODY_NAME.test(name)) throw new Error(`"${name}" is not a usable body name.`);
        const body: Body = { name, mesh, ctx: meshVerbContext(mesh) };
        this.bodies.set(name, body);
        return body;
    }

    /** Whether there is a step to undo. */
    canUndo(): boolean { return this.undoStack.length > 0; }
    /** Whether there is an undone step to redo. */
    canRedo(): boolean { return this.redoStack.length > 0; }
    /** The labels of the steps undo would take back, most recent first. */
    history(): string[] { return this.undoStack.map((s) => s.label).reverse(); }

    /** Take back the most recent step. Returns its label, or `null` when there was nothing to undo. */
    undo(): string | null {
        const s = this.undoStack.pop();
        if (!s) return null;
        this.redoStack.push({ label: s.label, states: this.capture(s.states.keys()), units: this.unitsValue });
        this.restore(s.states);
        this.unitsValue = s.units;
        this.dirtyValue = true;
        return s.label;
    }

    /** Redo the step most recently undone. Returns its label, or `null` when there was nothing to redo. */
    redo(): string | null {
        const s = this.redoStack.pop();
        if (!s) return null;
        this.undoStack.push({ label: s.label, states: this.capture(s.states.keys()), units: this.unitsValue });
        this.restore(s.states);
        this.unitsValue = s.units;
        this.dirtyValue = true;
        return s.label;
    }

    private capture(names: Iterable<string>): Map<string, MeshDocument | null> {
        const out = new Map<string, MeshDocument | null>();
        for (const name of names) {
            const body = this.bodies.get(name);
            out.set(name, body ? saveMesh(body.mesh) : null);
        }
        return out;
    }

    /** Put each named body back as recorded, keeping the bodies' order. */
    private restore(states: Map<string, MeshDocument | null>): void {
        const order = [...this.bodies.keys()];
        for (const [name, doc] of states) {
            if (doc === null) {
                this.bodies.delete(name);
                continue;
            }
            const loaded = loadMesh(doc, { tolerances: 'keep' });
            if (!loaded.ok) throw new Error(`Could not restore body "${name}": ${loaded.error.message}`);
            this.bodies.set(name, { name, mesh: loaded.mesh, ctx: meshVerbContext(loaded.mesh) });
            if (!order.includes(name)) order.push(name);
        }
        const entries = order.filter((n) => this.bodies.has(n)).map((n) => [n, this.bodies.get(n)!] as const);
        this.bodies.clear();
        for (const [n, b] of entries) this.bodies.set(n, b);
    }

    /** The model as it would be saved. Empty bodies are left out. */
    toFile(): ModelFile {
        return {
            format: MODEL_FORMAT,
            version: MODEL_FORMAT_VERSION,
            units: this.unitsValue,
            bodies: this.list().filter((b) => { const n = kernelQuery(b.mesh).counts(); return n.faceCount + n.edgeCount + n.vertexCount > 0; })
                .map((b) => ({ name: b.name, mesh: saveMesh(b.mesh) })),
        };
    }

    /**
     * Read a saved model: this server's own file, or a single kernel mesh
     * document (`saveMesh`), which opens as the body `main`.
     */
    static fromFile(data: unknown): Model {
        const model = new Model();
        if (data && typeof data === 'object' && (data as { format?: unknown }).format === MODEL_FORMAT) {
            const file = data as ModelFile;
            if (typeof file.version !== 'number' || file.version > MODEL_FORMAT_VERSION) {
                throw new Error(`This model was saved by a newer server (version ${String(file.version)}).`);
            }
            if (UNITS.includes(file.units)) model.unitsValue = file.units;
            for (const entry of file.bodies ?? []) {
                const loaded = loadMesh(entry.mesh);
                if (!loaded.ok) throw new Error(`Body "${entry.name}" did not load: ${loaded.error.message}`);
                model.adopt(entry.name, loaded.mesh);
            }
            return model;
        }
        const loaded = loadMesh(data);
        if (!loaded.ok) throw new Error(`Not a model file: ${loaded.error.message}`);
        model.adopt('main', loaded.mesh);
        return model;
    }
}
