// Types for packages.mjs, imported by tests and config/vite.kernel-beside.ts.
/** A package's committed manifest, as far as the checks read it. */
export interface Manifest {
    name: string;
    version: string;
    exports: Record<string, unknown>;
    sideEffects: boolean | string[];
    bin?: Record<string, string>;
    dependencies?: Record<string, string>;
    peerDependencies?: Record<string, string>;
    peerDependenciesMeta?: Record<string, { optional?: boolean }>;
    [key: string]: unknown;
}
/** One package: its short name, its folder, its sources and its manifest. */
export interface PackageRecord {
    readonly name: string;
    readonly label: string;
    readonly dir: string;
    readonly src: string;
    readonly npmName: string;
    readonly manifest: Manifest;
}
export declare const ROOT: string;
export declare const KERNEL_NAME: string;
export declare const KERNEL: PackageRecord;
export declare const PACKAGES_BESIDE: readonly PackageRecord[];
export declare const MCP: PackageRecord;
export declare const PACKAGES: readonly PackageRecord[];
export declare function besidePackage(name: string): PackageRecord;
export declare const THREE_ADAPTER: readonly string[];
export declare function dependenciesOf(pkg: { manifest: Manifest }): string[];
export declare function stripComments(source: string): string;
export declare function isSource(file: string): boolean;
export declare function isPackageMember(pkg: { src: string }, file: string): boolean;
export declare function isMember(file: string): boolean;
export declare function isStepMember(file: string): boolean;
export declare function isBesideMember(file: string): boolean;
export declare function packageOfFile(file: string): PackageRecord | undefined;
export declare function packageOf(spec: string): string;
export declare function resolveImport(repoRoot: string, from: string, spec: string): { file?: string; pkg?: string };
export declare function leaksOf(
    repoRoot: string, file: string, source: string,
    world?: { packages: string[]; isMember: (file: string) => boolean },
): string[];
export declare function memberFiles(repoRoot: string, pkg?: { src: string }): string[];
export declare function scanPackage(repoRoot: string, pkg?: PackageRecord): string[];
export declare function scanKernelPackage(repoRoot: string): string[];
export declare function threeNamesOf(source: string): string[];
export declare const HOST_ENVIRONMENT: string;
export declare function hostGlobalsOf(source: string): string[];
export declare function scanHostGlobals(repoRoot: string): string[];
export declare const KERNEL_LICENSE: string;
export declare function manifestProblems(repository?: { version: string; devDependencies?: Record<string, string> }): string[];
