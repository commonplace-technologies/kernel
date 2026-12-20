/**
 * The scene an MCP session edits: named models, each one kernel model, with
 * one undo history across them all and a file to save to.
 *
 * A model is a separate solid, sheet or set of wires. The Booleans combine
 * two models, so an agent builds a cutter in a model of its own and
 * subtracts it from another. Every edit is one step on the scene's history,
 * whichever models it touches: a step records the models it changed as they
 * were before it (`saveMesh`), and undo loads them back. Entity ids survive
 * the round trip, so an id read before an undo still names the same entity
 * after it.
 */
import {
    HalfEdgeMesh,
    kernelQuery,
    loadMesh,
    meshVerbContext,
    saveMesh,
    METERS_PER_LENGTH_UNIT,
    type LengthUnit,
    type MeshDocument,
    type MeshVerbContext,
} from '@commonplace-technologies/kernel';
import { meshOf, modelOf, type Model as KernelModel } from '@commonplace-technologies/kernel/step-support';

/** The file format this server saves: the models, by name, and the units. */
export const SCENE_FORMAT = 'commonplace-kernel-model';
/** The version of the scene file format this server writes. A file of a later version is refused. Version 1 named the models `bodies`. */
export const SCENE_FORMAT_VERSION = 2;
/**
 * The file format this server saves, by its earlier name.
 * @deprecated Read {@link SCENE_FORMAT}; this name goes in 0.3.0.
 */
export const MODEL_FORMAT = SCENE_FORMAT;
/**
 * The version of the file format this server writes, by its earlier name.
 * @deprecated Read {@link SCENE_FORMAT_VERSION}; this name goes in 0.3.0.
 */
export const MODEL_FORMAT_VERSION = SCENE_FORMAT_VERSION;

/** The length units a scene can be read in. Positions are numbers in these units. */
export const UNITS = ['mm', 'cm', 'm', 'in', 'ft'] as const satisfies readonly LengthUnit[];
/** The kernel's `LengthUnit`. */
export type Units = LengthUnit;

/** Meters in one unit, for STEP export: the kernel's `METERS_PER_LENGTH_UNIT`. */
export const METERS_PER_UNIT: Readonly<Record<Units, number>> = METERS_PER_LENGTH_UNIT;

/** A saved scene: its models by name, and the unit its positions are in. */
export interface SceneFile {
    /** Marks the file as this server's scene format. */
    readonly format: typeof SCENE_FORMAT;
    /** The format version the file was written in. */
    readonly version: number;
    /** The length unit of every position in the file. */
    readonly units: Units;
    /** The models, in the order they were made. */
    readonly models: readonly {
        /** The model's name. */
        readonly name: string;
        /** The model, as `saveMesh` writes it. */
        readonly mesh: MeshDocument;
    }[];
}

/**
 * A saved scene, by its earlier name.
 * @deprecated Read {@link SceneFile}; this name goes in 0.3.0.
 */
export type ModelFile = SceneFile;

/** A model of the scene, by its name. */
export interface NamedModel {
    /** The model's name, unique in its scene. */
    readonly name: string;
    /** The model. */
    readonly model: KernelModel;
}

/**
 * A model of the scene with its structure and edit context, as the tools
 * use them.
 * @deprecated Read {@link NamedModel}, and run verbs on its `model`; this name goes in 0.3.0.
 */
export interface Body extends NamedModel {
    /** The model's structure. */
    readonly mesh: HalfEdgeMesh;
    /** The edit context the kernel's verbs run in when they change this model. */
    readonly ctx: MeshVerbContext;
}

/** A model of a scene as the tools hold it. Not published: a host reads {@link NamedModel}. */
export type SceneEntry = Body;

const ENTRIES = new WeakMap<Scene, Map<string, SceneEntry>>();

/** The model named `name` in `scene` as the tools hold it, or `undefined`. */
export function entryOf(scene: Scene, name: string): SceneEntry | undefined {
    return ENTRIES.get(scene)?.get(name);
}

