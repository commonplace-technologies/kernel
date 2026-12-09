import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { imprintMonogon } from './ImprintMonogon';
import { selfLoopArcForward } from './EdgeTessellation';
import { addCuboidShell } from './CuboidBuilder';
import { validateMesh } from './MeshValidator';
import { storeWalkLike } from './SelfLoopSense';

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

describe('curve-sense C1: the stored self-loop sense', () => {
    it('an imprinted circle stores its disc forward and its hole back, as the derivation reads them', () => {
        const { discEdge, holeEdge } = imprinted();
        expect(discEdge.curveForward).toBe(true);
        expect(holeEdge.curveForward).toBe(false);
        expect(selfLoopArcForward(discEdge)).toBe(true);
        expect(selfLoopArcForward(holeEdge)).toBe(false);
    });

    it('a stored sense is what is read: a wrong one winds the disc like its hole, and the validator refuses it', () => {
        const { mesh, discEdge } = imprinted();
        expect(validateMesh(mesh)).toEqual([]);
        discEdge.curveForward = false;
        expect(selfLoopArcForward(discEdge)).toBe(false);
        expect(validateMesh(mesh)).not.toEqual([]);
    });

    it('a loose disc stores its face forward and its rim back, and reads them so (the rules tie on the rim)', () => {
        const mesh = new HalfEdgeMesh();
        const { edge } = mesh.makeCircleEdge(new Vector3(1, 2, 3), 2, new Vector3(0, 0, 1));
        expect(edge.curveForward).toBe(true);
        expect(edge.twin!.curveForward).toBe(false);
        expect(selfLoopArcForward(edge)).toBe(true);
        expect(selfLoopArcForward(edge.twin!)).toBe(false);
    });

    it('is saved and loaded (C4); a document saved without it derives it once, on load', () => {
        const { mesh, discEdge, holeEdge } = imprinted();
        const json = JSON.parse(JSON.stringify(mesh.toJSON()));
        const copy = new HalfEdgeMesh();
        copy.fromJSON(json);
        expect(copy.halfEdges.get(discEdge.id)!.curveForward).toBe(true);
        expect(copy.halfEdges.get(holeEdge.id)!.curveForward).toBe(false);
        const records = json.halfEdges as Array<Record<string, unknown>>;
        expect(records.filter((r) => 'curveForward' in r).map((r) => r.id).sort()).toEqual([discEdge.id, holeEdge.id].sort());
        for (const r of records) delete r.curveForward;
        const old = new HalfEdgeMesh();
        old.fromJSON(json);
        expect(old.halfEdges.get(discEdge.id)!.curveForward).toBe(true);
        expect(old.halfEdges.get(holeEdge.id)!.curveForward).toBe(false);
    });

    it('a document with one half of a pair stored has the other stored from it on load (review)', () => {
        const { mesh, discEdge, holeEdge } = imprinted();
        for (const [drop, keep, kept] of [[holeEdge, discEdge, true], [discEdge, holeEdge, false]] as const) {
            const json = JSON.parse(JSON.stringify(mesh.toJSON()));
            const records = json.halfEdges as Array<Record<string, unknown>>;
            delete records.find((r) => r.id === drop.id)!.curveForward;
            const copy = new HalfEdgeMesh();
            copy.fromJSON(json);
            expect(copy.halfEdges.get(keep.id)!.curveForward).toBe(kept);
            expect(copy.halfEdges.get(drop.id)!.curveForward).toBe(!kept);
            expect(validateMesh(copy)).toEqual([]);
        }
    });

    it('a copy keeps it', () => {
        const { mesh, discEdge } = imprinted();
        expect(mesh.clone().halfEdges.get(discEdge.id)!.curveForward).toBe(true);
    });

    it('storeWalkLike: a new ring walks round as its model does in space, whichever way its own parameter turns (C3)', () => {
        const mesh = new HalfEdgeMesh();
        const like = mesh.makeCircleEdge(new Vector3(0, 0, 0), 2, new Vector3(0, 0, 1)).edge;
        const same = mesh.makeCircleEdge(new Vector3(0, 0, 5), 2, new Vector3(0, 0, 1)).edge;
        const turned = mesh.makeCircleEdge(new Vector3(0, 0, 9), 2, new Vector3(0, 0, -1)).edge;
        for (const likeForward of [true, false]) {
            storeWalkLike(same, like, likeForward);
            expect(same.curveForward).toBe(likeForward);
            expect(same.twin!.curveForward).toBe(!likeForward);
            storeWalkLike(turned, like, likeForward);
            expect(turned.curveForward).toBe(!likeForward);
            expect(turned.twin!.curveForward).toBe(likeForward);
        }
    });

    it('a half with no walk of its own reads its twin\'s, turned over (C5)', () => {
        const { discEdge, holeEdge } = imprinted();
        discEdge.curveForward = undefined;
        holeEdge.curveForward = true;
        expect(selfLoopArcForward(discEdge)).toBe(false);
    });
});
