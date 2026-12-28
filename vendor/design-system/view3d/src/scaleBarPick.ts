import type { DisplayUnits as UnitSystem } from './displayUnits';
const SCALE_BAR_INCH_SLACK = 1e-9;
const SCALE_BAR_WHOLE_REL = 1e-6;
const METERS_PER_INCH = 0.0254;
const METERS_PER_FOOT = 0.3048;
export type ScaleBarDisplaySystem = 'metric' | 'imperial';
export type ScaleBarMetricUnit = 'mm' | 'cm' | 'm';
const MM_PER_METRIC: Record<ScaleBarMetricUnit, number> = { mm: 1, cm: 10, m: 1000 };
function metersPer(u: ScaleBarMetricUnit): number {
    return MM_PER_METRIC[u] / 1000;
}
function fromWorldLength(worldMeters: number, system: ScaleBarDisplaySystem, unit: ScaleBarMetricUnit = 'm'): number {
    return system === 'imperial' ? worldMeters / METERS_PER_FOOT : worldMeters / metersPer(unit);
}
function trimZeros(s: string): string {
    return s.includes('.') ? s.replace(/\.?0+$/, '') : s;
}
function gcd(a: number, b: number): number {
    while (b) {
        [a, b] = [b, a % b];
    }
    return a;
}
function formatImperial(absMeters: number, denominator: number, zeroFeet: boolean): string {
    const denom = denominator >= 1 ? denominator : 16;
    const totalSub = Math.round((absMeters / METERS_PER_INCH) * denom);
    const subPerFoot = 12 * denom;
    const feet = Math.floor(totalSub / subPerFoot);
    const rem = totalSub - feet * subPerFoot;
    const inchWhole = Math.floor(rem / denom);
    let fracNum = rem - inchWhole * denom;
    let fracDen = denom;
    if (fracNum > 0) {
        const g = gcd(fracNum, fracDen);
        fracNum /= g;
        fracDen /= g;
    }
    const hasInch = inchWhole > 0 || fracNum > 0;
    const showFeet = feet > 0 || zeroFeet;
    const showInch = hasInch || !showFeet;
    let out = '';
    if (showFeet)
        out += `${feet}'`;
    if (showFeet && showInch)
        out += '-';
    if (showInch) {
        let inch = '';
        if (inchWhole > 0)
            inch += `${inchWhole}`;
        if (fracNum > 0)
            inch += `${inchWhole > 0 ? ' ' : (showFeet ? '0 ' : '')}${fracNum}/${fracDen}`;
        if (inch === '')
            inch = '0';
        out += `${inch}"`;
    }
    return out;
}
const TARGET_PX = 160;
export interface ScaleBarPick {
    worldLength: number;
    pixelLength: number;
    segments: number;
    ticks: {
        value: number;
        fraction: number;
    }[];
}
function leadingDigit(value: number): 1 | 2 | 5 {
    const m = Math.round(value / Math.pow(10, Math.floor(Math.log10(value))));
    return m === 2 ? 2 : m === 5 ? 5 : 1;
}
function segmentsFor(mantissa: 1 | 2 | 5): number {
    return mantissa === 2 ? 4 : 5;
}
export function pickScaleBar(scale: number, displayPerWorld: number = 1, targetPx: number = TARGET_PX): ScaleBarPick | null {
    if (!Number.isFinite(scale) || scale <= 0)
        return null;
    if (!Number.isFinite(displayPerWorld) || displayPerWorld <= 0)
        return null;
    const rawDisplay = (targetPx / scale) * displayPerWorld;
    const pow = Math.pow(10, Math.floor(Math.log10(rawDisplay)));
    const candidates = [0.5, 1, 2, 5, 10].map((m) => m * pow);
    let niceDisplay = candidates[0];
    let best = Infinity;
    for (const c of candidates) {
        const dist = Math.abs(Math.log(c) - Math.log(rawDisplay));
        if (dist < best) {
            best = dist;
            niceDisplay = c;
        }
    }
    const worldLength = niceDisplay / displayPerWorld;
    const pixelLength = worldLength * scale;
    const segments = segmentsFor(leadingDigit(niceDisplay));
    const ticks = [];
    for (let i = 0; i <= segments; i++) {
        const fraction = i / segments;
        ticks.push({ value: worldLength * fraction, fraction });
    }
    return { worldLength, pixelLength, segments, ticks };
}
export const SCALE_BAR_CHAR_PX = 6;
const CHAR_PX = SCALE_BAR_CHAR_PX;
const LABEL_GAP_PX = 6;
export interface ScaleBarTick {
    fraction: number;
    label: string;
}
export interface ScaleBarReading {
    worldLength: number;
    pixelLength: number;
    segments: number;
    ticks: ScaleBarTick[];
    unitTag: string;
}
type Base = Omit<ScaleBarReading, 'ticks'> & {
    values: string[];
};
function decimalsFor(step: number): number {
    for (let d = 0; d <= 9; d++) {
        const k = step * 10 ** d;
        if (Math.abs(k - Math.round(k)) < SCALE_BAR_WHOLE_REL * Math.max(1, k))
            return d;
    }
    return 9;
}
const SI: {
    tag: string;
    meters: number;
}[] = [
    { tag: 'km', meters: 1e3 },
    { tag: 'm', meters: 1 },
    { tag: 'cm', meters: 1e-2 },
    { tag: 'mm', meters: 1e-3 },
    { tag: 'µm', meters: 1e-6 },
    { tag: 'nm', meters: 1e-9 },
];
function metricUnitFor(totalMeters: number, documentUnit: ScaleBarMetricUnit): {
    tag: string;
    meters: number;
} {
    if (totalMeters >= 1e4)
        return SI[0];
    const doc = SI.find((u) => u.tag === documentUnit)!;
    if (totalMeters / doc.meters >= 0.01)
        return doc;
    return SI.find((u) => totalMeters / u.meters >= 1) ?? SI[SI.length - 1];
}
const INCH_LENGTHS = [0.25, 0.5, 1, 2, 4, 6, 12];
function metric(scale: number, documentUnit: ScaleBarMetricUnit): Base {
    const spec = pickScaleBar(scale, fromWorldLength(1, 'metric', documentUnit), TARGET_PX)!;
    const unit = metricUnitFor(spec.worldLength, documentUnit);
    const stepInUnit = spec.worldLength / spec.segments / unit.meters;
    const d = decimalsFor(stepInUnit);
    const values = spec.ticks.map((t) => trimZeros((t.value / unit.meters).toFixed(d)));
    return { worldLength: spec.worldLength, pixelLength: spec.pixelLength, segments: spec.segments, unitTag: unit.tag, values };
}
function imperial(scale: number): Base {
    const targetInches = (TARGET_PX / scale) / METERS_PER_INCH;
    if (targetInches >= 10 * 63360) {
        const perWorld = 1 / (63360 * METERS_PER_INCH);
        const spec = pickScaleBar(scale, perWorld, TARGET_PX)!;
        const d = decimalsFor((spec.worldLength / spec.segments) * perWorld);
        return {
            worldLength: spec.worldLength, pixelLength: spec.pixelLength, segments: spec.segments, unitTag: 'mi',
            values: spec.ticks.map((t) => trimZeros((t.value * perWorld).toFixed(d))),
        };
    }
    if (targetInches >= 12 * Math.SQRT2) {
        const spec = pickScaleBar(scale, fromWorldLength(1, 'imperial'), TARGET_PX)!;
        return {
            worldLength: spec.worldLength, pixelLength: spec.pixelLength, segments: spec.segments, unitTag: '',
            values: spec.ticks.map((t) => formatImperial(t.value, 16, t.value === 0)),
        };
    }
    if (targetInches >= INCH_LENGTHS[0] / Math.SQRT2) {
        const totalIn = INCH_LENGTHS.reduce((best, c) => Math.abs(Math.log(c / targetInches)) < Math.abs(Math.log(best / targetInches)) ? c : best);
        const segments = totalIn === 6 ? 3 : 4;
        const worldLength = totalIn * METERS_PER_INCH;
        const values: string[] = [];
        for (let i = 0; i <= segments; i++) {
            values.push(formatImperial((worldLength * i) / segments, 16, false));
        }
        return { worldLength, pixelLength: worldLength * scale, segments, unitTag: '', values };
    }
    if (targetInches < 0.001) {
        const perWorld = 1e6 / METERS_PER_INCH;
        const spec = pickScaleBar(scale, perWorld, TARGET_PX)!;
        const d = decimalsFor((spec.worldLength / spec.segments) * perWorld);
        return {
            worldLength: spec.worldLength, pixelLength: spec.pixelLength, segments: spec.segments, unitTag: 'µin',
            values: spec.ticks.map((t) => trimZeros((t.value * perWorld).toFixed(d))),
        };
    }
    const spec = pickScaleBar(scale, 1 / METERS_PER_INCH, TARGET_PX)!;
    const stepIn = spec.worldLength / spec.segments / METERS_PER_INCH;
    const d = decimalsFor(stepIn);
    return {
        worldLength: spec.worldLength, pixelLength: spec.pixelLength, segments: spec.segments, unitTag: '',
        values: spec.ticks.map((t) => `${trimZeros((t.value / METERS_PER_INCH).toFixed(d))}"`),
    };
}
function thin(values: string[], pixelLength: number, unitTag: string): ScaleBarTick[] {
    const n = values.length - 1;
    const width = (i: number) => (values[i].length + (i === n && unitTag ? unitTag.length + 1 : 0)) * CHAR_PX;
    const fits = (keep: number[]) => keep.every((i, k) => k === 0 || ((i - keep[k - 1]) / n) * pixelLength >= (width(i) + width(keep[k - 1])) / 2 + LABEL_GAP_PX);
    const all = values.map((_, i) => i);
    const alternate = all.filter((i) => (i % 2 === 0 && i !== n - 1) || i === n);
    const middle = n % 2 === 0 ? [0, n / 2, n] : [0, n];
    const keep = [all, alternate, middle, [0, n]].find(fits) ?? [0, n];
    const kept = new Set(keep);
    return values.map((v, i) => ({ fraction: i / n, label: kept.has(i) ? v : '' }));
}
export function scaleBarReading(pxPerWorld: number, system: ScaleBarDisplaySystem, documentUnit: ScaleBarMetricUnit): ScaleBarReading | null {
    if (!Number.isFinite(pxPerWorld) || pxPerWorld <= 0)
        return null;
    const base = system === 'imperial' ? imperial(pxPerWorld) : metric(pxPerWorld, documentUnit);
    return {
        worldLength: base.worldLength,
        pixelLength: base.pixelLength,
        segments: base.segments,
        unitTag: base.unitTag,
        ticks: thin(base.values, base.pixelLength, base.unitTag),
    };
}
export function scaleBarLetter(value: number, reading: Pick<ScaleBarReading, 'worldLength' | 'unitTag'>, units: UnitSystem): string {
    const { system } = scaleBarUnitsFor(units);
    if (system === 'metric') {
        const unit = SI.find((u) => u.tag === reading.unitTag) ?? SI[1];
        const v = value / unit.meters;
        return trimZeros(v.toFixed(decimalsFor(v)));
    }
    if (reading.unitTag === 'mi') {
        const v = value / (63360 * METERS_PER_INCH);
        return trimZeros(v.toFixed(decimalsFor(v)));
    }
    if (reading.unitTag === 'µin') {
        const v = (value * 1e6) / METERS_PER_INCH;
        return trimZeros(v.toFixed(decimalsFor(v)));
    }
    const totalIn = reading.worldLength / METERS_PER_INCH;
    if (totalIn >= 12 - SCALE_BAR_INCH_SLACK)
        return formatImperial(value, 16, value === 0);
    if (totalIn >= INCH_LENGTHS[0] - SCALE_BAR_INCH_SLACK)
        return formatImperial(value, 16, false);
    const v = value / METERS_PER_INCH;
    return `${trimZeros(v.toFixed(decimalsFor(v)))}"`;
}
export function scaleBarUnitsFor(units: UnitSystem): {
    system: ScaleBarDisplaySystem;
    documentUnit: ScaleBarMetricUnit;
} {
    switch (units) {
        case 'feet': return { system: 'imperial', documentUnit: 'm' };
        case 'millimeters': return { system: 'metric', documentUnit: 'mm' };
        case 'meters': return { system: 'metric', documentUnit: 'm' };
    }
}
export function scaleBarReadingFor(pxPerWorld: number, units: UnitSystem): ScaleBarReading | null {
    const { system, documentUnit } = scaleBarUnitsFor(units);
    return scaleBarReading(pxPerWorld, system, documentUnit);
}
