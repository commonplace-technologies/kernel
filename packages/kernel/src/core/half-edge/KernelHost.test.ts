import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Vector3 } from '../math/linear';
import { KERNEL_VALUE_TYPES, type IsPlainData } from './KernelHost';
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';

// ADR-037 Phase 1: the lint reads the boundary from a JSON file and the
// kernel states it as types; the two must say the same thing.
describe('KernelHost — the boundary the lint enforces', () => {
    const boundary = JSON.parse(
        readFileSync(resolve(__dirname, '../../../../../eslint-rules/kernel-boundary.json'), 'utf8'),
    ) as { valueTypes: string[]; forbiddenPackages: string[]; forbiddenAppDirs: string[] };

    it('names the same value types as the lint', () => {
        expect([...boundary.valueTypes].sort()).toEqual([...KERNEL_VALUE_TYPES].sort());
    });

    it('forbids three: the value types are the kernel\'s own (ADR-132 §4)', () => {
        expect(boundary.forbiddenPackages).toContain('three');
    });

    it('forbids the scene graph, the place the kernel last crossed the boundary', () => {
        expect(boundary.forbiddenAppDirs).toContain('scene');
    });
});

// What a verb may return (kernel verbs' PlainValue). Checked by the
// compiler: each line fails to type-check if the check says otherwise.
interface IdsAndPoint { faceIds: string[]; at: Vector3; counts?: { made: number } }
const plainCases: [IsPlainData<IdsAndPoint>, IsPlainData<undefined>, IsPlainData<readonly [number, number, number]>] = [true, true, true];
const notPlainCases: [
    IsPlainData<{ face: Face }>,
    IsPlainData<HalfEdge[]>,
    IsPlainData<HalfEdgeMesh>,
    IsPlainData<{ ids: Set<string> }>,
    IsPlainData<{ undo: () => void }>,
] = [false, false, false, false, false];

describe('IsPlainData', () => {
    it('is a compile-time check (the cases above type-check)', () => {
        expect(plainCases.every(Boolean)).toBe(true);
        expect(notPlainCases.some(Boolean)).toBe(false);
    });
});
