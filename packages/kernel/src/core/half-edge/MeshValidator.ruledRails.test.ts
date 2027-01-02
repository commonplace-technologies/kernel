// Rule 7, a ruled face's rails, report by report: a rail that is not in
// the mesh, that names another face or none, or that is not on the face's
// loop; a face with no loop; a loop that never closes, read to the step the
// rule stops at; a rail that cannot be sampled; a general ruled face of
// three edges; and rails that keep their offset at the quarter points and
// lose it between them. Every case reads the whole of what the rule says.
import { describe, expect, it } from 'vitest';
import { classifyRuling } from '../analysis/RulingClassifier';
import { Vector3 } from '../math/linear';
import type { ArcCurve } from './EdgeCurve';
import { isRuledSurface } from './FaceSurface';
import { HalfEdgeMesh, type Face, type HalfEdge } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { setEdgeCurve } from './RadialRingCore';

interface Rails { kind: 'ruled'; railA: HalfEdge; railB: HalfEdge }
interface Wall { mesh: HalfEdgeMesh; face: Face; rails: Rails }

/** A half disk pulled up one unit: its round wall, or its flat one, with the rails it stores. */
function wall(which: 'round' | 'flat' = 'round', taper?: number): Wall {
    const mesh = new HalfEdgeMesh();
    const v1 = mesh.addVertex(new Vector3(-1, 0, 0));
    const v2 = mesh.addVertex(new Vector3(1, 0, 0));
    mesh.makeFaceEdge(v1, v2);
    const arc: ArcCurve = {
        type: 'arc', center: new Vector3(0, 0, 0), normal: new Vector3(0, 0, 1), radius: 1,
        startAngle: Math.PI, sweepAngle: -Math.PI, refAxis: new Vector3(1, 0, 0),
    };
    mesh.makeArcEdge(v1, v2, arc, false, true);
    const halfDisk = [...mesh.faces.values()].find((f) => mesh.getFaceHalfEdges(f).length === 2);
    if (!halfDisk) throw new Error('the half disk was not drawn');
    mesh.extrudeFace(halfDisk, 1, undefined, taper);
    const kind = which === 'round' ? 'arc' : 'line';
    for (const face of mesh.faces.values()) {
        if (isRuledSurface(face.surface) && face.surface.railA.curve.type === kind) {
            return { mesh, face, rails: face.surface as unknown as Rails };
        }
    }
    throw new Error(`the ${which} wall was not found`);
}

const setRails = (w: Wall, rails: Partial<Rails>): void => {
    w.face.surface = { ...w.rails, ...rails } as unknown as Face['surface'];
};

/** What the validator says of ruled faces, ids written `#`. */
const report = (mesh: HalfEdgeMesh): string[] =>
    validateMesh(mesh)
        .filter((p) => p.includes('ruled'))
        .map((p) => p.replace(/\bz[0-9a-z]+_[0-9a-z]+\b/g, '#'));

const ARC: ArcCurve = {
    type: 'arc', center: new Vector3(), normal: new Vector3(0, 0, 1), radius: 1,
    startAngle: 0, sweepAngle: 1, refAxis: new Vector3(1, 0, 0),
};

describe('rule 7a: the rails a ruled face stores', () => {
    it('says nothing of the wall as it was built', () => {
        expect(report(wall().mesh)).toEqual([]);
    });

    it('a first rail that is in another mesh', () => {
        const w = wall();
        setRails(w, { railA: wall().rails.railA });
        expect(report(w.mesh)).toEqual(['Face #: ruled surface railA # not in mesh']);
    });

    it('a second rail that is in another mesh', () => {
        const w = wall();
        setRails(w, { railB: wall().rails.railB });
        expect(report(w.mesh)).toEqual(['Face #: ruled surface railB # not in mesh']);
    });

    it('a second rail that names the face across it', () => {
        const w = wall();
        w.rails.railB.face = w.rails.railB.twin!.face;
        expect(report(w.mesh)).toEqual(['Face #: ruled surface railB # has face=#']);
    });

    it('a second rail that names no face', () => {
        const w = wall();
        (w.rails.railB as { face: Face | null }).face = null;
        expect(report(w.mesh)).toEqual(['Face #: ruled surface railB # has face=null']);
    });

    it('a face with no loop', () => {
        const w = wall();
        (w.face as { outerLoop: HalfEdge | null }).outerLoop = null;
        expect(report(w.mesh)).toEqual(['Face #: ruled surface face has null halfEdge']);
    });

    it('a second rail that names the face and is not on its loop', () => {
        const w = wall();
        const stranger = [...w.mesh.halfEdges.values()].find(
            (h) => h.face !== w.face && h !== w.rails.railA.twin && h !== w.rails.railB.twin,
        )!;
        stranger.face = w.face;
        setRails(w, { railB: stranger });
        expect(report(w.mesh)).toEqual(['Face #: ruled surface railB # not on boundary loop']);
    });
});

