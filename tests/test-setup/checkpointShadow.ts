/**
 * ADR-037 amendment (undo through a checkpoint interface) — run the
 * mesh delta as a shadow checkpoint beside the snapshot on every command
 * every test runs, and fail the test if it ever restores something the
 * snapshot does not hold (`KernelCheckpoint.ts`). The shadow reads only
 * the tokens the commands already keep, so it adds no `toJSON()` call and
 * no perf mark, and the counts tests pin stay as they are.
 *
 * Loaded in a `beforeAll`, after the test file has registered its mocks
 * (as in `pinchedLoops.ts`).
 */
import { afterEach, beforeAll } from 'vitest';
import type { ShadowMismatch } from '../../packages/kernel/src/core/commands/KernelCheckpoint';

const mismatches: ShadowMismatch[] = [];

beforeAll(async () => {
    const { meshDeltaShadow, registerShadowCheckpointer, setShadowMismatchHandler } =
        await import('../../packages/kernel/src/core/commands/KernelCheckpoint');
    registerShadowCheckpointer(meshDeltaShadow);
    setShadowMismatchHandler((m) => { mismatches.push(m); });
    // Load the in-place replay up front, so every undo and
    // redo in every test replays into the mesh (and is checked against
    // the snapshot) rather than the first ones loading whole.
    const { loadReplayStep } = await import('../../packages/kernel/src/core/commands/MeshCommands');
    await loadReplayStep();
});

afterEach(() => {
    if (mismatches.length === 0) return;
    const found = mismatches.splice(0);
    throw new Error(
        `checkpoint shadow disagreed with the snapshot ${found.length} time(s): `
        + found.slice(0, 5).map((m) => `${m.shadow} on ${m.command} (${m.action}, ${m.direction}): ${m.message}`).join('; '),
    );
});
