/**
 * The members of rhino3dm the `.3dm` reader uses, Rhino's units, and the small geometry the reader's parts share.
 * @internal
 */
import type { ImportLayer, ImportLengthUnit, Vec3 } from '@commonplace-technologies/kernel/step-support';

// ── the members of rhino3dm this reader uses ────────────────────────────

/**
 * An embind enum member.
 * @internal
 */
export interface EnumValue { value: number }
/**
 * @internal
 */
export interface List<T> { count: number; get(i: number): T }
/**
 * @internal
 */
export interface RCurve { domain: number[]; pointAt(t: number): number[]; isLinear(): boolean; toNurbsCurve?(): RNurbsCurve | null | undefined }
/**
 * A NURBS curve; its knot list leaves out the two end knots, and its points are weighted.
 * @internal
 */
export interface RNurbsCurve { degree: number; knots(): List<number>; points(): List<number[]>; delete(): void }
/**
 * @internal
 */
export interface RSurface {
    domain(direction: number): number[];
    pointAt(u: number, v: number): number[];
    isPlanar(tolerance: number): boolean;
    isClosed(direction: number): boolean;
    /** 0 south, 1 east, 2 north, 3 west. */
    isSingular(side: number): boolean;
    isPeriodic(direction: number): boolean;
    toNurbsSurface(): RNurbsSurface | null | undefined;
    /** `[ok, u, v]`: this surface's parameters for a point of its NURBS form. */
    getSurfaceParameterFromNurbsFormParameter(u: number, v: number): [boolean, number, number];
    /** `[ok, u, v]`: its NURBS form's parameters for a point of this surface. */
    getNurbsFormParameterFromSurfaceParameter(u: number, v: number): [boolean, number, number];
}
/**
 * A NURBS surface; its knot lists leave out the two end knots, and its points are weighted.
 * @internal
 */
export interface RNurbsSurface {
    degree(direction: number): number;
    domain(direction: number): number[];
    pointAt(u: number, v: number): number[];
    knotsU(): List<number>;
    knotsV(): List<number>;
    points(): { countU: number; countV: number; get(i: number, j: number): number[] };
    delete(): void;
}
/**
 * @internal
 */
export interface RMesh { vertices(): { count: number; point3dAt(i: number): number[] }; faces(): List<number[]> }
/**
 * @internal
 */
export interface RTrim { edgeIndex: number; isReversed: boolean; startVertexIndex: number; endVertexIndex: number }
/**
 * @internal
 */
export interface RLoop { loopType: EnumValue; trims: List<RTrim> }
/**
 * @internal
 */
export interface RFace {
    orientationIsReversed: boolean;
    underlyingSurface(): RSurface;
    getMesh(type: EnumValue): RMesh | null | undefined;
    loops: List<RLoop>;
    duplicateFace(duplicateMeshes: boolean): RBrep | null | undefined;
}
/**
 * @internal
 */
export interface RBrep {
    isSurface: boolean;
    faces(): List<RFace>;
    edges(): List<RCurve>;
    vertices(): List<{ location: number[] }>;
    /** The Brep as an openNURBS archive (base64): where its trim curves are read from. */
    encode?(): { archive3dm: number; data: string };
    delete(): void;
}
/**
 * @internal
 */
export interface RGeometry { objectType: EnumValue }
/**
 * @internal
 */
export interface RAttributes { name: string; id: string; visible: boolean; isInstanceDefinitionObject: boolean; layerIndex?: number }
/**
 * @internal
 */
export interface RLayer { name: string; id?: string; parentLayerId?: string; visible?: boolean; color?: { r: number; g: number; b: number } }
/**
 * @internal
 */
export interface RObject { attributes(): RAttributes; geometry(): RGeometry | null | undefined }
/**
 * @internal
 */
export interface RInstanceDefinition { id: string; name: string; getObjectIds(): unknown }

/**
 * The parts of a rhino3dm `File3dm` this reader reads.
 * @internal
 */
export interface RhinoFile3dm {
    archiveVersion: number;
    settings(): { modelAbsoluteTolerance: number; modelUnitSystem: EnumValue };
    objects(): List<RObject> & { findId(id: string): RObject | null | undefined };
    instanceDefinitions(): List<RInstanceDefinition>;
    layers(): { count: number; get?(i: number): RLayer };
    materials(): { count: number };
    delete(): void;
}

/**
 * The parts of the rhino3dm module this reader uses.
 * @internal
 */
export interface Rhino3dmModule {
    File3dm: { fromByteArray(bytes: Uint8Array): RhinoFile3dm | null | undefined };
    MeshType: { Render: EnumValue };
    ObjectType: Record<string, EnumValue>;
    BrepLoopType: Record<string, EnumValue>;
    UnitSystem: Record<string, EnumValue>;
    Brep: { createFromSurface(surface: RSurface): RBrep | null | undefined };
}

// ── units ───────────────────────────────────────────────────────────────

/**
 * Rhino's unit → the ImportIR unit it is written in, and the factor.
 * @internal
 */
