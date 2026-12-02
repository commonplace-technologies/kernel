// Monaco's full editor entry has no declarations of its own: `editor.ts`
// types it as the package's main module (`typeof import('monaco-editor')`).
declare module 'monaco-editor/editor/editor.main.js';

// The kernel's declarations for the editor, served by the testbed's Vite
// plugin from generated/kernel-types.json (scripts/testbed-types.mjs).
declare module 'virtual:testbed-kernel-types' {
    const types: { files: Record<string, string> };
    export default types;
}
