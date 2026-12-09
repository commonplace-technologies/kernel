/**
 * ADR-083 decision B, operand first (decision 2026-11-11): an empty
 * Context has no size, so its first sketch takes the weld from its own
 * extent. Before, the weld there was the legacy 1e-4 (0.1 mm in meters),
 * and a centimeter part's first sketch welded its own corners shut.
 * With no operand in scope an unset weld stays 1e-4 (decision
 * 2026-10-17).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { toleranceContext } from '../ToleranceContext';
import { LINEAR_REL } from '../math/ScaleRelativeTolerance';
import { activeWeldTolerance, DEFAULT_CUTTER_TOLERANCE } from './Cutter';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { drawRectangleEdges, rectangleCommand } from '../controller/RectangleDraw';
import { drawLineSegment } from '../controller/LineDraw';
import { circleMinRadius } from '../verbs/circleVerb';
import type { EntityLineage } from '../lineage';

const lineage = { source: 'test' } as unknown as EntityLineage;

/** A square of side `s` off the origin by `s`, drawn as the Rectangle tool commits it: its faces and vertices. */
function square(s: number, scoped = true): { faces: number; vertices: number } {
    const mesh = new HalfEdgeMesh();
    const c = [new Vector3(s, s, 0), new Vector3(2 * s, s, 0), new Vector3(2 * s, 2 * s, 0), new Vector3(s, 2 * s, 0)] as const;
    if (scoped) rectangleCommand(mesh, [c[0], c[1], c[2], c[3]], lineage).execute();
    else drawRectangleEdges(mesh, [c[0], c[1], c[2], c[3]], lineage);
    return { faces: mesh.faces.size, vertices: mesh.vertices.size };
}

afterEach(() => { toleranceContext.resetLinear(); });

describe('operand-first weld', () => {
    it('unset weld: LINEAR_REL × the operand in scope, else 1e-4', () => {
        expect(activeWeldTolerance()).toBe(DEFAULT_CUTTER_TOLERANCE);
        expect(toleranceContext.withOperand(0.05, activeWeldTolerance)).toBeCloseTo(LINEAR_REL * 0.05, 20);
    });

    it('armed: the armed ratio × the innermost operand, else 1e-4', () => {
        toleranceContext.armOperandFirst(2 * LINEAR_REL);
        expect(activeWeldTolerance()).toBe(DEFAULT_CUTTER_TOLERANCE);
        expect(toleranceContext.withOperand(0.05, activeWeldTolerance)).toBeCloseTo(2 * LINEAR_REL * 0.05, 20);
        expect(toleranceContext.withOperand(0.05, () => toleranceContext.withOperand(2, activeWeldTolerance)))
            .toBeCloseTo(2 * LINEAR_REL * 2, 20);
    });

    it('a size set by the Context, or a reset, disarms it', () => {
        toleranceContext.armOperandFirst(LINEAR_REL);
        toleranceContext.update({ linearTolerance: 3e-6 });
        expect(toleranceContext.operandFirstArmed).toBe(false);
        // The Context's weld is a ceiling (local tolerance): an operand
        // smaller than the model welds at its own size, a larger one at
        // the Context's.
        expect(toleranceContext.withOperand(0.05, activeWeldTolerance)).toBe(LINEAR_REL * 0.05);
        expect(toleranceContext.withOperand(100, activeWeldTolerance)).toBe(3e-6);
        toleranceContext.resetLinear();
        expect(toleranceContext.operandFirstArmed).toBe(false);
    });

    it('a 50 µm square as a first sketch: welded shut at 1e-4, a face at its own size', () => {
        expect(square(5e-5, false).faces).toBe(0);
        expect(square(5e-5)).toEqual({ faces: 1, vertices: 4 });
    });

    it.each([1e-3, 1, 1e3])('the same square at %s× the size draws alike', (k) => {
        expect(square(k)).toEqual({ faces: 1, vertices: 4 });
    });

    it('a 50 µm line segment as a first sketch keeps both ends', () => {
        const mesh = new HalfEdgeMesh();
        const r = drawLineSegment(mesh, { position: new Vector3(0.01, 0, 0) }, { position: new Vector3(0.01 + 5e-5, 0, 0) });
        expect(r).not.toBeNull();
        expect(mesh.vertices.size).toBe(2);
    });

    it('the Circle minimum with no weld set: only a zero radius is refused; set, 1000 × the weld', () => {
        expect(circleMinRadius(0.0005)).toBeLessThan(0.0005);
        expect(circleMinRadius(0)).toBeCloseTo(0.001, 15);
        toleranceContext.update({ linearTolerance: 1e-6 });
        expect(circleMinRadius(0.0005)).toBeCloseTo(0.001, 15);
    });
});
