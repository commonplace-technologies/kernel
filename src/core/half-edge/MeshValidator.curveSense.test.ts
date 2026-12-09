import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { imprintMonogon } from './ImprintMonogon';
import { addCuboidShell } from './CuboidBuilder';
import { validateMesh } from './MeshValidator';
import { splitEdge } from './MeshSplitEdge';

/** A circle imprinted on the top of a 10-cube. */
function imprinted() {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(10, 10, 10) });
    const top = [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f).every((v) => Math.abs(v.position.z - 10) < 1e-9))!;
    const r = imprintMonogon(mesh, top, new Vector3(7, 5, 10), {
        type: 'arc', center: new Vector3(5, 5, 10), normal: new Vector3(0, 0, 1), radius: 2,
        startAngle: 0, sweepAngle: 2 * Math.PI, refAxis: new Vector3(1, 0, 0),
    }, { kind: 'planar' });
    return { mesh, ...r };
}

const rule41 = (mesh: HalfEdgeMesh) => validateMesh(mesh).filter((e) => e.includes('rule 41'));

describe('validator rule 41: every whole circle or ellipse stores its walk, its halves opposite (curve-sense C5)', () => {
    it('passes a circle whose halves store opposite senses', () => {
        expect(validateMesh(imprinted().mesh)).toEqual([]);
    });

    it('refuses a whole circle with no stored sense', () => {
        const { mesh, discEdge } = imprinted();
        discEdge.curveForward = undefined;
        discEdge.twin!.curveForward = undefined;
        expect(rule41(mesh)).toHaveLength(1);
    });

    it('refuses halves that store the same sense', () => {
        const { mesh, discEdge } = imprinted();
        discEdge.twin!.curveForward = discEdge.curveForward;
        expect(rule41(mesh)).toHaveLength(1);
    });

    it('does not ask an open arc for a sense', () => {
        const mesh = new HalfEdgeMesh();
        const a = mesh.addVertex(new Vector3(2, 0, 0)), b = mesh.addVertex(new Vector3(-2, 0, 0));
        mesh.createHalfEdgePair(a, b, {
            type: 'arc', center: new Vector3(0, 0, 0), normal: new Vector3(0, 0, 1), radius: 2,
            startAngle: 0, sweepAngle: Math.PI, refAxis: new Vector3(1, 0, 0),
        });
        expect(rule41(mesh)).toEqual([]);
    });
});

describe('splitting a whole circle (curve-sense C5)', () => {
    it('clears the stored walk: the two arcs have ends that say it', () => {
        const { mesh, discEdge } = imprinted();
        const twin = discEdge.twin!;
        splitEdge(mesh, discEdge, new Vector3(3, 5, 10));
        expect(discEdge.twin!.vertex).not.toBe(discEdge.vertex);
        for (const h of [discEdge, twin, discEdge.next!, twin.next!]) expect(h.curveForward).toBeUndefined();
        expect(validateMesh(mesh)).toEqual([]);
    });
});
