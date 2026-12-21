/**
 * ADR-026 §G slice 4 — Offset's handle on the Boolean sweep
 * (`core/bsp/TrimmedRailSweep`) and the Boolean drill
 * (`core/bsp/TrimmedRailDrill`), which live in the lazily-loaded BSP
 * chunk: `half-edge/` cannot import `bsp/`, and the BSP stays off first
 * paint. (Moved from `tools/` with the Offset commit steps,
 * `OffsetCore.ts`; host code
 * re-exports it.)
 *
 * {@link railSweepOrNull} returns the module once it has loaded and starts
 * the load otherwise; the tool calls it when a drag starts on a
 * `trimmed-rail` face or on a circle drawn on one, so the commit that
 * needs it finds it there.
 *
 * A host build may hold the sweep and the drill out (the host's demo
 * build swaps `railSweepImport.ts`): then {@link RAIL_SWEEP_HELD} is
 * `true`, nothing is fetched, and the tool refuses the push with a typed
 * reason instead of waiting for a chunk that never lands.
 * @internal
 */
import { kernelPart } from '../kernelPart';
import { RAIL_SWEEP_HELD as HELD, importRailSweep } from './railSweepImport';
import { letHostComposerCommit } from '../half-edge/LiveComposer';
import { loadFacesMeet } from '../half-edge/FacesMeetCore';

type RailSweepModule = typeof import('../bsp/TrimmedRailSweep') & typeof import('../bsp/TrimmedRailDrill');

let loaded: RailSweepModule | null = null;

/**
 * Whether this build ships without the sweep and the drill (the host's
 * demo build). A build-time constant.
 * @internal
 */
export const RAIL_SWEEP_HELD: boolean = HELD;

// The drill registers the kernel's Boolean as the composer a committed push
// uses (`bsp/BooleanComposer.ts`); only a build without it lets the host's
// composer stand in.
letHostComposerCommit(HELD);

/**
 * Load the sweep and the drill (once; a failed load is retried by the next
 * call). Rejects in a build that holds them.
 * @internal
 */
export const loadRailSweep = kernelPart('rail-sweep', async (): Promise<RailSweepModule> => {
    const [sweep, drill] = await importRailSweep();
    // The exact Boolean a flat face's carve runs first (`ExactCarve.ts`).
    await drill.loadExactCarve();
    // Rule 45, which a push reads for walls through its own solid (`OffsetThroughItself.ts`).
    await loadFacesMeet();
    loaded = { ...sweep, ...drill };
    return loaded;
}, () => HELD || loaded !== null);

/** The sweep and the drill, or `null` while they load (and the load is
 * started). Always `null` in a build that holds them, and nothing is fetched.
 * @internal */
export function railSweepOrNull(): RailSweepModule | null {
    if (HELD) return null;
    if (!loaded) void loadRailSweep().catch(() => undefined);
    return loaded;
}
