/**
 * ADR-083 — the exact-topology state a worker is handed: what the main
 * thread decides with, read back exactly, and applied so this thread then
 * decides the same way.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { toleranceContext } from '../ToleranceContext';
import { LINEAR_REL, PLANARITY_REL } from '../math/ScaleRelativeTolerance';
import { activeWeldTolerance, DEFAULT_CUTTER_TOLERANCE } from './Cutter';
import { applyExactTopologyState, exactTopologyState } from './ExactTopologyState';
import {
    getLinearRel,
    getPlanarityRel,
    setLinearRel,
    setPlanarityRel,
} from './useExactTopology';

afterEach(() => {
    setLinearRel(LINEAR_REL);
    setPlanarityRel(PLANARITY_REL);
    toleranceContext.resetLinear();
});

describe('ADR-083 exact-topology state for a worker', () => {
    it('reads both multipliers and the weld', () => {
        setLinearRel(2e-6);
        setPlanarityRel(3e-3);
        toleranceContext.update({ linearTolerance: 4e-5 });
        expect(exactTopologyState()).toEqual({ linearRel: 2e-6, planarityRel: 3e-3, linear: 4e-5, linearSet: true });
    });

    it('applied, this thread decides as the sender did (a structured clone survives)', () => {
        const sent = structuredClone({ linearRel: 2e-6, planarityRel: 3e-3, linear: 4e-5 });
        expect(activeWeldTolerance()).toBe(DEFAULT_CUTTER_TOLERANCE);
        applyExactTopologyState(sent);
        expect(getLinearRel()).toBe(2e-6);
        expect(getPlanarityRel()).toBe(3e-3);
        expect(activeWeldTolerance()).toBe(4e-5);
    });

    it('a non-finite or non-positive number leaves the current value', () => {
        toleranceContext.update({ linearTolerance: 4e-5 });
        applyExactTopologyState({ linearRel: Number.NaN, planarityRel: 0, linear: -1 });
        expect(getLinearRel()).toBe(LINEAR_REL);
        expect(getPlanarityRel()).toBe(PLANARITY_REL);
        expect(toleranceContext.linear).toBe(4e-5);
    });

    it('a weld the sender has not set is unset here too, so it stays 1e-4', () => {
        toleranceContext.update({ linearTolerance: 4e-5 });
        applyExactTopologyState({ linearRel: LINEAR_REL, planarityRel: PLANARITY_REL, linear: 1e-6, linearSet: false });
        expect(toleranceContext.linearSet).toBe(false);
        expect(activeWeldTolerance()).toBe(DEFAULT_CUTTER_TOLERANCE);
    });
});
