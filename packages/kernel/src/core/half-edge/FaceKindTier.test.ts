import { describe, expect, it } from 'vitest';
import { FACE_KIND_TIER, documentHasTier2Faces, isTier1, isTier2, tierOf } from './FaceKindTier';

describe('ADR-038 face-kind tiers', () => {
    it('Tier 1 is Shelden\'s four developable types; Tier 2 the two grid imports', () => {
        const primary = Object.entries(FACE_KIND_TIER).filter(([, t]) => t === 'primary').map(([k]) => k);
        expect(primary).toEqual(expect.arrayContaining(['planar', 'ruled', 'developable-bezier', 'tangent-developable']));
        expect(isTier2({ kind: 'rational-bezier-bicubic-patch' })).toBe(true);
        expect(isTier2({ kind: 'nurbs-surface-bicubic' })).toBe(true);
    });

    it('a region of a surface takes the tier of the surface it lies on', () => {
        expect(isTier1({ kind: 'host-patch' })).toBe(true);
        expect(isTier1({ kind: 'trimmed-rail' })).toBe(true);
        expect(tierOf({ kind: 'trimmed-patch', patch: { kind: 'tangent-developable' } })).toBe('primary');
        expect(tierOf({ kind: 'trimmed-patch', patch: { kind: 'nurbs-surface-bicubic' } })).toBe('fallback');
    });

    it('an absent surface is planar, and an unknown kind is not one this build authors', () => {
        expect(tierOf(undefined)).toBe('primary');
        expect(tierOf({ kind: 'some-later-kind' })).toBe('fallback');
    });
});

describe('ADR-038: a document holding a Tier 2 face', () => {
    const doc = (surfaces: Array<object | undefined>) => ({
        definitions: [{ geometry: { faces: surfaces.map((surface) => (surface ? { surface } : {})) } }, { geometry: null }],
    });

    it('is found whether the face is whole or cut, and a document of Tier 1 faces is not', () => {
        expect(documentHasTier2Faces(doc([undefined, { kind: 'nurbs-surface-bicubic' }]))).toBe(true);
        expect(documentHasTier2Faces(doc([{ kind: 'trimmed-patch', patch: { kind: 'rational-bezier-bicubic-patch' } }]))).toBe(true);
        expect(documentHasTier2Faces(doc([undefined, { kind: 'ruled' }, { kind: 'trimmed-patch', patch: { kind: 'tangent-developable' } }]))).toBe(false);
    });
});
