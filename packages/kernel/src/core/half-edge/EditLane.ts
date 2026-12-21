/**
 * The edit lane: the kernel operations every edit or document read
 * needs and an empty document's first frame does not (validation,
 * repair, merge, the post-command passes). Tier 1 in the host's first-paint rule.
 *
 * The operations live in `EditLaneImpl.ts`, which only {@link loadEditLane}
 * imports, so they stay off first paint. The hubs that use them
 * (`HalfEdgeMesh`, the scene graph, `MeshGLConverter`, the command manager,
 * `FaceDetection`, `MeshPostconditionGate`) call them through
 * {@link editLane}, never by a static import, so a host's first paint
 * does not carry them.
 *
 * **Contract** (the `DevelopedArcCore` one): what can edit or read a
 * document awaits {@link loadEditLane} first. The app starts the load when
 * the browser is first idle after the first frame; tool activation, the
 * erase and clipboard lanes, and every document read await it. Before it
 * has loaded, {@link editLane} throws {@link EditLaneNotLoaded}, never a
 * wrong answer, and the command manager refuses with it before it
 * touches anything. The kernel's own entry (`packages/kernel/src/core/kernel.ts`)
 * registers the lane statically, so a library user never waits for it.
 * @internal
 */
import { kernelPart } from '../kernelPart';
import { loadRadialRing } from './RadialRingCore';
import { loadEnglishCatalog } from '../messages/say';
import type * as EditLaneModule from './EditLaneImpl';

/**
 * The edit lane's operations.
 * @internal
 */
export type EditLaneOps = typeof EditLaneModule;

let ops: EditLaneOps | null = null;

/**
 * Thrown by a `HalfEdgeMesh` method that needs the edit lane, called
 * before the lane has loaded (from the `./core` entry, before
 * `loadEditLane()` or `loadKernel()`). A verb does not throw it: it
 * refuses with the code `threw` and this error's message.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export class EditLaneNotLoaded extends Error {
    constructor() {
        // The English catalog loads with this lane, so this sentence cannot
        // come from it: a host that translates reads the error's name.
        super(/* internal */ 'The modeling operations are still loading. Try again in a moment.');
        this.name = 'EditLaneNotLoaded';
    }
}

/**
 * Make the edit lane's operations callable.
 * @internal
 */
export function registerEditLane(lane: EditLaneOps): void {
    ops = lane;
}

/**
 * A part of the edit lane that lives outside the kernel (ADR-037: the
 * kernel imports no app code), loaded and checked with it: the command
 * passes (`commands/CommandPassLane.ts`) register themselves here.
 * @internal
 */
export interface EditLaneCompanion {
    load(): Promise<void>;
    loaded(): boolean;
}

const companions: EditLaneCompanion[] = [];

/**
 * Load and check `companion` with the edit lane.
 * @internal
 */
export function addEditLaneCompanion(companion: EditLaneCompanion): void {
    if (!companions.includes(companion)) companions.push(companion);
}

/**
 * Whether the edit lane (and every part loaded with it) has loaded.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function editLaneLoaded(): boolean {
    return ops !== null && companions.every((c) => c.loaded());
}

/**
 * Whether the kernel's half of the lane has loaded: what `editLane()` needs.
 * A whole-mesh pass that an empty document also reaches checks this, not
 * {@link editLaneLoaded}, whose companions are the app's.
 * @internal
 */
export function editLaneOpsLoaded(): boolean {
    return ops !== null;
}

/**
 * The edit lane's operations; throws {@link EditLaneNotLoaded} before it
 * has loaded.
 * @internal
 */
export function editLane(): EditLaneOps {
    if (ops === null) throw new EditLaneNotLoaded();
    return ops;
}

// The radial ring loads with the lane: validator rules 29 and 30 read it,
// and the lane's `validateMesh` runs them by default (2026-11-25), so a
// check never meets them unloaded ("not loaded yet" would read as a
// violation the edit made).
// The English message catalog loads with it too: everything that can
// refuse awaits the lane, and the catalog is kept off first paint
// (`messages/say.ts`).
const loadKernelOps = kernelPart('edit-lane',
    () => Promise.all([import('./EditLaneImpl'), loadRadialRing(), loadEnglishCatalog()]).then(([m]) => { registerEditLane(m); }),
);

/**
 * Load and register the edit lane and its companions. One import each
 * however many callers; a failed load is retried by the next call.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function loadEditLane(): Promise<void> {
    return Promise.all([loadKernelOps(), ...companions.map((c) => c.load())]).then(() => undefined);
}
