/**
 * Checks against the buildingSMART IFC4.x-IF Alignment-atomic-testset
 * (generated geometry) and IfcOpenShell 0.9 (its mapping of design
 * parameters to curve segments, and its evaluation of them). The files
 * have no license, so the fixtures are made locally
 * (scripts/civil/oracle-horizontal.py) into CIVIL_FIXTURES and never committed; without
 * them this suite is skipped.
 *
 * Known fault in the testset: every CUBIC file's generated geometry is a
 * straight line (CoefficientsY all zero), so cubics are checked against
 * IfcOpenShell's mapping only.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { alignmentFromDesign, horizontalCurveSegments, makeSegment, type CurveSegmentSpec, type HorizontalSegment } from './index.testutil';

const DIR = process.env.CIVIL_FIXTURES ?? '';
const files = existsSync(DIR) ? readdirSync(DIR).filter((f) => f.startsWith('GENERATED__HorizontalAlignment_')) : [];

type IosRow = [number, number, number, number];
interface CantDesign { railHeadDistance: number; segments: { startCantLeft: number; endCantLeft: number | null; startCantRight: number; endCantRight: number | null }[] }
interface Fixture {
    name: string;
    design: HorizontalSegment[];
    curveSegments: (CurveSegmentSpec & { ios: IosRow[] | null })[];
    polyline: [number, number][] | null;
    cant: CantDesign | null;
    iosMapped: ((CurveSegmentSpec & { ios: IosRow[] | null }) | { error: string })[];
}

const dist = (a: readonly number[], b: readonly number[]) => Math.sqrt((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2);

/** Every number in `a` against `b`, relative; null and undefined alike. */
function sameNumbers(a: unknown, b: unknown, path = '', tol = 1e-9): string | null {
    if ((a === null || a === undefined) && (b === null || b === undefined)) return null;
    if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) <= tol * Math.max(1, Math.abs(b)) ? null : `${path}: ${a} vs ${b}`;
    if (Array.isArray(a) && Array.isArray(b)) {
        for (let i = 0; i < Math.max(a.length, b.length); i++) { const e = sameNumbers(a[i], b[i], `${path}[${i}]`, tol); if (e) return e; }
        return null;
    }
    if (a && b && typeof a === 'object' && typeof b === 'object') {
        for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
            if (k === 'ios') continue;
            const e = sameNumbers((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], `${path}.${k}`, tol);
            if (e) return e;
        }
        return null;
    }
    return a === b ? null : `${path}: ${String(a)} vs ${String(b)}`;
}

describe.skipIf(!files.length)('bSI alignment atomic testset, horizontal', () => {
    const rows: string[] = [];
    for (const file of files) {
        const fx = JSON.parse(readFileSync(join(DIR, file), 'utf8')) as Fixture;
        const cubic = fx.design.some((d) => d.kind === 'CUBIC');
        it(fx.name, () => {
            const cantAngles = (i: number) => {
                const c = fx.cant?.segments[i];
                if (!fx.cant || !c) return undefined;
                const r = fx.cant.railHeadDistance;
                return { start: (c.startCantRight - c.startCantLeft) / r, end: ((c.endCantRight ?? 0) - (c.endCantLeft ?? 0)) / r };
            };
            const a = alignmentFromDesign({ horizontal: fx.design, vienneseCant: cantAngles });
            const closing = fx.curveSegments[fx.curveSegments.length - 1];
            // Design path against the testset's own end point and polyline.
            const endErr = cubic ? 0 : dist(a.at(a.length).point, closing.placement.location);
            let polyErr = 0;
            if (fx.polyline && !cubic) for (const p of fx.polyline) { const h = a.locate(p)[0]; polyErr = Math.max(polyErr, h.beyond ? dist(h.foot, p) : Math.abs(h.offset)); }
            // Geometry path: the file's own curve segments against the design path (and IfcOpenShell where it reads lengths).
            let geomErr = 0, iosErr = 0, from = 0;
            for (const cs of fx.curveSegments) {
                const seg = makeSegment(cs);
                if (!cubic) for (let k = 0; k <= 10; k++) { const d = (seg.length * k) / 10; geomErr = Math.max(geomErr, dist(seg.at(d).point, a.at(Math.min(from + d, a.length)).point)); }
                const usesParameter = 'parameter' in cs.segmentLength || ('parameter' in cs.segmentStart && cs.segmentStart.parameter !== 0);
                if (cs.ios && !usesParameter) for (const [u, x, y] of cs.ios) iosErr = Math.max(iosErr, dist(seg.at(u).point, [x, y]));
                from += seg.length;
            }
            // IfcOpenShell's mapping of the design: the same curve segments, and its evaluation of them.
            const mine = fx.design.filter((d) => d.length > 0).flatMap((d, i) => horizontalCurveSegments(d, i, cantAngles(i)));
            const theirs = fx.iosMapped.filter((m): m is CurveSegmentSpec & { ios: IosRow[] | null } => !('error' in m));
            const withPosition = (m: CurveSegmentSpec) => ({ ...m, parentCurve: m.parentCurve.kind === 'line' ? m.parentCurve : { position: { location: [0, 0], direction: 0 }, ...m.parentCurve } });
            // IfcOpenShell 0.9 places a Helmert curve's second half from its own
            // integration of the first, whose heading is off by about 3e-4 rad
            // (1.5 cm at the end of 100 m; the testset's points agree with ours
            // to 1e-13), so for Helmert curves only the parents are compared.
            const helmert = fx.design.some((d) => d.kind === 'HELMERTCURVE');
            const strip = (m: CurveSegmentSpec) => (helmert ? { ...withPosition(m), placement: undefined, parentCurve: { ...m.parentCurve, position: undefined } } : withPosition(m));
            const mapDiff = sameNumbers(mine.map(strip), theirs.map(strip), '', helmert ? 1e-6 : 1e-9);
            let mapEvalErr = 0;
            from = 0;
            for (const m of helmert ? theirs.slice(0, 1) : theirs) {
                const len = Math.abs('length' in m.segmentLength ? m.segmentLength.length : m.segmentLength.parameter);
                for (const [u, x, y] of m.ios ?? []) mapEvalErr = Math.max(mapEvalErr, dist(a.at(Math.min(from + u, a.length)).point, [x, y]));
                from += len;
            }
            rows.push(`${fx.name.replace('GENERATED__HorizontalAlignment_', '').padEnd(40)} end ${endErr.toExponential(1)} poly ${polyErr.toExponential(1)} geom ${geomErr.toExponential(1)} ios ${iosErr.toExponential(1)} iosMap ${mapEvalErr.toExponential(1)} ${mapDiff ?? ''}`);
            expect(a.gaps).toEqual([]);
            expect(endErr).toBeLessThan(1e-8);
            expect(polyErr).toBeLessThan(1e-8);
            // The testset writes spiral terms to 15 digits: a few nanometers over 100 m.
            expect(geomErr).toBeLessThan(1e-8);
            // IfcOpenShell integrates spirals to about 1e-6 m over 100 m.
            expect(iosErr).toBeLessThan(1e-6);
            expect(mapEvalErr).toBeLessThan(2e-6);
            expect(mapDiff).toBeNull();
        });
    }
    afterAll(() => { if (process.env.CIVIL_REPORT) writeFileSync(process.env.CIVIL_REPORT, rows.sort().join('\n') + '\n'); });
});