/** Add `mesh` to `scene` as the model `name` (as part of a step). */
export function adoptMesh(scene: Scene, name: string, mesh: HalfEdgeMesh): SceneEntry {
    if (!MODEL_NAME.test(name)) throw new Error(`"${name}" is not a usable model name.`);
    const entry: SceneEntry = { name, model: modelOf(mesh), mesh, ctx: meshVerbContext(mesh) };
    ENTRIES.get(scene)!.set(name, entry);
    return entry;
}

/** One step of the scene's history: each model it touched, as it was (null: it did not exist). */
interface Step {
    label: string;
    states: Map<string, MeshDocument | null>;
    /** The units before the step. */
    units: Units;
}

const UNDO_LIMIT = 100;

/** Model names: short, and safe in a file name. */
export const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9 _.-]{0,63}$/;
/**
 * Model names, by their earlier name.
 * @deprecated Read {@link MODEL_NAME}; this name goes in 0.3.0.
 */
export const BODY_NAME = MODEL_NAME;

/** The scene a session edits: named models, one undo history across all of them, and the unit positions are in. */
export class Scene {
    private readonly models = new Map<string, SceneEntry>();
    private readonly undoStack: Step[] = [];
    private readonly redoStack: Step[] = [];
    protected unitsValue: Units = 'm';
    protected dirtyValue = false;

    /** A new, empty scene, in meters. */
    constructor() {
        ENTRIES.set(this, this.models);
    }

    /** The length unit positions are read in. Defaults to meters; change it with {@link Scene.setUnits}. */
    get units(): Units {
        return this.unitsValue;
    }


    /** Changed since the last save or load; {@link Scene.markSaved} clears it. */
    get dirty(): boolean {
        return this.dirtyValue;
    }


    /** Say what the scene's numbers mean, as one undoable step. Nothing moves. */
    async setUnits(units: Units): Promise<void> {
        if (units === this.unitsValue) return;
        await this.step('Set units', [], async () => {
            this.unitsValue = units;
            return { changed: true, result: undefined };
        });
    }

    /** Record that the scene was written to its file: it is no longer {@link Scene.dirty}. */
    markSaved(): void {
        this.dirtyValue = false;
    }

    /** The models, in the order they were made. */
    list(): NamedModel[] {
        return [...this.models.values()];
    }

    /** The model named `name`, or `undefined` when there is none. */
    get(name: string): NamedModel | undefined {
        return this.models.get(name);
    }

    /** Whether the scene has a model named `name`. */
    has(name: string): boolean {
        return this.models.has(name);
    }

    /**
     * The model named `name`, made empty if there is none. Making one is not
     * a step of its own: the edit that draws into it records it.
     */
    ensure(name: string): NamedModel {
        const found = this.models.get(name);
        if (found) return found;
        if (!MODEL_NAME.test(name)) throw new Error(`"${name}" is not a usable model name: use letters, digits, spaces, '_', '.', '-' (at most 64).`);
        return adoptMesh(this, name, new HalfEdgeMesh());
    }

    /**
     * Run `edit` as one step of the history. `touches` names every model the
     * edit may change, made or removed. The edit says whether it changed
     * anything; when it did not (a refusal), the step is dropped, and any
     * model that `ensure` made for it and that is still empty goes too.
     */
    async step<T>(label: string, touches: readonly string[], edit: () => Promise<{ changed: boolean; result: T }>): Promise<T> {
        const units = this.unitsValue;
        const states = new Map<string, MeshDocument | null>();
        for (const name of touches) {
            const named = this.models.get(name);
            states.set(name, named ? saveMesh(named.mesh) : null);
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
            // A refused verb leaves its mesh as it was; only a model made for it goes.
            for (const [name, doc] of states) if (doc === null) this.models.delete(name);
            return outcome.result;
        }
        this.undoStack.push({ label, states, units });
        if (this.undoStack.length > UNDO_LIMIT) this.undoStack.shift();
        this.redoStack.length = 0;
        this.dirtyValue = true;
        return outcome.result;
    }

    /** Remove a model (as part of a step). */
    remove(name: string): void {
        this.models.delete(name);
    }

