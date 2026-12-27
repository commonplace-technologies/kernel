/**
 * `continueLooseEnds`: a cut that stops in the middle of the face it is laid
 * on, because the curve that goes on from it is too short for the marching
 * method's seeds.
 *
 * The fixture (gzipped, base64, `meshToJSON`) holds the faces of two pushes,
 * as open sheets: `corner` (ABC-0007 00075934), one wall of the cutter
 * clipping the corner of a freeform face between two flat ones, 4 um across;
 * `rim` (ABC-0007 00077087), a wall that stands on an edge of a freeform face
 * and crosses the face beside that edge, 45 um from the flat face's edge to
 * the wall's own.
 */
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { beforeAll, describe, expect, it } from 'vitest';
import { loadKernel } from '../kernelLoad';
import type { Vector3 } from '../math/linear';
import { faceFaceCurves } from '../math/FaceIntersection';
import { toleranceContext } from '../ToleranceContext';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { meshFromJSON } from './HalfEdgeMeshIO';
import { clipToFacesOf, imprintCurveOfFaceCurve, onImprintEdgeInterior, type ImprintCurve } from './Imprint';
import { continueLooseEnds } from './ImprintLooseEnds';

interface Sheets { a: HalfEdgeMesh; b: HalfEdgeMesh; linear: number; face(end: string): Face }
let sheets: Record<'corner' | 'rim', Sheets>;

beforeAll(async () => {
    await loadKernel();
    const packed = readFileSync(new URL('./ImprintLooseEnds.fixture.b64', import.meta.url), 'utf-8');
    const d = JSON.parse(gunzipSync(Buffer.from(packed, 'base64')).toString('utf-8'));
    const read = (k: string): Sheets => {
        const a = new HalfEdgeMesh(), b = new HalfEdgeMesh();
        meshFromJSON(a, d[k].a);
        meshFromJSON(b, d[k].b);
        return { a, b, linear: d[k].linear, face: (end) => (a.faces.get(d[k].ids[end]) ?? b.faces.get(d[k].ids[end]))! };
    };
    sheets = { corner: read('corner'), rim: read('rim') };
}, 120_000);

/** The cuts of `wall` with the flat faces `flats`, as the imprint lays them, and what continues them on `next`. */
function follow({ a, b, linear, face }: Sheets, wall: string, flats: readonly string[], next: string) {
    return toleranceContext.withLinear(linear, () => {
        const faces = new Map([...a.faces, ...b.faces]), w = face(wall), n = face(next);
        const onA = new Map<Face, ImprintCurve[]>(), onB = new Map<Face, ImprintCurve[]>([[w, []]]);
        const curves = (f: Face): ImprintCurve[] => {
            const r = faceFaceCurves(f, w, { faces });
            if (r.kind !== 'intersection') throw new Error(r.kind);
            return r.curves.flatMap((c) => clipToFacesOf(a, imprintCurveOfFaceCurve(c, f, w, faces)!, [{ mesh: a, face: f }, { mesh: b, face: w }]));
        };
        for (const f of flats.map(face)) { onA.set(f, curves(f)); onB.get(w)!.push(...onA.get(f)!); }
        const seeded = curves(n), laid = [...continueLooseEnds(a, b, onA, onB, faces, linear)];
        expect(onA.get(n)).toEqual(laid);
        for (const c of laid) expect(onB.get(w)).toContain(c);
        return { seeded, laid, flat: flats.map((f) => onA.get(face(f))!), wall: w, linear };
    });
}

const size = (c: ImprintCurve): number => c.start.distanceTo(c.end);
const meet = (c: ImprintCurve, d: ImprintCurve): number => Math.min(...[c.start, c.end].flatMap((p) => [d.start, d.end].map((q) => p.distanceTo(q))));

describe('continueLooseEnds', () => {
    it('joins two cuts that end on a freeform face by the curve across its corner', () => {
        const { seeded, laid, flat, linear } = follow(sheets.corner, 'c6fy', ['c60b', 'c69b'], 'c6c7');
        expect(seeded).toEqual([]);
        expect(laid).toHaveLength(1);
        expect(laid[0].curve.type).toBe('patch-intersection');
        expect(size(laid[0])).toBeLessThan(2e-5);
        for (const cuts of flat) expect(Math.min(...cuts.map((c) => meet(c, laid[0])))).toBeLessThan(linear);
    });

    it('follows a cut to the edge the wall stands on', () => {
        const { laid, flat, wall, linear } = follow(sheets.rim, 'c852', ['c7r8'], 'c81u');
        expect(laid.map((c) => c.curve.type)).toEqual(['patch-intersection', 'line']);
        expect(Math.min(...flat[0].map((c) => meet(c, laid[0])))).toBeLessThan(linear);
        expect(meet(laid[0], laid[1])).toBeLessThan(linear);
        // The straight last hair is a small part of the cut, and ends on the wall's edge.
        expect(size(laid[1])).toBeLessThan(size(laid[0]) / 4);
        const { b } = sheets.rim, rim = b.getFaceHalfEdges(wall).filter((h) => h.curve.type === 'rational-bezier-cubic');
        const onRim = (p: Vector3) => rim.some((h) => onImprintEdgeInterior(b, h, p, linear));
        expect([laid[1].start, laid[1].end].filter(onRim)).toHaveLength(1);
        expect([laid[0].start, laid[0].end].filter(onRim)).toHaveLength(0);
    });

    it('lays nothing where every cut already goes on', () => {
        const { a, b, linear, face } = sheets.corner;
        toleranceContext.withLinear(linear, () => {
            const { laid } = follow(sheets.corner, 'c6fy', ['c60b', 'c69b'], 'c6c7');
            const w = face('c6fy'), faces = new Map([...a.faces, ...b.faces]);
            const onA = new Map([[face('c6c7'), [...laid]]]), onB = new Map([[w, [...laid, ...laid.map((c) => ({ ...c }))]]]);
            expect(continueLooseEnds(a, b, onA, onB, faces, linear).size).toBe(0);
        });
    });
});
