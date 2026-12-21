/**
 * The kernel's entry for a library user (ADR-132): import this first and
 * every capability the app loads lazily is already registered, so nothing
 * here ever waits for a load (decision 2026-11-13, its first-paint rule).
 *
 * Registered so far: the edit lane (validation, repair, merge) and its
 * command passes. The app itself never imports this module.
 * @internal
 */
import './half-edge/registerEditLane';
import './commands/registerCommandPasses';

export { editLaneLoaded } from './half-edge/EditLane';
