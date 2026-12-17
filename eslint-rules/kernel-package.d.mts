// Types for kernel-package.mjs, imported by
// src/core/kernelPackage.guard.test.ts and config/vite.kernel-beside.ts.
/** The record of one package in kernel-package.json. */
export interface PackageRecord { memberDirs: string[]; memberFiles: string[]; packages: string[] }
/** A package released beside the kernel: `@commonplace-technologies/kernel-<name>`, recorded under `key`. */
export interface PackageBeside { readonly name: string; readonly key: PackageKey; readonly label: string }
export type PackageKey = 'stepPackage' | 'ifcPackage' | 'foldPackage' | 'stlPackage' | 'dxfPackage' | 'civilPackage';
export declare const config: {
    memberDirs: string[];
    memberFiles: string[];
    excludedFiles?: string[];
    packages: string[];
    stepPackage: PackageRecord;
    threeAdapter: { memberFiles: string[] };
    ifcPackage: PackageRecord;
    foldPackage: PackageRecord;
    stlPackage: PackageRecord;
    dxfPackage: PackageRecord;
    civilPackage: PackageRecord;
};
export declare function stripComments(source: string): string;
export declare function isSource(file: string): boolean;
export declare function isMember(file: string): boolean;
export declare const PACKAGES_BESIDE: readonly PackageBeside[];
export declare function besidePackage(name: string): PackageBeside;
export declare function isPackageMember(key: PackageKey, file: string): boolean;
export declare function isBesideMember(file: string): boolean;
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
export declare function scanPackage(repoRoot: string, key: PackageKey): string[];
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
