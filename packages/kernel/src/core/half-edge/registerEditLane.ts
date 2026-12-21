/**
 * Registers the edit lane (`EditLane.ts`) when this module evaluates.
 * Imported, for its effect, by what must never meet an unloaded lane and
 * is itself off first paint: the kernel entry (`packages/kernel/src/core/kernel.ts`), the
 * kernel's workers, and the lazy chunks that read or edit a document
 * (the erase and clipboard operators, the document lane, the importers,
 * the composer, the BSP Boolean). Never by a module on a host's first
 * paint.
 * @internal
 */
import * as editLaneOps from './EditLaneImpl';
// Validator rules 29 and 30 read the radial ring: registered with the lane
// by name (a bare import is dropped by a bundler under "sideEffects": false).
import { RADIAL_RING_IMPL } from './RadialRing';
import { RADIAL_EDGE_OPS } from './RadialEdgeOps';
import { registerRadialEdgeOps, registerRadialRingImpl } from './RadialRingCore';
import { registerEditLane } from './EditLane';
import { MESSAGES_EN } from '../messages/messagesEn';
import { registerEnglishCatalog } from '../messages/say';

registerRadialRingImpl(RADIAL_RING_IMPL);
registerRadialEdgeOps(RADIAL_EDGE_OPS);
registerEnglishCatalog(MESSAGES_EN);
registerEditLane(editLaneOps);
