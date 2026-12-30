// The file's frame: its unit, the origin taken off every coordinate, and
// the coordinates themselves. LandXML writes a point northing first
// ("N E Z"); the frame turns it to (east, north, height), in meters, less
// the origin, the subtraction done on the written digits.

import { decimalOf, decimalToNumber, floorTo, parseDecimal, subtractDecimal, type Decimal } from './landXmlDecimal';
import type { XmlElement } from './landXmlParse';

/**
 * Meters in one of each length unit LandXML 1.2 names.
 * @internal
 */
export const LANDXML_LINEAR_UNITS: Readonly<Record<string, number>> = {
    millimeter: 0.001,
    centimeter: 0.01,
    meter: 1,
    kilometer: 1000,
    foot: 0.3048,
    USSurveyFoot: 1200 / 3937,
    inch: 0.0254,
    mile: 1609.344,
};

/**
 * Radians in one of each angle unit LandXML 1.2 names (`decimal dd.mm.ss` read apart).
 * @internal
 */
export const LANDXML_ANGULAR_UNITS: Readonly<Record<string, number>> = {
    radians: 1,
    grads: Math.PI / 200,
    'decimal degrees': Math.PI / 180,
};

/**
 * A coordinate as the file writes it, parsed.
 * @internal
 */
export interface Written {
    readonly decimal: Decimal;
}

/**
 * The unit of a LandXML file: its linear unit's name and meters, and the height unit's.
 * @internal
 */
export interface LandXmlUnits {
    readonly linear: string;
    readonly meters: number;
    readonly heightMeters: number;
}

/**
 * Why a file's units cannot be read: it states none, or one LandXML does not name.
 * @internal
 */
export type UnitsProblem = { readonly why: 'no-unit' } | { readonly why: 'unknown-unit'; readonly unit: string };

/**
 * The file's units, or why they cannot be read.
 * @internal
 */
export function readUnits(units: XmlElement | undefined): LandXmlUnits | UnitsProblem {
    const system = units?.children.find((c) => c.name === 'Metric' || c.name === 'Imperial');
    const linear = system?.attrs.linearUnit;
    if (!system || linear === undefined) return { why: 'no-unit' };
    const meters = LANDXML_LINEAR_UNITS[linear];
    if (meters === undefined) return { why: 'unknown-unit', unit: linear };
    const elevation = system.attrs.elevationUnit;
    const heightMeters = elevation === undefined ? meters : LANDXML_LINEAR_UNITS[elevation];
    if (heightMeters === undefined) return { why: 'unknown-unit', unit: elevation! };
    return { linear, meters, heightMeters };
}

/**
 * The coordinates of a point list's text, as (north, east[, height])
 * tuples of `dims` numbers; undefined where the text holds something
 * other than numbers, or a count not a multiple of `dims`.
 * @internal
 */
export function readTuples(text: string, dims: 2 | 3): Decimal[][] | undefined {
    const words = text.trim().split(/[\s,]+/).filter((w) => w.length > 0);
    if (words.length === 0 || words.length % dims !== 0) return undefined;
    const out: Decimal[][] = [];
    for (let i = 0; i < words.length; i += dims) {
        const t: Decimal[] = [];
        for (let k = 0; k < dims; k++) {
            const d = parseDecimal(words[i + k]);
            if (!d) return undefined;
            t.push(d);
        }
        out.push(t);
    }
    return out;
}

/**
 * One point's text (`N E` or `N E Z`), or undefined.
 * @internal
 */
export function readPoint(text: string): Decimal[] | undefined {
    const words = text.trim().split(/[\s,]+/).filter((w) => w.length > 0);
    if (words.length !== 2 && words.length !== 3) return undefined;
    const t = words.map(parseDecimal);
    return t.every((d): d is Decimal => d !== undefined) ? t : undefined;
}

/**
 * The frame points are read into: `origin` (east, north, height) in the
 * file's units, taken off each coordinate in decimal before it is scaled
 * to meters.
 * @internal
 */
export class LandXmlFrame {
    readonly units: LandXmlUnits;
    readonly origin: readonly [number, number, number];
    private readonly o: readonly [Decimal, Decimal, Decimal];

    constructor(units: LandXmlUnits, origin: readonly [number, number, number]) {
        this.units = units;
        this.origin = origin;
        this.o = [decimalOf(origin[0]), decimalOf(origin[1]), decimalOf(origin[2])];
    }

    /** A written (north, east[, height]) tuple as (x, y, z) in meters, in the frame; z is 0 when the tuple has none. */
    point(t: readonly Decimal[]): [number, number, number] {
        const { meters, heightMeters } = this.units;
        const x = decimalToNumber(subtractDecimal(t[1], this.o[0])) * meters;
        const y = decimalToNumber(subtractDecimal(t[0], this.o[1])) * meters;
        const z = t.length > 2 ? decimalToNumber(subtractDecimal(t[2], this.o[2])) * heightMeters : 0;
        return [x, y, z];
    }

    /** A height as written, in meters above the frame's origin. */
    height(d: Decimal): number {
        return decimalToNumber(subtractDecimal(d, this.o[2])) * this.units.heightMeters;
    }

    /** A length (or station) as written, in meters. */
    length(d: Decimal | number): number {
        return (typeof d === 'number' ? d : decimalToNumber(d)) * this.units.meters;
    }
}

/**
 * The origin a file is read about when the host gives none: the lower
 * corner of the box of every point it states, each coordinate rounded
 * down to a whole 100 units (0 where the file states no height).
 * @internal
 */
export function defaultOrigin(tuples: Iterable<readonly Decimal[]>): [number, number, number] {
    let e = Infinity, n = Infinity, h = Infinity;
    for (const t of tuples) {
        n = Math.min(n, decimalToNumber(t[0]));
        e = Math.min(e, decimalToNumber(t[1]));
        if (t.length > 2) h = Math.min(h, decimalToNumber(t[2]));
    }
    const round = (v: number) => (Number.isFinite(v) ? floorTo(v, 100) : 0);
    return [round(e), round(n), round(h)];
}
