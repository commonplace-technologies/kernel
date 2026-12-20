/**
 * A sheet folded flat is drawn in its layer order: each
 * panel lifted off the ground panel's plane by its rank in the stack.
 */
import { describe, expect, it } from 'vitest';
import { kernelQuery } from '../half-edge/KernelQuery';
import { MOUNTAIN_SIGN, readFoldSheet } from './FoldSheet';
import { foldedHalves } from './FoldedLayers.testutil';
import { halvedSquare } from './FoldSheet.testutil';
import { foldedLayerLifts, stackRanks } from './FoldedLayers';
import { FOLD_LAYER_LIFT_REL } from '../math/tolerances/folding';

const dot = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

describe('foldedLayerLifts', () => {
    it.each([['valley', 1], ['mountain', -1]] as const)('lifts the panel a %s lays on the other to that side, by the layer step', (kind, side) => {
        const { mesh } = foldedHalves(kind);
        const q = kernelQuery(mesh)!;
        const lifts = foldedLayerLifts(q);
        expect(lifts.faces.size).toBe(1);
        const [[lifted, lift]] = [...lifts.faces];
        const ground = q.faceIds().find((id) => id !== lifted)!;
        const groundNormal = q.face(ground)!.normal!;
        const read = readFoldSheet(q, q.faceIds());
        if (!read.ok) throw new Error(read.reason);
        // A valley lays each panel on the other's front, a mountain on its back.
        expect(dot(lift, groundNormal)).toBeCloseTo(side * FOLD_LAYER_LIFT_REL * read.sheet.scale, 12);
        // The lifted panel's sides go with it; the crease is drawn with the higher panel.
        for (const e of q.face(lifted)!.edgeIds) {
            const crease = q.edge(e)!.faceIds.length === 2;
            expect(lifts.edges.get(e)).toEqual(crease && side < 0 ? undefined : lift);
        }
    });

    it('reads a shut crease\'s way from the stored fold steps when it has no mark, and draws nothing when it has neither', () => {
        const { mesh } = foldedHalves('valley');
        const q = kernelQuery(mesh)!;
        const marked = foldedLayerLifts(q);
        for (const h of mesh.halfEdges.values()) h.crease = undefined;
        expect(foldedLayerLifts(kernelQuery(mesh)!).faces.size).toBe(0);
        // A valley's angle is the opposite sign of a mountain's.
        const degrees = -MOUNTAIN_SIGN * 180;
        for (const h of mesh.halfEdges.values()) if (h.face && h.twin?.face) h.foldSteps = [degrees];
        expect(foldedLayerLifts(kernelQuery(mesh)!)).toEqual(marked);
    });

    it('draws nothing for a sheet that is not folded shut', () => {
        const { mesh } = halvedSquare();
        expect(foldedLayerLifts(kernelQuery(mesh)!).faces.size).toBe(0);
    });
});

describe('stackRanks', () => {
    it('ranks each panel one above the highest under it, and refuses a cycle', () => {
        expect(stackRanks(3, new Map([['0,1', 1], ['1,2', 2], ['0,2', 2]]))).toEqual([0, 1, 2]);
        expect(stackRanks(3, new Map([['0,1', 0], ['0,2', 2]]))).toEqual([1, 0, 2]);
        expect(stackRanks(3, new Map([['0,1', 1], ['1,2', 2], ['0,2', 0]]))).toBeNull();
    });
});
