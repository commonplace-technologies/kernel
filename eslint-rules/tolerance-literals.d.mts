// Types for tolerance-literals.mjs, imported by
// tests/core/toleranceLiterals.test.ts and packages/kernel/src/core/math/KernelTolerances.test.ts.
export declare const SCOPES: string[];
export declare const EXCLUDED_DIRS: string[];
export declare const EXCLUDED_FILES: string[];
export declare const HOMES: string[];
export declare const HOME_DIR: string;
export declare function toleranceLiteralsOf(source: string): string[];
export declare function isInScope(file: string): boolean;
export declare function scanToleranceLiterals(repoRoot: string): Record<string, number>;
export declare function readAllowlist(): Record<string, number>;
export declare function classOf(literal: string): 'A' | 'B' | 'B/C' | 'C' | 'D' | 'E';
export declare const BASIS_FILE: string;
export declare function homeFiles(repoRoot: string): string[];
export declare function scanHomeLiterals(repoRoot: string): Record<string, number>;
export declare function readHomesAllowlist(): Record<string, number>;
