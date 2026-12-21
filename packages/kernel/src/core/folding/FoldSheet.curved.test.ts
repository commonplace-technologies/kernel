/**
 * A sheet with curved sides folds on straight
 * creases. Its panels stay rigid, so the solver needs nothing new; contact
 * reads a curved panel's shape (not its corners alone), and a curved
 * crease is refused with its own reason.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { kernelQuery } from '../half-edge/KernelQuery';
import { addPolygonPrismShell } from '../half-edge/CuboidBuilder';
import { readFoldSheet } from './FoldSheet';
import { planFold, FOLD_REFUSALS } from './planFold';
import { drawBulgingSheet } from './FoldSheet.curved.testutil';

const sheetOf = (mesh: HalfEdgeMesh, faceIds?: string[]) => {
    const q = kernelQuery(mesh)!;
    return { q, read: readFoldSheet(q, faceIds ?? q.faceIds()) };
};

describe('a sheet with a curved side', () => {
    it('reads, its curved side on its panel, the panel\'s shape filled', () => {
        const mesh = new HalfEdgeMesh();
        drawBulgingSheet(mesh);
        const { read } = sheetOf(mesh);
        expect(read.ok).toBe(true);
        if (!read.ok) return;
        expect(read.sheet.creases).toHaveLength(1);
        const curved = read.sheet.panelCurvedEdges.findIndex((e) => e.length > 0);
        expect(curved).toBeGreaterThanOrEqual(0);
        expect(read.sheet.panelCurvedEdges[curved]).toHaveLength(1);
        expect(read.sheet.panelFill[curved]!.length).toBeGreaterThan(9 * 4);
        expect(read.sheet.panelFill[1 - curved]).toBeNull();
    });

    it('stops where its bulge, not its corners, meets a box', () => {
        // Turning about x = 0, the corners sweep radius ≤ √5 ≈ 2.24 from
        // the crease and the bulge out to 3: the box, 2.5 to 2.9 out, is
        // in the bulge's way alone.
        const mesh = new HalfEdgeMesh();
        const v = drawBulgingSheet(mesh);
        const sheetFaces = [...mesh.faces.keys()];
        for (const s of [1, -1]) {
            addPolygonPrismShell(mesh, [
                new Vector3(1.4, -0.2, s * 2.1), new Vector3(1.8, -0.2, s * 2.1), new Vector3(1.8, 0.2, s * 2.1), new Vector3(1.4, 0.2, s * 2.1),
            ], 0.3 * s);
        }
        const { q, read } = sheetOf(mesh, sheetFaces);
        if (!read.ok) throw new Error(read.reason);
        const crease = read.sheet.creases[0].edgeId;
        const ground = sheetFaces.find((id) => q.face(id)!.outline.includes(v.a.id))!;
        for (const degrees of [90, -90]) {
            const plan = planFold(q, { faceIds: sheetFaces, groundFaceId: ground, angles: [{ edgeId: crease, degrees }] });
            expect(plan.ok && plan.outcome).toBe('contact');
        }
    });

    it('refuses a curved crease, saying so', () => {
        const mesh = new HalfEdgeMesh();
        drawBulgingSheet(mesh, true);
        const { read } = sheetOf(mesh);
        expect(read.ok).toBe(false);
        if (read.ok) return;
        expect(read.reason).toBe('curved-edge');
        expect(FOLD_REFUSALS[read.reason]).toMatch(/crease/);
    });
});