describe('rule 7b: a loop that never closes', () => {
    // The loop starts on the first rail and then goes round the other three
    // edges for ever. The rule stops one step past the number of half-edges
    // in the mesh (twelve), so it reads thirteen: the rail, then four turns.
    const CURVED = 'Face #: ruled surface has curved non-rail edge # on boundary (rulings must be straight)';
    function endless(curved: Array<1 | 3>): string[] {
        const w = wall();
        expect(w.mesh.halfEdges.size).toBe(12);
        const first = w.rails.railA;
        const loop = [first, first.next!, first.next!.next!, first.next!.next!.next!];
        expect(loop[2]).toBe(w.rails.railB);
        w.face.outerLoop = first;
        loop[3].next = loop[1];
        for (const i of curved) loop[i].curve = ARC;
        return report(w.mesh);
    }

    it('reads the ruling after the first rail four times', () => {
        expect(endless([1])).toEqual(Array(4).fill(CURVED));
    });

    it('reads the ruling before the first rail four times, the last on its thirteenth step', () => {
        expect(endless([3])).toEqual(Array(4).fill(CURVED));
    });

    it('reads both rulings eight times in all', () => {
        expect(endless([1, 3])).toEqual(Array(8).fill(CURVED));
    });
});

describe('rule 7c: what the rails trace', () => {
    it('a rail that cannot be sampled', () => {
        const w = wall('flat');
        w.rails.railA.curve = { type: 'bezier-general', controls: [] };
        const said = report(w.mesh);
        expect(said).toHaveLength(1);
        expect(said[0]).toMatch(/^Face #: ruled surface rail sampling failed: \S/);
    });

    it('says nothing of a cone: the round wall of a half disk pulled up to half its size', () => {
        const w = wall('round', 0.5);
        expect(classifyRuling(w.face)).toBe('converging');
        expect(report(w.mesh)).toEqual([]);
    });

    /** The round wall with its upper rail moved and halved: neither a shift of the lower rail nor a cone over it. */
    function general(): Wall {
        const w = wall();
        const top = w.rails.railB;
        if (top.curve.type !== 'arc') throw new Error('the upper rail is not an arc');
        setEdgeCurve(top, { ...top.curve, center: top.curve.center.clone().add(new Vector3(0.5, 0, 0)), radius: 0.5 });
        expect(classifyRuling(w.face)).toBe('general');
        return w;
    }

    it('says nothing of a general ruled face of four edges', () => {
        expect(report(general().mesh)).toEqual([]);
    });

    it('a general ruled face of three edges', () => {
        const w = general();
        const loop = w.mesh.getFaceHalfEdges(w.face);
        const ruling = loop.find((h) => h !== w.rails.railA && h !== w.rails.railB)!;
        const before = loop.find((h) => h.next === ruling)!;
        before.next = ruling.next;
        if (w.face.outerLoop === ruling) w.face.outerLoop = before;
        expect(report(w.mesh)).toEqual(['Face #: ruled(general) face has 3 boundary edges (expected >= 4)']);
    });

    // Rails of degree five, straight in parameter, the upper one lifted by
    // t (t - 1/4) (t - 1/2) (t - 3/4) (t - 1): nothing at the five places
    // the classifier samples, and not nothing between them.
    const LIFT = [0, 3 / 160, -13 / 320, 13 / 320, -3 / 160, 0];
    function lifted(amount: number): Wall {
        const w = wall();
        const rail = (h: HalfEdge, lift: number) => {
            const from = h.twin!.vertex.position;
            const to = h.vertex.position;
            const curve = {
                type: 'bezier-general' as const,
                controls: LIFT.map((c, j) => new Vector3(
                    from.x + (j / 5) * (to.x - from.x),
                    from.y + (j / 5) * (to.y - from.y),
                    from.z + (j / 5) * (to.z - from.z) + lift * c,
                )),
            };
            h.curve = curve;
            h.twin!.curve = curve;
        };
        rail(w.rails.railA, 0);
        rail(w.rails.railB, amount);
        expect(classifyRuling(w.face)).toBe('parallel');
        return w;
    }

    it('says nothing of straight rails a fixed offset apart', () => {
        expect(report(lifted(0).mesh)).toEqual([]);
    });

    it('rails whose offset drifts between the quarter points, at the first place it reads', () => {
        expect(report(lifted(0.05).mesh)).toEqual([
            'Face #: ruled(parallel) invariant violated at u=0.125: offset drift 1.60e-4 > 2.24e-6',
        ]);
    });
});
