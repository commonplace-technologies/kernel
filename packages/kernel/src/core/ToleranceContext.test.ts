import { describe, it, expect } from 'vitest';
import { Vector3 } from './math/linear';
import {
  ToleranceContext,
  DEFAULT_TOLERANCES,
  SCALE_RELATIVE_TOLERANCES,
  toleranceContext,
} from './ToleranceContext';
import type { ToleranceConfig } from './ToleranceContext';
import { describeToleranceModel } from './ToleranceModel';
import { TOLERANCES, TOLERANCE_DIMENSIONS } from './math/KernelTolerances';
import * as ScaleRelative from './math/ScaleRelativeTolerance';
import { VERB_MIN_EXTENT_LINEAR, VERB_ZERO_LENGTH_LINEAR } from './math/tolerances/other';
import { FILLET_MIN_RADIUS_LINEAR } from './math/tolerances/halfEdge';
import { OFFSET_MIN_DISTANCE_LINEAR, RESIZE_NOOP_LINEAR, SECTION_MIN_GAP_LINEAR } from './math/tolerances/scene';

describe('ToleranceContext', () => {
  describe('DEFAULT_TOLERANCES', () => {
    it('has expected default values', () => {
      expect(DEFAULT_TOLERANCES.linearTolerance).toBe(1e-6);
      expect(DEFAULT_TOLERANCES.angularTolerance).toBe(1e-4);
      expect(DEFAULT_TOLERANCES.vertexAperture).toBe(20);
      expect(DEFAULT_TOLERANCES.edgeAperture).toBe(20);
      expect(DEFAULT_TOLERANCES.intersectionAperture).toBe(15);
    });
  });

  describe('constructor and getters', () => {
    it('uses defaults when no config provided', () => {
      const ctx = new ToleranceContext();
      expect(ctx.linear).toBe(1e-6);
      expect(ctx.angular).toBe(1e-4);
      expect(ctx.vertexApertureSq).toBe(400);
      expect(ctx.edgeApertureSq).toBe(400);
      expect(ctx.intersectionApertureSq).toBe(225);
    });

    it('allows partial config overrides', () => {
      const ctx = new ToleranceContext({ linearTolerance: 0.01, vertexAperture: 10 });
      expect(ctx.linear).toBe(0.01);
      expect(ctx.vertexApertureSq).toBe(100);
      // Other defaults preserved
      expect(ctx.angular).toBe(1e-4);
      expect(ctx.edgeApertureSq).toBe(400);
    });
  });

  describe('arePointsEqual', () => {
    it('returns true for coincident points', () => {
      const ctx = new ToleranceContext();
      const a = new Vector3(1, 2, 3);
      const b = new Vector3(1, 2, 3);
      expect(ctx.arePointsEqual(a, b)).toBe(true);
    });

    it('returns true for points within linear tolerance', () => {
      const ctx = new ToleranceContext({ linearTolerance: 0.01 });
      const a = new Vector3(0, 0, 0);
      const b = new Vector3(0.005, 0, 0);
      expect(ctx.arePointsEqual(a, b)).toBe(true);
    });

    it('returns false for points outside linear tolerance', () => {
      const ctx = new ToleranceContext({ linearTolerance: 0.01 });
      const a = new Vector3(0, 0, 0);
      const b = new Vector3(0.02, 0, 0);
      expect(ctx.arePointsEqual(a, b)).toBe(false);
    });
  });

  describe('isAngleZero', () => {
    it('returns true for zero angle', () => {
      const ctx = new ToleranceContext();
      expect(ctx.isAngleZero(0)).toBe(true);
    });

    it('returns true for angle within angular tolerance', () => {
      const ctx = new ToleranceContext({ angularTolerance: 0.01 });
      expect(ctx.isAngleZero(0.005)).toBe(true);
      expect(ctx.isAngleZero(-0.005)).toBe(true);
    });

    it('returns false for angle outside angular tolerance', () => {
      const ctx = new ToleranceContext({ angularTolerance: 0.01 });
      expect(ctx.isAngleZero(0.02)).toBe(false);
      expect(ctx.isAngleZero(-0.02)).toBe(false);
    });
  });

  describe('update', () => {
    it('changes behavior at runtime', () => {
      const ctx = new ToleranceContext({ linearTolerance: 0.01 });
      const a = new Vector3(0, 0, 0);
      const b = new Vector3(0.005, 0, 0);

      // Within initial tolerance
      expect(ctx.arePointsEqual(a, b)).toBe(true);

      // Tighten tolerance
      ctx.update({ linearTolerance: 0.001 });
      expect(ctx.arePointsEqual(a, b)).toBe(false);
      expect(ctx.linear).toBe(0.001);
    });

    it('preserves unmodified fields', () => {
      const ctx = new ToleranceContext();
      ctx.update({ vertexAperture: 30 });

      expect(ctx.vertexApertureSq).toBe(900);
      // Other values unchanged
      expect(ctx.linear).toBe(1e-6);
      expect(ctx.angular).toBe(1e-4);
      expect(ctx.edgeApertureSq).toBe(400);
    });
  });

  describe('linearTimes (plan 041 P3 class 7 D1)', () => {
    it('is the multiple of linear, and each minimum keeps its old value at the default linear (the section gap is 1e-4 by ruling)', () => {
      const ctx = new ToleranceContext();
      expect(ctx.linearTimes(VERB_ZERO_LENGTH_LINEAR)).toBe(1e-9);
      expect(ctx.linearTimes(VERB_MIN_EXTENT_LINEAR)).toBe(1e-6);
      expect(ctx.linearTimes(FILLET_MIN_RADIUS_LINEAR)).toBe(1e-6);
      expect(ctx.linearTimes(OFFSET_MIN_DISTANCE_LINEAR)).toBe(1e-6);
      expect(ctx.linearTimes(RESIZE_NOOP_LINEAR)).toBe(1e-6);
      expect(ctx.linearTimes(SECTION_MIN_GAP_LINEAR)).toBeCloseTo(1e-4, 18);
      ctx.update({ linearTolerance: 1e-3 });
      expect(ctx.linearTimes(VERB_ZERO_LENGTH_LINEAR)).toBeCloseTo(1e-6, 18);
    });
  });

  describe('singleton instance', () => {
    it('exports a usable singleton', () => {
      expect(toleranceContext).toBeInstanceOf(ToleranceContext);
      expect(toleranceContext.linear).toBe(1e-6);
    });
  });

  describe('one stated source (ADR-041 amendment 2026-10-19)', () => {
    it('hands out the kernel table and its dimensions as the same objects', () => {
      const ctx = new ToleranceContext();
      expect(ctx.kernel).toBe(TOLERANCES);
      expect(ctx.kernelDimensions).toBe(TOLERANCE_DIMENSIONS);
      expect(ctx.scaleRelative).toBe(SCALE_RELATIVE_TOLERANCES);
      expect(Object.isFrozen(SCALE_RELATIVE_TOLERANCES)).toBe(true);
    });

    it('re-exports every *_REL ratio of ScaleRelativeTolerance bit-identically', () => {
      const ratios = Object.entries(ScaleRelative).filter(
        ([name, v]) => name.endsWith('_REL') && typeof v === 'number',
      );
      expect(new Set(Object.keys(SCALE_RELATIVE_TOLERANCES))).toEqual(
        new Set(ratios.map(([name]) => name)),
      );
      for (const [name, v] of ratios) {
        expect(
          Object.is(SCALE_RELATIVE_TOLERANCES[name as keyof typeof SCALE_RELATIVE_TOLERANCES], v),
          name,
        ).toBe(true);
      }
    });

    it('describeToleranceModel() lists every ToleranceConfig field with its current value', () => {
      // A Record over the config's keys: a field added to ToleranceConfig
      // without a line here fails to compile.
      const fields: Record<keyof ToleranceConfig, true> = {
        linearTolerance: true,
        angularTolerance: true,
        vertexAperture: true,
        edgeAperture: true,
        intersectionAperture: true,
      };
      const ctx = new ToleranceContext({ linearTolerance: 3e-5, edgeAperture: 7 });
      const user = describeToleranceModel(ctx).filter(e => e.layer === 'user');
      expect(user.map(e => e.key).sort()).toEqual(Object.keys(fields).sort());
      const config = { ...DEFAULT_TOLERANCES, linearTolerance: 3e-5, edgeAperture: 7 };
      for (const e of user) {
        expect(Object.is(e.value, config[e.key as keyof ToleranceConfig]), e.key).toBe(true);
      }
      expect(user.find(e => e.key === 'linearTolerance')?.dimension).toBe('length');
      expect(user.find(e => e.key === 'angularTolerance')?.dimension).toBe('angle');
    });

    it('describeToleranceModel() lists every TOLERANCES key, bit-identical, with its D1 dimension', () => {
      const kernel = describeToleranceModel().filter(e => e.layer === 'kernel');
      expect(kernel.map(e => e.key)).toEqual(Object.keys(TOLERANCES));
      for (const e of kernel) {
        const key = e.key as keyof typeof TOLERANCES;
        expect(Object.is(e.value, TOLERANCES[key]), e.key).toBe(true);
        expect(e.dimension, e.key).toBe(TOLERANCE_DIMENSIONS[key]);
        expect(e.doc.length, e.key).toBeGreaterThan(0);
      }
    });

    it('describeToleranceModel() lists every scale-relative ratio, bit-identical', () => {
      const rel = describeToleranceModel().filter(e => e.layer === 'scale-relative');
      expect(rel.map(e => e.key)).toEqual(Object.keys(SCALE_RELATIVE_TOLERANCES));
      for (const e of rel) {
        const key = e.key as keyof typeof SCALE_RELATIVE_TOLERANCES;
        expect(Object.is(e.value, SCALE_RELATIVE_TOLERANCES[key]), e.key).toBe(true);
        expect(e.dimension).toBe('none');
        expect(e.derives, e.key).toBeDefined();
      }
    });

    it('describeToleranceModel() lists the basis first, bit-identical', async () => {
      const basis = await import('./math/tolerances/basis');
      const listed = describeToleranceModel().filter(e => e.layer === 'basis');
      expect(listed.map(e => e.key)).toEqual(Object.keys(basis).filter(k => typeof basis[k as keyof typeof basis] === 'number'));
      expect(describeToleranceModel()[0].layer).toBe('basis');
      for (const e of listed) expect(Object.is(e.value, basis[e.key as keyof typeof basis]), e.key).toBe(true);
    });

    it('describeToleranceModel() lists every named tolerance of every module under math/tolerances/', async () => {
      const modules = import.meta.glob<Record<string, unknown>>('./math/tolerances/*.ts', { eager: true });
      const named = describeToleranceModel().filter(e => e.layer === 'named');
      let count = 0;
      for (const [path, module] of Object.entries(modules)) {
        if (path.endsWith('/basis.ts')) continue;
        const file = `packages/kernel/src/core/math/tolerances/${path.split('/').pop()}`;
        for (const [key, value] of Object.entries(module)) {
          if (typeof value !== 'number') continue;
          count++;
          const e = named.find(n => n.key === key);
          expect(e?.doc.startsWith(file), key).toBe(true);
          expect(Object.is(e?.value, value), key).toBe(true);
        }
      }
      expect(named.length).toBe(count);
    });

    it('describeToleranceModel() keys are unique across the layers', () => {
      const keys = describeToleranceModel().map(e => e.key);
      expect(new Set(keys).size).toBe(keys.length);
    });
  });
});

