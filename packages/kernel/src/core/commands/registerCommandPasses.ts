/**
 * Registers the edit lane's command passes (`CommandPassLane.ts`) when
 * this module evaluates. For the kernel entry (`packages/kernel/src/core/kernel.ts`)
 * only; never imported by a host's first paint.
 * @internal
 */
import * as passes from './CommandPasses';
import { registerCommandPasses } from './CommandPassLane';

registerCommandPasses(passes);
