// Types for step-support.mjs, for the tests that import it.
export declare const STEP_SUPPORT: string;
export declare const STEP_SUPPORT_ENTRY: string;
export declare function entryNames(root?: string): { values: Set<string>; types: Set<string> };
export declare function kernelPathImports(root?: string): string[];
export declare function stepKernelNames(root?: string): Map<string, { values: Set<string>; types: Set<string> }>;
export declare function stepSupportExports(root?: string): Set<string>;
export declare function renderStepSupport(root?: string): string;