describe('ToleranceContext refuses values outside their range', () => {
  it('refuses NaN, Infinity, zero and negative tolerances, in the constructor and in update, and changes nothing', () => {
    for (const bad of [NaN, Infinity, -Infinity, 0, -1e-6]) {
      expect(() => new ToleranceContext({ linearTolerance: bad })).toThrow(RangeError);
      expect(() => new ToleranceContext({ angularTolerance: bad })).toThrow(RangeError);
      const c = new ToleranceContext({ linearTolerance: 0.001 });
      expect(() => c.update({ angularTolerance: 0.01, linearTolerance: bad })).toThrow(RangeError);
      expect(c.linear).toBe(0.001);
      expect(c.angular).toBe(DEFAULT_TOLERANCES.angularTolerance);
      expect(c.arePointsEqual({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 })).toBe(true);
    }
  });

  it('takes an aperture of zero but not a negative or non-finite one', () => {
    expect(new ToleranceContext({ vertexAperture: 0 }).vertexAperture).toBe(0);
    for (const bad of [NaN, Infinity, -1]) {
      expect(() => new ToleranceContext().update({ edgeAperture: bad })).toThrow(RangeError);
    }
  });

  it('refuses a scope whose callback returns a promise, and restores the outer weld', async () => {
    const c = new ToleranceContext({ linearTolerance: 0.001 });
    expect(() => c.withLinear(1e-8, async () => c.linear)).toThrow(TypeError);
    expect(() => c.withOperand(2, () => Promise.resolve(1))).toThrow(TypeError);
    expect(c.linear).toBe(0.001);
    expect(c.linearScoped).toBe(false);
    // Synchronous scopes still nest and restore on a throw.
    expect(c.withLinear(1e-5, () => c.withLinear(1e-7, () => c.linear))).toBe(1e-7);
    expect(() => c.withLinear(1e-5, () => { throw new Error('x'); })).toThrow('x');
    expect(c.linear).toBe(0.001);
    expect(() => c.withLinear(NaN, () => 0)).toThrow(RangeError);
  });
});
