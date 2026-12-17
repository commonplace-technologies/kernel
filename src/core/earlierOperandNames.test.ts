/**
 * Operands renamed before 0.2.0 are read under either name, and refused
 * when given under both (the earlier one is then an operand the verb
 * does not take).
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
    ['develop', { directrix: DIRECTRIX }, { farDistance: 1, nearDistance: 0.2 }, { sMax: 1, sMin: 0.2 }],
];

describe('operands renamed before 0.2.0', () => {
    it.each(CASES)('%s reads the new names', (verb, rest, now) => {
        expect(operandFault(verb, { ...rest, ...now })).toBeNull();
    });
    it.each(CASES)('%s still reads the earlier names', (verb, rest, _now, earlier) => {
        expect(operandFault(verb, { ...rest, ...earlier })).toBeNull();
    });
    it.each(CASES)('%s refuses both at once', (verb, rest, now, earlier) => {
        expect(operandFault(verb, { ...rest, ...now, ...earlier })?.said.key).toBe('invalid-operands#extra');
    });
});
