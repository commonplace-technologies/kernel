// Types for kernel-package.mjs, imported by
// src/core/kernelPackage.guard.test.ts.
export declare const config: {
    memberDirs: string[];
    memberFiles: string[];
    excludedFiles?: string[];
    packages: string[];
    stepPackage: { memberDirs: string[]; memberFiles: string[]; packages: string[] };
    threeAdapter: { memberFiles: string[] };
    ifcPackage: { memberDirs: string[]; memberFiles: string[]; packages: string[] };
    foldPackage: { memberDirs: string[]; memberFiles: string[]; packages: string[] };
    stlPackage: { memberDirs: string[]; memberFiles: string[]; packages: string[] };
    dxfPackage: { memberDirs: string[]; memberFiles: string[]; packages: string[] };
    civilPackage: { memberDirs: string[]; memberFiles: string[]; packages: string[] };
};
export declare function stripComments(source: string): string;
export declare function isSource(file: string): boolean;
export declare function isMember(file: string): boolean;
export declare function isStepMember(file: string): boolean;
export declare function isIfcMember(file: string): boolean;
export declare function isFoldMember(file: string): boolean;
export declare function isStlMember(file: string): boolean;
export declare function isDxfMember(file: string): boolean;
export declare function isCivilMember(file: string): boolean;
export declare function packageOf(spec: string): string;
export declare function resolveImport(repoRoot: string, from: string, spec: string): { file?: string; pkg?: string };
export declare function leaksOf(
    repoRoot: string, file: string, source: string,
    world?: { packages: string[]; isMember: (file: string) => boolean },
): string[];
export declare function memberFiles(repoRoot: string, group?: { memberDirs: string[]; memberFiles: string[]; excludedFiles?: string[] }): string[];
export declare function scanKernelPackage(repoRoot: string): string[];
export declare function scanStepPackage(repoRoot: string): string[];
export declare function scanIfcPackage(repoRoot: string): string[];
export declare function scanFoldPackage(repoRoot: string): string[];
export declare function scanStlPackage(repoRoot: string): string[];
export declare function scanDxfPackage(repoRoot: string): string[];
export declare function scanCivilPackage(repoRoot: string): string[];
export declare function stepKernelImports(repoRoot: string): string[];
export declare function internalEntryOf(file: string): string;
export declare function threeNamesOf(source: string): string[];
export declare const HOST_ENVIRONMENT: string;
export declare function hostGlobalsOf(source: string): string[];
export declare function scanHostGlobals(repoRoot: string): string[];