export const UNITS: Record<string, [ImportLengthUnit, number, string]> = {
    Angstroms: ['mm', 1 / 1e7, 'ångströms'], Nanometers: ['mm', 1 / 1e6, 'nanometers'], Microns: ['mm', 1 / 1e3, 'microns'],
    Millimeters: ['mm', 1, 'millimeters'], Centimeters: ['cm', 1, 'centimeters'], Decimeters: ['cm', 10, 'decimeters'],
    Meters: ['m', 1, 'meters'], Dekameters: ['m', 10, 'dekameters'], Hectometers: ['m', 100, 'hectometers'],
    Kilometers: ['m', 1e3, 'kilometers'], Megameters: ['m', 1e6, 'megameters'], Gigameters: ['m', 1e9, 'gigameters'],
    Microinches: ['in', 1 / 1e6, 'microinches'], Mils: ['in', 1 / 1e3, 'mils'], Inches: ['in', 1, 'inches'], Feet: ['ft', 1, 'feet'],
    Yards: ['ft', 3, 'yards'], Miles: ['ft', 5280, 'miles'], PrinterPoints: ['in', 1 / 72, 'printer points'],
    PrinterPicas: ['in', 1 / 6, 'printer picas'], NauticalMiles: ['m', 1852, 'nautical miles'],
    AstronomicalUnits: ['m', 1.495978707e11, 'astronomical units'], LightYears: ['m', 9.4607304725808e15, 'light years'],
    Parsecs: ['m', 3.085677581491367e16, 'parsecs'],
};

// ── small geometry ──────────────────────────────────────────────────────

/**
 * @internal
 */
export const sub = (a: readonly number[], b: readonly number[]): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
/**
 * @internal
 */
export const dot = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
/**
 * @internal
 */
export const cross = (a: readonly number[], b: readonly number[]): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
/**
 * @internal
 */
export const norm = (a: readonly number[]) => Math.hypot(a[0], a[1], a[2]);
/**
 * @internal
 */
export const dist = (a: readonly number[], b: readonly number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
/**
 * @internal
 */
export const v3 = (p: readonly number[]): Vec3 => [p[0], p[1], p[2]];

/**
 * @internal
 */
export function listOf<T>(l: List<T>): T[] {
    const out: T[] = [];
    for (let i = 0; i < l.count; i++) out.push(l.get(i));
    return out;
}

/**
 * @internal
 */
export const hex2 = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');

/**
 * The file's layer table as `ImportLayer`s, parents first.
 * @internal
 */
export function readLayers(file: RhinoFile3dm): ImportLayer[] {
    const table = file.layers();
    if (!table.get) return [];
    const raw: RLayer[] = [];
    for (let i = 0; i < table.count; i++) raw.push(table.get(i));
    const byGuid = new Map<string, string>();
    raw.forEach((l, i) => { if (l.id) byGuid.set(l.id, `L${i}`); });
    const out: ImportLayer[] = raw.map((l, i) => {
        const parent = l.parentLayerId ? byGuid.get(l.parentLayerId) : undefined;
        return {
            id: `L${i}`,
            name: l.name || `Layer ${i + 1}`,
            ...(parent && parent !== `L${i}` ? { parent } : {}),
            ...(l.visible === false ? { visible: false as const } : {}),
            ...(l.color ? { color: `#${hex2(l.color.r)}${hex2(l.color.g)}${hex2(l.color.b)}` } : {}),
        };
    });
    // Parents before children (the table need not be in that order).
    const done = new Set<string>(), sorted: ImportLayer[] = [];
    const visit = (l: ImportLayer, depth: number) => {
        if (done.has(l.id) || depth > out.length) return;
        const p = l.parent ? out.find((x) => x.id === l.parent) : undefined;
        if (p) visit(p, depth + 1);
        done.add(l.id); sorted.push(l);
    };
    for (const l of out) visit(l, 0);
    return sorted;
}

/**
 * @internal
 */
export function deleteQuietly(x: unknown): void {
    const d = (x as { delete?: () => void } | null)?.delete;
    if (typeof d === 'function') { try { d.call(x); } catch { /* already freed */ } }
}

/**
 * Distance from `p` to segment `ab`, and the segment parameter of the nearest point.
 * @internal
 */
export function segmentDistance(p: readonly number[], a: readonly number[], b: readonly number[]): [number, number] {
    const ab = sub(b, a);
    const l2 = dot(ab, ab);
    const s = l2 > 0 ? Math.max(0, Math.min(1, dot(sub(p, a), ab) / l2)) : 0;
    return [dist(p, [a[0] + ab[0] * s, a[1] + ab[1] * s, a[2] + ab[2] * s]), s];
}


/**
 * @internal
 */
export interface LoopPoint { p: Vec3; singular: boolean; trimStart: boolean; trim: number; edge: number; k: number; rev: boolean }
/**
 * @internal
 */
export interface FaceLoop { outer: boolean; points: LoopPoint[]; curvedEdges: number[] }