    /** Add a model made elsewhere, such as a copy (as part of a step). The scene holds it from now on. */
    adopt(name: string, model: KernelModel): NamedModel {
        return adoptMesh(this, name, meshOf(model));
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
            const named = this.models.get(name);
            out.set(name, named ? saveMesh(named.mesh) : null);
        }
        return out;
    }

    /** Put each named model back as recorded, keeping the models' order. */
    private restore(states: Map<string, MeshDocument | null>): void {
        const order = [...this.models.keys()];
        for (const [name, doc] of states) {
            if (doc === null) {
                this.models.delete(name);
                continue;
            }
            const loaded = loadMesh(doc, { tolerances: 'keep' });
            if (!loaded.ok) throw new Error(`Could not restore model "${name}": ${loaded.error.message}`);
            adoptMesh(this, name, loaded.mesh);
            if (!order.includes(name)) order.push(name);
        }
        const entries = order.filter((n) => this.models.has(n)).map((n) => [n, this.models.get(n)!] as const);
        this.models.clear();
        for (const [n, b] of entries) this.models.set(n, b);
    }

    /** The scene as it would be saved. Empty models are left out. */
    toFile(): SceneFile {
        return {
            format: SCENE_FORMAT,
            version: SCENE_FORMAT_VERSION,
            units: this.unitsValue,
            models: [...this.models.values()].filter((b) => { const n = kernelQuery(b.mesh).counts(); return n.faceCount + n.edgeCount + n.vertexCount > 0; })
                .map((b) => ({ name: b.name, mesh: saveMesh(b.mesh) })),
        };
    }

    /**
     * Read a saved scene: this server's own file (any version up to this
     * one), or a single kernel model as `saveMesh` writes it, which opens as
     * the model `main`.
     */
    static fromFile<S extends Scene>(this: new () => S, data: unknown): S {
        const scene = new this();
        if (data && typeof data === 'object' && (data as { format?: unknown }).format === SCENE_FORMAT) {
            const file = data as SceneFile & { readonly bodies?: SceneFile['models'] };
            if (typeof file.version !== 'number' || file.version > SCENE_FORMAT_VERSION) {
                throw new Error(`This scene was saved by a newer server (version ${String(file.version)}).`);
            }
            if (UNITS.includes(file.units)) scene.unitsValue = file.units;
            for (const entry of file.models ?? file.bodies ?? []) {
                const loaded = loadMesh(entry.mesh);
                if (!loaded.ok) throw new Error(`Model "${entry.name}" did not load: ${loaded.error.message}`);
                adoptMesh(scene, entry.name, loaded.mesh);
            }
            return scene;
        }
        const loaded = loadMesh(data);
        if (!loaded.ok) throw new Error(`Not a scene file: ${loaded.error.message}`);
        adoptMesh(scene, 'main', loaded.mesh);
        return scene;
    }
}

/**
 * The scene as it was named before each named piece was a model: its
 * models carry their structure and edit context.
 * @deprecated Read {@link Scene}; this name goes in 0.3.0.
 */
export class Model extends Scene {
    /** The length unit positions are read in. */
    override get units(): Units {
        return this.unitsValue;
    }

    /**
     * Set the unit outside the history, as before.
     * @deprecated Use {@link Scene.setUnits}, one undoable step; this setter goes in 0.3.0.
     */
    override set units(units: Units) {
        this.unitsValue = units;
    }

    /** Changed since the last save or load. */
    override get dirty(): boolean {
        return this.dirtyValue;
    }

    /**
     * Set the flag directly, as before.
     * @deprecated Use {@link Scene.markSaved} once the scene is written; this setter goes in 0.3.0.
     */
    override set dirty(dirty: boolean) {
        this.dirtyValue = dirty;
    }

    /** The models, with their structure, in the order they were made. */
    override list(): Body[] {
        return super.list() as Body[];
    }

    /** The model named `name`, with its structure, or `undefined`. */
    override get(name: string): Body | undefined {
        return super.get(name) as Body | undefined;
    }

    /** The model named `name`, made empty if there is none. */
    override ensure(name: string): Body {
        return super.ensure(name) as Body;
    }

    /** Add a model, or a structure, made elsewhere (as part of a step). */
    override adopt(name: string, model: KernelModel | HalfEdgeMesh): Body {
        return adoptMesh(this, name, meshOf(model));
    }
}
