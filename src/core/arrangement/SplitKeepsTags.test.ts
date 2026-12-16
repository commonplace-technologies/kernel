/**
 * A line drawn across a face divides it, and every part keeps the face's
 * tags and its hidden flag (ADR-128 D2; Hide and Show), as the parts
 * `rebuildFaceRegion` makes do. The arrangement's reconcile kept them on
 * the part that took the old face's identity and gave the new part a bare
 * face. Color is not checked here: whether it follows a split is open.
 */
import { describe, expect, it } from 'vitest';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { draw, meshVerbContext } from '../kernelApi';
import { internTagSet } from '../tags/TagSet';
// (Loads the arrangement the draw goes through.)
import './ArrangementFaceSync';

type P = [number, number, number];

const facesAt = (mesh: HalfEdgeMesh, z: number): Face[] =>
    [...mesh.faces.values()].filter((f) => mesh.getFaceVertices(f).every((v) => Math.abs(v.position.z - z) < 1e-9));

describe('a line across a face', () => {
    it('gives both parts of a box top the top face\'s tags and hidden flag', async () => {
        const mesh = new HalfEdgeMesh();
        const ctx = meshVerbContext(mesh);
        const corners: [P, P, P, P] = [[0, 0, 0], [4, 0, 0], [4, 2, 0], [0, 2, 0]];
        expect((await draw.cuboid(ctx, { base: { shape: 'rectangle', corners }, height: 2 })).ok).toBe(true);
        const [top] = facesAt(mesh, 2);
        top.tags = internTagSet(['roof']);
        top.hidden = true;

        expect((await draw.line(ctx, { points: [[2, 0, 2], [2, 2, 2]] })).ok).toBe(true);

        const parts = facesAt(mesh, 2);
        expect(parts).toHaveLength(2);
        for (const part of parts) {
            expect(part.tags).toEqual(['roof']);
            expect(part.hidden).toBe(true);
        }
        // The faces the line did not touch are as they were.
        for (const f of mesh.faces.values()) if (!parts.includes(f)) expect(f.tags).toBeUndefined();
    });

    it('gives both parts of a flat sheet the sheet\'s tags', async () => {
        const mesh = new HalfEdgeMesh();
        const ctx = meshVerbContext(mesh);
        expect((await draw.rectangle(ctx, { corners: [[0, 0, 0], [3, 0, 0], [3, 1, 0], [0, 1, 0]] })).ok).toBe(true);
        const [sheet] = mesh.faces.values();
        sheet.tags = internTagSet(['panel']);

        expect((await draw.line(ctx, { points: [[1, 0, 0], [1, 1, 0]] })).ok).toBe(true);

        expect(mesh.faces.size).toBe(2);
        for (const part of mesh.faces.values()) {
            expect(part.tags).toEqual(['panel']);
            expect(part.hidden).toBeUndefined();
        }
    });
});
