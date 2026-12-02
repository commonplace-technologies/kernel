/**
 * A cut whose crossings with an edge of its face cannot be read says why
 * (ABC 00060961: a push's cut runs 2.2e-7 beside an imported Bézier edge
 * for its whole 3.6 mm, at a tolerance of 8.2e-8; the curve solver finds
 * no two resolutions that agree on its crossings with that edge). It was
 * reported as an edge still loading, and the user was told to try again.
 */
import { describe, expect, it } from 'vitest';
import { IMPRINT_SKIP_MESSAGES, unreadCrossingsSkip } from './Imprint';

describe('imprint: crossings with an edge that cannot be read', () => {
    it('a curve beside the edge is reported as running beside it, not as loading', () => {
        expect(unreadCrossingsSkip('unresolved-topology')).toBe('runs-beside-edge');
        expect(IMPRINT_SKIP_MESSAGES['runs-beside-edge']).not.toMatch(/loading|try again/i);
    });

    it('an evaluator still loading, or an unreadable host, stays edge-unreadable', () => {
        expect(unreadCrossingsSkip('evaluator-not-loaded')).toBe('edge-unreadable');
        expect(unreadCrossingsSkip('host-unresolved')).toBe('edge-unreadable');
        expect(unreadCrossingsSkip('unsupported-kind')).toBe('edge-unreadable');
    });
});
