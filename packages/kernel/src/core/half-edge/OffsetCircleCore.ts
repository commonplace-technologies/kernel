/**
 * Offset's handle on the closed circle's edge rung (`OffsetCircle.ts`),
 * kept off first paint. {@link offsetCircleOrNull} returns the module once
 * it has loaded and starts the load otherwise; the tool starts it when a
 * circle's gesture starts (`OffsetCore.warmLadderCircle`), so the commit
 * finds it there, and the verb awaits {@link loadOffsetCircle} first.
 * @internal
 */
import { kernelPart } from '../kernelPart';

type OffsetCircleModule = typeof import('./OffsetCircle');

let loaded: OffsetCircleModule | null = null;

/** Load the circle's rung (idempotent).
 * @internal */
export const loadOffsetCircle = kernelPart('offset-circle', () => import('./OffsetCircle').then((m) => { loaded = m; return m; }));

/** The circle's rung, or `null` while it loads (and the load is started).
 * @internal */
export function offsetCircleOrNull(): OffsetCircleModule | null {
    if (!loaded) void loadOffsetCircle().catch(() => undefined);
    return loaded;
}
