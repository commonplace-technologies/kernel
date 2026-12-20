/**
 * Where an IFC model stands on the earth, as the file states it: the map
 * conversion from the model's coordinates to a projected coordinate
 * system (`IfcMapConversion`, IFC4 and later), that system
 * (`IfcProjectedCRS`), the site's reference latitude, longitude and
 * elevation, and the 3D model context's world coordinate system and true
 * north. Nothing here moves a body: the reader keeps the model's own
 * coordinates, and an application applies this where it wants to.
 */

import type { IfcDocument, IfcEntity, IfcValue } from './ifcDocument';

/**
 * `IfcMapConversion`: a point (x, y, z) of the model, in its length unit,
 * goes to the map as E = Eastings + s(a·x − b·y), N = Northings + s(b·x +
 * a·y), H = OrthogonalHeight + s·z, where (a, b) is the map direction of
 * the model's x axis made unit and s is `scale`. An
 * `IfcMapConversionScaled` (IFC 4.3) adds a factor along each axis.
 * @internal
 */
export interface IfcMapConversionInfo {
    /** The map easting of the model's origin, in the map's unit. */
    readonly eastings: number;
    /** The map northing of the model's origin, in the map's unit. */
    readonly northings: number;
    /** The height of the model's origin above the vertical datum, in the map's unit. */
    readonly orthogonalHeight: number;
    /** The first component of the map direction of the model's x axis, as stated (1 when not given). */
    readonly xAxisAbscissa: number;
    /** The second component of the map direction of the model's x axis, as stated (0 when not given). */
    readonly xAxisOrdinate: number;
    /** 1 when not given. */
    readonly scale: number;
    /** `IfcMapConversionScaled`'s factors along x, y and z, where given. */
    readonly factors?: readonly [number, number, number];
    /** The file's instance number for the entity it was read from (the `n` of `#n=`). */
    readonly entity: number;
}

/**
 * The coordinate reference system a map conversion targets: its name (an
 * EPSG code such as `EPSG:7856`, where the file follows the convention),
 * its datums, map projection, zone and the entity of its map unit.
 * @internal
 */
export interface IfcCrsInfo {
    /** The system's name, often an EPSG code such as `EPSG:7856`, or null. */
    readonly name: string | null;
    /** The system's description, or null. */
    readonly description: string | null;
    /** The geodetic datum, or null. */
    readonly geodeticDatum: string | null;
    /** The vertical datum, or null. */
    readonly verticalDatum: string | null;
    /** The map projection, or null. */
    readonly mapProjection: string | null;
    /** The map zone, or null. */
    readonly mapZone: string | null;
    /** The file's instance number for the map unit's entity, or null. */
    readonly mapUnit: number | null;
    /** The file's instance number for the entity it was read from (the `n` of `#n=`). */
    readonly entity: number;
}

/**
 * Where the model stands, as the file states it (see the module comment).
 * @internal
 */
export interface IfcGeoreference {
    /** The map conversion, or null when the file states none. */
    readonly mapConversion: IfcMapConversionInfo | null;
    /** The coordinate reference system the map conversion targets, or null. */
    readonly crs: IfcCrsInfo | null;
    /** The first site's reference latitude and longitude in decimal degrees, and its elevation in the model's length unit. */
    readonly site: {
        /** The site's reference latitude in decimal degrees, or null. */
        readonly latitude: number | null;
        /** The site's reference longitude in decimal degrees, or null. */
        readonly longitude: number | null;
        /** The site's reference elevation in the model's length unit, or null. */
        readonly elevation: number | null;
        /** The file's instance number for the site's entity. */
        readonly entity: number;
    } | null;
    /**
     * The 3D model context's world coordinate system: its origin (model
     * length unit), z and x axes. Every corpus file sets it to the
     * identity; the reader, like other readers, places bodies in the
     * model's own coordinates and does not apply it.
     */
    readonly worldCoordinateSystem: {
        /** The origin, in the model's length unit. */
        readonly origin: readonly number[];
        /** The z axis, or null when not given. */
        readonly axis: readonly number[] | null;
        /** The x axis, or null when not given. */
        readonly refDirection: readonly number[] | null;
    } | null;
    /** The model context's true north: the direction of north in the model's x–y plane, where given. */
    readonly trueNorth: readonly number[] | null;
}

