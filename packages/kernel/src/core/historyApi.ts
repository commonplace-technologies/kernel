// The public word for a model's history (`History`); the class is
// `MeshHistory` inside the kernel, and `MeshHistory` is also its earlier
// public name (kernelApi.ts), kept until 0.5.0.
import { MeshHistory as MeshHistoryImpl } from './commands/MeshHistory';

/**
 * A model's history: runs each step through the kernel's passes and the
 * postcondition gate, puts a refused or thrown step back, and keeps undo
 * and redo.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export const History = MeshHistoryImpl;

/**
 * An instance of `History`.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type History = MeshHistoryImpl;
