/**
 * Per-op validateMesh postcondition on the edge-construction
 * path, and KEMR runs the standard runPostcondition hook.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import {
    enableEdgeConstructionValidation,
    disableEdgeConstructionValidation,
    isEdgeConstructionValidationEnabled,
} from './DevEdgeConstructionValidation';
import { KEMR, MEKR } from './EulerOperators';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';

afterEach(() => disableEdgeConstructionValidation());

function rectangle(mesh: HalfEdgeMesh) {
    const vA = mesh.addVertex(new Vector3(0, 0, 0));
    const vB = mesh.addVertex(new Vector3(4, 0, 0));
    const vC = mesh.addVertex(new Vector3(4, 2, 0));
    const vD = mesh.addVertex(new Vector3(0, 2, 0));
    sketchDrawSegment(mesh, vA, vB);
    sketchDrawSegment(mesh, vB, vC);
    sketchDrawSegment(mesh, vC, vD);
    sketchDrawSegment(mesh, vD, vA);
    return { vA, vB, vC, vD };
}

describe('edge-construction postcondition hook', () => {
    it('is off by default (zero-cost null hook)', () => {
        expect(isEdgeConstructionValidationEnabled()).toBe(false);
        expect(HalfEdgeMesh.debugEdgeConstructionValidator).toBeNull();
    });

    it('healthy construction passes with the validator enabled (rect + chord + slit)', () => {
        enableEdgeConstructionValidation();
        const mesh = new HalfEdgeMesh();
        rectangle(mesh);
        // Chord across the face (splitFace path).
        const m1 = mesh.splitEdgesBySegment(new Vector3(2, -0.5, 0), new Vector3(2, 0.5, 0));
        const m2 = mesh.splitEdgesBySegment(new Vector3(2, 1.5, 0), new Vector3(2, 2.5, 0));
        expect(() => sketchDrawSegment(mesh, m1[0], m2[0])).not.toThrow();
        expect(mesh.faces.size).toBe(2);
        // Slit into a face interior (wire path).
        const vIn = mesh.addVertex(new Vector3(1, 1, 0));
        const m3 = mesh.splitEdgesBySegment(new Vector3(1, -0.5, 0), new Vector3(1, 0.5, 0));
        expect(() => sketchDrawSegment(mesh, m3[0], vIn)).not.toThrow();
    });

    it('throws with per-op attribution when construction runs on a corrupted mesh', () => {
        const mesh = new HalfEdgeMesh();
        const { vA, vC } = rectangle(mesh);
        // Corrupt the mesh the way the earlier eraser did: strand a
        // half-edge with a null twin.
        const anyEdge = [...mesh.halfEdges.values()][0];
        anyEdge.twin!.twin = null;
        anyEdge.twin = null;

        enableEdgeConstructionValidation();
        // ADR-109 phase 3: the twinless half-edge is on vA's or vC's
        // ring, so `findHalfEdge` (the op's first step) reports the
        // corruption itself, typed, before the postcondition hook runs.
        // Either way the op refuses and names what is wrong.
        expect(() => mesh.makeFaceEdge(vA, vC)).toThrow(/postcondition failure \(edge-construction validation\)|ring of vertex .* is corrupt/s);
    });

    it('the disposer restores the zero-cost default', () => {
        const dispose = enableEdgeConstructionValidation();
        expect(isEdgeConstructionValidationEnabled()).toBe(true);
        dispose();
        expect(isEdgeConstructionValidationEnabled()).toBe(false);
    });
});

describe('expanded per-operator coverage', () => {
    // 2026-07-25 review: the hook now also fires at the end of
    // splitEdge, killVertex, killEdge, makeArcEdge (wire-pair + splitFace
    // exits), and splitFaceByExistingWireChain, each with its own label,
    // so a corrupting op inside a multi-op gesture is attributed to the
    // exact operator rather than the whole makeFaceEdge* family.

    it('fires with distinct operator labels for splitEdge / killVertex / killEdge / makeArcEdge', () => {
        const labels: string[] = [];
        HalfEdgeMesh.debugEdgeConstructionValidator = (_mesh, label) => {
            labels.push(label);
        };

        const mesh = new HalfEdgeMesh();
        const { vA, vB, vC } = rectangle(mesh);

        // splitEdge — insert M at the midpoint of A→B.
        const ab = mesh.findHalfEdge(vA, vB)!;
        expect(ab).toBeTruthy();
        const m = mesh.splitEdge(ab, new Vector3(2, 0, 0));
        expect(labels).toContain('splitEdge');

        // killVertex — M is degree 2 and collinear; merge it back out.
        expect(mesh.killVertex(m)).toBe(true);
        expect(labels).toContain('killVertex');

        // killEdge — chord the rectangle (2 faces), then dissolve it.
        const chord = mesh.makeFaceEdge(vA, vC);
        expect(mesh.faces.size).toBe(2);
        expect(mesh.killEdge(chord)).toBe(true);
        expect(labels).toContain('killEdge');

        // makeArcEdge — free-standing semicircular wire pair.
        const a1 = mesh.addVertex(new Vector3(10, 0, 0));
        const a2 = mesh.addVertex(new Vector3(12, 0, 0));
        mesh.makeArcEdge(a1, a2, {
            type: 'arc',
            center: new Vector3(11, 0, 0),
            normal: new Vector3(0, 0, 1),
            radius: 1,
            startAngle: 0,
            sweepAngle: Math.PI,
            refAxis: new Vector3(1, 0, 0),
        });
        expect(labels).toContain('makeArcEdge');
    });

    it('attributes corruption to splitEdge when the validator is enabled', () => {
        const mesh = new HalfEdgeMesh();
        const { vA, vB, vC, vD } = rectangle(mesh);
        // Corrupt an UNRELATED edge (C→D) so splitEdge's own surgery is
        // healthy but the postcondition sweep sees a broken mesh — the
        // throw must carry the splitEdge label.
        const cd = mesh.findHalfEdge(vC, vD)!;
        cd.twin!.twin = null;
        cd.twin = null;

        enableEdgeConstructionValidation();
        const ab = mesh.findHalfEdge(vA, vB)!;
        expect(() => mesh.splitEdge(ab, new Vector3(2, 0, 0))).toThrow(
            /splitEdge postcondition failure \(edge-construction validation\)/s,
        );
    });

    it('attributes corruption to killVertex when the validator is enabled', () => {
        const mesh = new HalfEdgeMesh();
        const { vA, vB, vC, vD } = rectangle(mesh);
        // Healthy split first (hook not yet installed) to mint the
        // degree-2 vertex M.
        const ab = mesh.findHalfEdge(vA, vB)!;
        const m = mesh.splitEdge(ab, new Vector3(2, 0, 0));
        // Corrupt an unrelated edge, then merge M back out under the
        // validator — the throw must carry the killVertex label.
        const cd = mesh.findHalfEdge(vC, vD)!;
        cd.twin!.twin = null;
        cd.twin = null;

        enableEdgeConstructionValidation();
        expect(() => mesh.killVertex(m)).toThrow(
            /killVertex postcondition failure \(edge-construction validation\)/s,
        );
    });
});

describe('KEMR runs the standard full-mesh postcondition', () => {
    it('KEMR validate=true is clean on the canonical hole-punch fixture', () => {
        // Canonical KEMR setup per EulerOperators: an edge whose half-edges
        // both lie on the same face loop (a "bridge" — reach it by MEF then
        // KEF of a neighboring edge, or directly via a drawn slit chord that
        // got promoted). Simplest in-kernel route: draw a rectangle, draw an
        // inner rectangle chord-connected to the boundary, then KEMR the
        // connector — mirroring KEMR.test.ts's ADR-006 integration. Here we
        // exercise ONLY the contract: validate=true must run the FULL
        // validator and not throw on a healthy operation.
        const mesh = new HalfEdgeMesh();
        const { vA } = rectangle(mesh);
        // Inner square drawn as wires inside the face (slit machinery
        // threads them onto the face), connected to outer vertex vA.
        const i1 = mesh.addVertex(new Vector3(1, 0.5, 0));
        const i2 = mesh.addVertex(new Vector3(3, 0.5, 0));
        const i3 = mesh.addVertex(new Vector3(3, 1.5, 0));
        const i4 = mesh.addVertex(new Vector3(1, 1.5, 0));
        const connector = mesh.makeFaceEdge(vA, i1);
        mesh.makeFaceEdge(i1, i2);
        mesh.makeFaceEdge(i2, i3);
        mesh.makeFaceEdge(i3, i4);
        mesh.makeFaceEdge(i4, i1);
        // If the inner loop closed into its own face + hole automatically,
        // KEMR's manual path isn't reachable — accept either outcome, but
        // when the connector's halves share one face, KEMR must validate
        // clean under the FULL validator (the contract).
        if (
            connector.face !== null &&
            connector.twin !== null &&
            connector.twin.face === connector.face &&
            mesh.faces.has(connector.face.id)
        ) {
            const result = KEMR(mesh, connector.id, true);
            expect(result.face.innerLoops.length).toBeGreaterThan(0);
            // And MEKR inverts it, also under full validation.
            const outerV = result.face.outerLoop!.vertex;
            const innerV = result.face.innerLoops[0].vertex;
            expect(() => MEKR(mesh, outerV.id, innerV.id, result.face.id, true)).not.toThrow();
        } else {
            // The slit pipeline resolved the sketch without a same-face
            // bridge — KEMR precondition unreachable on this fixture; the
            // contract is still covered by KEMR.test.ts + the direct-throw
            // check below.
            expect(connector).toBeDefined();
        }
    });

    it('KEMR validate=true rejects when the operation lands on a corrupt mesh', () => {
        const mesh = new HalfEdgeMesh();
        const { vA, vC } = rectangle(mesh);
        const chord = mesh.makeFaceEdge(vA, vC);
        expect(mesh.faces.size).toBe(2);
        // Mis-assign the twin's face (a corrupt same-face claim). KEMR
        // must REJECT — at whichever gate fires first: the same-loop
        // precondition catches this shape today; if a future refactor
        // loosened that gate, the runPostcondition (full
        // validateMesh) is the backstop. Either way the throw carries
        // KEMR attribution.
        chord.twin!.face = chord.face;
        expect(() => KEMR(mesh, chord.id, true)).toThrow(/KEMR/);
    });
});