const num = (v: IfcValue | undefined): number | null => {
    if (v?.kind === 'num') return v.v;
    if (v?.kind === 'typed') return num(v.arguments[0]);
    return null;
};
const text = (v: IfcValue | undefined): string | null => {
    if (v?.kind === 'str') return v.v;
    if (v?.kind === 'typed') return text(v.arguments[0]);
    if (v?.kind === 'enum') return v.v;
    return null;
};
const ref = (v: IfcValue | undefined): number | null => (v?.kind === 'ref' ? v.id : null);
const nums = (v: IfcValue | undefined): number[] => (v?.kind === 'list' ? v.items.map((x) => num(x)).filter((x): x is number => x !== null) : []);

/** An `IfcCompoundPlaneAngleMeasure` (degrees, minutes, seconds, millionths of a second; each signed alike) in decimal degrees. */
function degrees(v: IfcValue | undefined): number | null {
    const parts = nums(v?.kind === 'typed' ? v.arguments[0] : v);
    if (!parts.length) return null;
    const [d = 0, m = 0, s = 0, u = 0] = parts;
    return d + m / 60 + (s + u / 1e6) / 3600;
}

/**
 * The georeference a document states (see {@link IfcGeoreference}).
 * @internal
 */
export function georeferenceOf(doc: IfcDocument): IfcGeoreference {
    const point = (id: number | null): number[] | null => {
        const e = id === null ? undefined : doc.entity(id);
        return e ? nums(e.attributes[0]) : null;
    };
    let mapConversion: IfcMapConversionInfo | null = null;
    let crs: IfcCrsInfo | null = null;
    const conversion: IfcEntity | undefined = doc.ofType('IFCMAPCONVERSION')[0] ?? doc.ofType('IFCMAPCONVERSIONSCALED')[0];
    if (conversion) {
        // (SourceCRS, TargetCRS, Eastings, Northings, OrthogonalHeight, XAxisAbscissa, XAxisOrdinate, Scale[, FactorX, FactorY, FactorZ])
        const a = conversion.attributes;
        const factors = [num(a[8]), num(a[9]), num(a[10])];
        mapConversion = {
            eastings: num(a[2]) ?? 0, northings: num(a[3]) ?? 0, orthogonalHeight: num(a[4]) ?? 0,
            xAxisAbscissa: num(a[5]) ?? 1, xAxisOrdinate: num(a[6]) ?? 0, scale: num(a[7]) ?? 1,
            ...(factors.every((f) => f !== null) ? { factors: factors as [number, number, number] } : {}),
            entity: conversion.id,
        };
        const target = doc.entity(ref(a[1]) ?? -1);
        if (target) {
            // IfcProjectedCRS(Name, Description, GeodeticDatum, VerticalDatum, MapProjection, MapZone, MapUnit)
            const t = target.attributes;
            crs = {
                name: text(t[0]), description: text(t[1]), geodeticDatum: text(t[2]), verticalDatum: text(t[3]),
                mapProjection: text(t[4]), mapZone: text(t[5]), mapUnit: ref(t[6]), entity: target.id,
            };
        }
    }
    const siteEntity = doc.ofType('IFCSITE')[0];
    // IfcSite(…, RefLatitude 9, RefLongitude 10, RefElevation 11, …)
    const site = siteEntity
        ? { latitude: degrees(siteEntity.attributes[9]), longitude: degrees(siteEntity.attributes[10]), elevation: num(siteEntity.attributes[11]), entity: siteEntity.id }
        : null;
    let worldCoordinateSystem: IfcGeoreference['worldCoordinateSystem'] = null;
    let trueNorth: number[] | null = null;
    for (const ctx of doc.ofType('IFCGEOMETRICREPRESENTATIONCONTEXT')) {
        // (ContextIdentifier, ContextType, CoordinateSpaceDimension, Precision, WorldCoordinateSystem, TrueNorth)
        if (num(ctx.attributes[2]) !== 3) continue;
        const wcs = doc.entity(ref(ctx.attributes[4]) ?? -1);
        if (wcs) {
            worldCoordinateSystem = {
                origin: point(ref(wcs.attributes[0])) ?? [0, 0, 0],
                axis: point(ref(wcs.attributes[1])),
                refDirection: point(ref(wcs.attributes[2])),
            };
        }
        trueNorth = point(ref(ctx.attributes[5]));
        break;
    }
    return { mapConversion, crs, site, worldCoordinateSystem, trueNorth };
}
