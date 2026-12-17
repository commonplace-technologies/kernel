/**
 * A difference or intersection on an operand of many crossing shells,
 * cut shell by shell when uniting them fails (`OperandRepair.ts`;
 * Thingi10K 1017019: 78 rails and blocks, whose union opens a sliver
 * where rail tops cross 0.02° apart), and an empty result two retries
 * agree on taken over the first run's open soup (a rail inside the
 * cutter).
 *
 * The engine runs are stubbed to fail where the real ones fail on that
 * part (any run on two shells or more, every union), so the repair's own
 * steps are what is tested; each single-shell run is the real engine.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { findSolidShells } from '../half-edge/DisjointShells';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { meshDifference, meshIntersection } from './MeshBoolean';
import { bspWithOperandRepair, type BspRun } from './OperandRepair';
import { emptyRefitReport } from './RefitReportStart';

const v = (x: number, y: number, z: number) => new Vector3(x, y, z);
const boxes = (...bs: [Vector3, Vector3][]) => {
    const m = new HalfEdgeMesh();
    for (const [min, max] of bs) addCuboidShell(m, { min, max });
    return m;
};
const shells = (m: HalfEdgeMesh) => findSolidShells(m).solids.length;
const open = { ok: false as const, reason: 'numerical-failure' as const, detail: 'open' };

/** The real engine on one shell each; a numerical failure on more, and on every union. */
const run: BspRun = (p, q, op) => {
    if (op === 'union' || shells(p) > 1 || shells(q) > 1) return open;
    return op === 'difference' ? meshDifference(p, q) : meshIntersection(p, q);
};

// Two bars crossing, and a block the cutter does not reach.
const crossing = () => boxes([v(0, 0, 0), v(10, 1, 1)], [v(4, -4, 0.5), v(5, 5, 1.5)], [v(20, 0, 0), v(21, 1, 1)]);
const cutter = () => boxes([v(3, -5, -1), v(6, 6, 0.75)]);

describe('a cut on crossing shells the unions cannot unite', () => {
    it('a difference is the union of each shell\'s own: every shell cut, the one out of reach kept', () => {
        const r = bspWithOperandRepair(crossing(), cutter(), 'difference', run);
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
        // The bar along x loses 3 × 1 × 0.75 and stays one shell; the bar along y loses 1 × 9 × 0.25; the block is whole.
        expect(shells(r.mesh)).toBe(3);
        expect(computeSignedVolume(r.mesh)).toBeCloseTo((10 - 2.25) + (9 - 2.25) + 1, 9);
    });

    it('the re-fit report holds what every shell\'s run left faceted, not the last run\'s alone', () => {
        // Each run overwrites the report, as the engine does; the first shell cut leaves 3 facets, the second none.
        const report = emptyRefitReport();
        let cuts = 0;
        const reporting: BspRun = (p, q, op, asked, band, reversed) => {
            const r = run(p, q, op, asked, band, reversed);
            if (r.ok) {
                const left = cuts++ === 0 ? 3 : 0;
                Object.assign(report, { ...emptyRefitReport(), curvedFacetCount: left, stillFacetedCount: left, bailed: left ? [{ source: 'A|wall', reason: 'region-covers-every-ruling' }] : [] });
            }
            return r;
        };
        const r = bspWithOperandRepair(crossing(), cutter(), 'difference', reporting, report);
        expect(r.ok).toBe(true);
        expect(cuts).toBe(2);
        expect(report.stillFacetedCount).toBe(3);
        expect(report.bailed).toEqual([{ source: 'A|wall', reason: 'region-covers-every-ruling' }]);
    });

    it('an intersection drops the shell out of reach', () => {
        const r = bspWithOperandRepair(crossing(), cutter(), 'intersection', run);
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(shells(r.mesh)).toBe(2);
        expect(computeSignedVolume(r.mesh)).toBeCloseTo(2.25 + 2.25, 9);
    });

    it('a shell wholly inside the cutter is dropped from a difference', () => {
        const host = boxes([v(0, 0, 0), v(10, 1, 1)], [v(4, 0.25, 0.25), v(4.5, 0.75, 0.5)]);
        const r = bspWithOperandRepair(host, boxes([v(3, -1, -1), v(6, 2, 2)]), 'difference', run);
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(shells(r.mesh)).toBe(2);
        expect(computeSignedVolume(r.mesh)).toBeCloseTo(10 - 3, 9);
    });

    it('a union is not cut shell by shell', () => {
        const r = bspWithOperandRepair(crossing(), cutter(), 'union', run);
        expect(r).toEqual(open);
    });

    it('any shell that fails alone leaves the first refusal', () => {
        const failing: BspRun = (p, q, op, asked, band, reversed) => (computeSignedVolume(p) === 9 ? open : run(p, q, op, asked, band, reversed));
        expect(bspWithOperandRepair(crossing(), cutter(), 'difference', failing)).toEqual(open);
    });
});

describe('a numerical failure both retries read as empty', () => {
    const a = () => boxes([v(1, 1, 1), v(2, 2, 2)]);
    const b = () => boxes([v(0, 0, 0), v(3, 3, 3)]);
    const empty = { ok: false as const, reason: 'empty-result' as const, detail: 'nothing' };

    it('is empty when the approximation band and the reversed trees agree', () => {
        // A rail inside the cutter (Thingi10K 1017019): the first tree reads one sliver of the cutter's face inside it.
        const stub: BspRun = (_p, _q, _op, _asked, band, reversed) => (band || reversed ? empty : open);
        expect(bspWithOperandRepair(a(), b(), 'difference', stub)).toEqual(empty);
    });

    it('keeps the first refusal when only one retry is empty', () => {
        const stub: BspRun = (_p, _q, _op, _asked, band) => (band ? empty : open);
        expect(bspWithOperandRepair(a(), b(), 'difference', stub)).toEqual(open);
    });
});
