import { describe, expect, it } from 'vitest';
import type { FaceSurface } from './FaceSurface';
import { FACE_KIND_CARRIER } from './FaceCarrier';
import { gridOfSurface, isGridKind, isNurbsCarrierSurface, isNurbsGridKind } from './GridCarrier';

describe('grid carriers (plan 202 K5)', () => {
    it('agrees with the face carrier table on every face kind', () => {
        for (const kind of Object.keys(FACE_KIND_CARRIER)) {
            const row = FACE_KIND_CARRIER[kind as keyof typeof FACE_KIND_CARRIER];
            // A face kind is a NURBS grid kind exactly when its carrier is `nurbs`.
            expect(isNurbsGridKind(kind)).toBe(row.carrier === 'nurbs');
            expect(isGridKind(kind)).toBe(row.carrier === 'nurbs' || kind === 'tangent-developable');
        }
        // `nurbs-surface` is a grid kind on the nurbs carrier, today only inside a trimmed patch.
        expect(isNurbsGridKind('nurbs-surface')).toBe(true);
    });

    it('reads the grid of a bare grid face and of a trimmed patch the same way', () => {
        const patch = { kind: 'nurbs-surface' } as unknown as Extract<FaceSurface, { kind: 'trimmed-patch' }>['patch'];
        const trimmed = { kind: 'trimmed-patch', patch } as unknown as FaceSurface;
        expect(gridOfSurface(trimmed)).toBe(patch);
        expect(isNurbsCarrierSurface(trimmed)).toBe(true);
        const bare = { kind: 'rational-bezier-bicubic-patch' } as unknown as FaceSurface;
        expect(gridOfSurface(bare)).toBe(bare);
        expect(isNurbsCarrierSurface(bare)).toBe(true);
        const td = { kind: 'tangent-developable' } as unknown as FaceSurface;
        expect(gridOfSurface(td)).toBe(td);
        expect(isNurbsCarrierSurface(td)).toBe(false);
        expect(gridOfSurface({ kind: 'planar' } as FaceSurface)).toBeNull();
        expect(gridOfSurface({ kind: 'ruled' } as unknown as FaceSurface)).toBeNull();
    });
});
