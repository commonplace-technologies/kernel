/**
 * The face-kind pair table (`FaceKindPairs.testutil.ts`) against the code:
 * each row's case is run through `faceFaceCurves`, every face of one side
 * against every face of the other, and the methods, curve forms, overlap
 * and certification must be the row's. A solver change that changes an
 * answer fails its row; the table is then corrected with it.
 *
 * Every returned curve is also checked to lie on both faces' surfaces
 * (projected back by the faces' own evaluators) so a row cannot pass on a
 * wrong curve of the right form.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { loadHostPatchImpl } from '../half-edge/HostPatchCore';
import { loadCurveIntersectionSolver } from './CurveIntersection';
import { faceFaceCurves, loadFaceIntersectionSolver, type FaceFaceCurve } from './FaceIntersection';
import { FORMS, ROWS, facesOf, implicitOf, type Answer, type Row } from './FaceKindPairs.testutil';

/** A curve point's largest distance from either analytic surface: 1e-9 of the shapes' size (about 4). */
const ON_SURFACE = 4e-9;

beforeAll(async () => {
    await Promise.all([loadDevelopedArcEvaluator(), loadCurveIntersectionSolver(), loadFaceIntersectionSolver(), loadHostPatchImpl()]);
}, 120_000);

function formOf(c: FaceFaceCurve): string {
    if (c.form.kind !== 'plane-section') return c.form.kind;
    const r = c.form.record;
    return r.kind === 'conic-rational-bezier' ? `plane-section:${r.kind}:${r.conic}` : `plane-section:${r.kind}`;
}

function run(row: Row): Answer & { curves: number } {
    const [A, B] = [facesOf(row.sides[0]), facesOf(row.sides[1])];
    const on = row.sides.map(implicitOf);
    const methods = new Set<string>(), forms = new Set<string>();
    let overlap = false, certified = true, curves = 0;
    for (const a of A) {
        for (const b of B) {
            const r = faceFaceCurves(a, b);
            if (r.kind !== 'intersection') throw new Error(`${row.a} × ${row.b}: ${r.kind === 'refused' ? r.reason : r.kind}`);
            if (r.curves.length > 0 || r.overlap) methods.add(r.method);
            overlap ||= !!r.overlap;
            certified &&= r.certified;
            for (const c of r.curves) {
                curves++;
                forms.add(formOf(c));
                for (let i = 0; i <= 16; i++) {
                    const P = c.point(i / 16);
                    for (const d of on) if (d) expect(d(P), `${label(row)}: a curve point off a surface`).toBeLessThan(ON_SURFACE);
                }
            }
        }
    }
    return { methods: [...methods].sort() as Answer['methods'], forms: [...forms].sort(), overlap, certified, curves };
}

const label = (r: Row) => `${r.a} × ${r.b}, ${r.position}`;

describe('the face-kind pair table', () => {
    it('has a general row for every pair of forms, and no row twice', () => {
        const seen = new Set<string>();
        for (const r of ROWS) {
            const k = label(r);
            expect(seen.has(k), k).toBe(false);
            seen.add(k);
        }
        for (let i = 0; i < FORMS.length; i++) {
            for (let j = i; j < FORMS.length; j++) expect(seen.has(`${FORMS[i]} × ${FORMS[j]}, general`), `${FORMS[i]} × ${FORMS[j]}`).toBe(true);
        }
    });

    it.each(ROWS.map((r) => [label(r), r] as const))('%s', (_, row) => {
        const got = run(row);
        expect(got.curves > 0 || got.overlap, 'the case meets').toBe(true);
        expect({ methods: got.methods, forms: got.forms, overlap: got.overlap, certified: got.certified }).toEqual({
            methods: [...row.answer.methods].sort(), forms: [...row.answer.forms].sort(), overlap: row.answer.overlap, certified: row.answer.certified,
        });
    }, 120_000);
});
