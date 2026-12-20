/**
 * A marched point contact: the march's nodes stand 1e-15 apart, so their
 * chord's direction is rounding. Reading the curve between them by a
 * Newton held square to that chord settled 1.5e-2 off (ABC 00068453: a
 * NURBS face touching a push's ruled cutter wall at its corner), the
 * piece was not point-like, and the imprint refused it as a curve with
 * no exact form. A span within the march's tolerance now reads as its
 * nearer end, and the point contact is no curve.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { faceFaceCurvesNow } from './FaceFaceIntersection';
import { POINT_CONTACT_68453 } from './FaceFaceIntersection.pointContact.testutil';

beforeAll(async () => { await loadDevelopedArcEvaluator(); });

describe('a marched point contact', () => {
    it('is no curve', () => {
        const a = new HalfEdgeMesh(); a.fromJSON(JSON.parse(JSON.stringify(POINT_CONTACT_68453.a)));
        const b = new HalfEdgeMesh(); b.fromJSON(JSON.parse(JSON.stringify(POINT_CONTACT_68453.b)));
        const res = faceFaceCurvesNow(a.faces.get('j4blal8x_3z2')!, b.faces.get('j4blal8x_8s6')!);
        expect(res.kind).toBe('intersection');
        if (res.kind !== 'intersection') return;
        // Before: one piece, at the contact point for 90% of its length, then 1.5e-2 off.
        expect(res.curves.map((c) => c.point(0).distanceTo(c.point(1)))).toEqual([]);
    });
});
