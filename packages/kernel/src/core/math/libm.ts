/**
 * The kernel's transcendental functions as one name, `libm`, for the
 * packages beside the kernel (STEP, IFC, FOLD, STL, DXF, MCP), which reach
 * the kernel through its `./step-support` entry. Inside the kernel, files
 * import `./fdlibm` directly. See `fdlibm.ts`.
 * @module
 */
import * as libm from './fdlibm';

/** @internal */
export { libm };
