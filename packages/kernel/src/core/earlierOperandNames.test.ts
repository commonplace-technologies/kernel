/**
 * Operands renamed before 0.2.0 are read under the new names only; the
 * earlier names were removed in 0.2.0 and are refused as operands the
 * verb does not take.
 */
import { describe, expect, it } from 'vitest';
import { operandFault } from './kernelOperands';
import type { KernelVerbName } from './kernelCanRun';

const P = (x: number): [number, number, number] => [x, 0, 0];
const IDENTITY = { elements: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] };
const DIRECTRIX = [P(0), P(1), [2, 1, 0], [3, 1, 1]];

const CASES: readonly [KernelVerbName, Record<string, unknown>, Record<string, unknown>, Record<string, unknown>][] = [
    ['erase', {}, { entityIds: ['a'] }, { ids: ['a'] }],
    ['merge', {}, { entityIds: ['a'] }, { ids: ['a'] }],
    ['transformEntities', { matrix: IDENTITY }, { entityIds: ['a'] }, { ids: ['a'] }],
    ['imprint', {}, { firstFaceId: 'a', secondFaceId: 'b' }, { faceA: 'a', faceB: 'b' }],
    ['skin', {}, { firstRailEdgeId: 'a', secondRailEdgeId: 'b' }, { railAId: 'a', railBId: 'b' }],
    ['develop', { kind: 'tangent', directrix: DIRECTRIX }, { farDistance: 1, nearDistance: 0.2 }, { sMax: 1, sMin: 0.2 }],
];

describe('operands renamed before 0.2.0', () => {
    it.each(CASES)('%s reads the new names', (verb, rest, now) => {
        expect(operandFault(verb, { ...rest, ...now })).toBeNull();
    });
    it.each(CASES)('%s refuses the earlier names', (verb, rest, _now, earlier) => {
        expect(operandFault(verb, { ...rest, ...earlier })).not.toBeNull();
    });
});
