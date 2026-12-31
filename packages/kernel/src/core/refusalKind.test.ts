/**
 * Every refusal names which part of the call its reason lies in (API
 * style guide R4, R19): `kind` is one of a closed list and follows the
 * code, so a host that switches on it handles every refusal.
 */
import { describe, expect, it } from 'vitest';
import { REFUSAL_KINDS, refusalKind } from './kernelShapes';
import * as verbCodes from './verbs/verbCodes';
import { GENERAL_REFUSALS } from './verbs/VerbCore';
import { CivilRefusal } from './civil/refusal';

describe('refusal kinds', () => {
    it('reads each kind from the outside in', () => {
        expect(REFUSAL_KINDS).toEqual(['operands', 'reference', 'geometry', 'loading', 'internal', 'stopped']);
        expect(refusalKind('invalid-operands')).toBe('operands');
        expect(refusalKind('read-only-context')).toBe('operands');
        expect(refusalKind('unknown-kind')).toBe('operands');
        expect(refusalKind('unknown-face')).toBe('reference');
        expect(refusalKind('unknown-crease')).toBe('reference');
        expect(refusalKind('not-in-operand')).toBe('reference');
        expect(refusalKind('face-not-in-mesh')).toBe('reference');
        expect(refusalKind('same-operand')).toBe('reference');
        expect(refusalKind('degenerate-profile')).toBe('geometry');
        expect(refusalKind('unsupported-geometry')).toBe('geometry');
        expect(refusalKind('load-failed')).toBe('loading');
        expect(refusalKind('curve-evaluator-loading')).toBe('loading');
        expect(refusalKind('threw')).toBe('internal');
        expect(refusalKind('postcondition-refused')).toBe('internal');
    });

    it('gives every declared code a kind on the list', () => {
        const codes = new Set<string>(GENERAL_REFUSALS);
        for (const list of Object.values(verbCodes)) {
            if (Array.isArray(list)) for (const c of list) if (typeof c === 'string') codes.add(c);
        }
        expect(codes.size).toBeGreaterThan(100);
        for (const code of codes) expect(REFUSAL_KINDS).toContain(refusalKind(code));
    });

    it('carries the kind on a civil refusal', () => {
        expect(new CivilRefusal('bad-input', 'x').kind).toBe('operands');
        expect(new CivilRefusal('no-solution', 'x').kind).toBe('geometry');
    });
});
