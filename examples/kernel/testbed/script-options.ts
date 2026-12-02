/**
 * How the editor checks a script (`editor.ts`), and how the presets'
 * type-check test checks them (`kernel-testbed-types.test.ts`): as
 * JavaScript against the kernel's declarations, every script a module so
 * top-level `await` checks, with the worker's globals (no DOM). Numbers
 * are TypeScript's own enum values, which Monaco takes too.
 */
export const SCRIPT_COMPILER_OPTIONS = {
    allowJs: true,
    checkJs: true,
    /** ES2020 */
    target: 7,
    /** ESNext */
    module: 99,
    /** Node (node10) */
    moduleResolution: 2,
    /** Force: every script is a module. */
    moduleDetection: 3,
    lib: ['lib.es2022.d.ts', 'lib.webworker.d.ts'],
    noEmit: true,
    // Verb results are not narrowed by `ok` yet: strict null checks would mark correct scripts.
    strict: false,
} as const;

/** Where the editor puts the declarations: `file:///kernel-types/<path>` and the globals. */
export const TYPES_ROOT = 'file:///kernel-types/';
export const GLOBALS_PATH = 'file:///testbed-globals.d.ts';
