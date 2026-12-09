/**
 * ADR-041(b), amended 2026-11-13 (ruling): a vertex is as wide as
 * the widest trim at it, whatever face that trim's edge borders, and a
 * cut's vertex on a tolerant edge lends that tube to its seam partner on
 * the other solid. NIST CTC 02 AP242-e2, the corpus box subtract: two cut
 * curves solved on the two faces of an imported edge meet up to 1e-6
 * apart inside its 1.3e-6 tube, and the cutter's vertex there had no tube
 * to cover them (validator rule 28, the imprint refused `invalid`).
 *
 * And a grid-kind face kept as a `trimmed-patch` once an edge of it is
 * split records the deviation its boundary already had (`GridBoundaryTrim`):
 * CTC 02's uncut neighbor stood 1.6e-8 off at its vertices, and rule
 * 27(b) held it to 2e-10 once it was a `trimmed-patch`.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import { vertexTubes, type ParametricTrimCurve } from './ParametricTrim';
import { lendSeamTubes } from './SolidImprint';
import { recordBoundaryTrims } from './GridBoundaryTrim';
import { validateMesh } from './MeshValidator';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import type { NurbsSurfaceBicubic } from '../math/NurbsSurfaceMath';
import type { TrimmedPatchFaceSurface } from './FaceSurface';

beforeAll(async () => { await loadDevelopedArcEvaluator(); });

const trimOf = (tolerance: number): ParametricTrimCurve => ({
    type: 'parametric-rational-bezier-cubic',
    pieces: [{ controls: [[0, 0], [1 / 3, 0], [2 / 3, 0], [1, 0]], weights: [1, 1, 1, 1] }],
    tolerance,
});

/** A unit cube's half-edge from `p` to `q`. */
const along = (m: HalfEdgeMesh, p: Vector3, q: Vector3): HalfEdge =>
    [...m.halfEdges.values()].find((h) => h.twin!.vertex.position.equals(p) && h.vertex.position.equals(q))!;

function cube(): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    addCuboidShell(m, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
    return m;
}

describe('vertexTubes', () => {
    it('gives both ends of a trimmed half-edge its tolerance, the widest where two meet', () => {
        const m = cube();
        const o = new Vector3(0, 0, 0), x = new Vector3(1, 0, 0), y = new Vector3(0, 1, 0);
        along(m, o, x).paramTrim = trimOf(2e-6);
        along(m, y, o).paramTrim = trimOf(5e-6);
        const tubes = vertexTubes(m);
        const at = (p: Vector3) => [...tubes].find(([v]) => v.position.equals(p))?.[1];
        expect(at(o)).toBe(5e-6);
        expect(at(x)).toBe(2e-6);
        expect(at(y)).toBe(5e-6);
        expect(at(new Vector3(1, 1, 1))).toBeUndefined();
    });

    it('adds a lent tube, keeping the wider', () => {
        const m = cube();
        const o = new Vector3(0, 0, 0), x = new Vector3(1, 0, 0);
        along(m, o, x).paramTrim = trimOf(2e-6);
        const vo = along(m, o, x).twin!.vertex, vz = along(m, new Vector3(0, 0, 1), o).twin!.vertex;
        const tubes = vertexTubes(m, new Map([[vo, 1e-6], [vz, 3e-6]]));
        expect(tubes.get(vo)).toBe(2e-6);
        expect(tubes.get(vz)).toBe(3e-6);
    });
});

describe('lendSeamTubes', () => {
    it('lends a vertex the tube of its tolerant edges when it stores no tolerance of its own (ADR-126 D8)', () => {
        const a = cube(), b = cube();
        const o = new Vector3(0, 0, 0), x = new Vector3(1, 0, 0), z = new Vector3(0, 0, 1);
        const ha = along(a, o, x), hb = along(b, x, o);
        // A tolerant edge of A's at o, not the seam: an imported part's
        // edge the seam ends on.
        const hz = along(a, z, o);
        hz.tol = hz.twin!.tol = 6e-6;
        const lent = lendSeamTubes(a, b, [{ a: ha, b: hb, curve: ha.curve }]);
        expect(lent.b.get(hb.vertex)).toBe(3e-6);
        expect(lent.b.get(hb.twin!.vertex)).toBeUndefined();
    });

    it('lends a seam vertex its partner\'s tube, each way', () => {
        const a = cube(), b = cube();
        const o = new Vector3(0, 0, 0), x = new Vector3(1, 0, 0);
        const ha = along(a, o, x), hb = along(b, x, o);
        ha.paramTrim = trimOf(4e-6);
        const lent = lendSeamTubes(a, b, [{ a: ha, b: hb, curve: ha.curve }]);
        expect([...lent.b.values()]).toEqual([4e-6, 4e-6]);
        expect(new Set(lent.b.keys())).toEqual(new Set([hb.vertex, hb.twin!.vertex]));
        expect(lent.a.size).toBe(0);
    });
});

/** A flat bicubic patch over the unit square, z = 0: `u` along x, `v` along y. */
function flatPatch(): NurbsSurfaceBicubic {
    const controls: Vector3[] = [], weights: number[] = [];
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) { controls.push(new Vector3(i / 3, j / 3, 0)); weights.push(1); }
    return { degreeU: 3, degreeV: 3, countU: 4, countV: 4, controls, weights, knotsU: [0, 0, 0, 0, 1, 1, 1, 1], knotsV: [0, 0, 0, 0, 1, 1, 1, 1] };
}

/** The unit square as one face on {@link flatPatch}, its corner (1, 1) raised by `lift`. */
function square(lift: number): { mesh: HalfEdgeMesh; face: Face } {
    const mesh = new HalfEdgeMesh();
    const a = mesh.addVertex(new Vector3(0, 0, 0));
    const b = mesh.makeEdgeVertex(a, new Vector3(1, 0, 0)).vertex;
    const c = mesh.makeEdgeVertex(b, new Vector3(1, 1, lift)).vertex;
    const d = mesh.makeEdgeVertex(c, new Vector3(0, 1, 0)).vertex;
    mesh.makeFaceEdge(d, a);
    const face = [...mesh.faces.values()].find((f) => mesh.getFaceHalfEdges(f, 'outer').length === 4)!;
    const patch = { kind: 'nurbs-surface-bicubic', surface: flatPatch() } as TrimmedPatchFaceSurface['patch'];
    face.surface = { kind: 'trimmed-patch', patch, reversed: false };
    return { mesh, face };
}

const offSurface = (mesh: HalfEdgeMesh) => validateMesh(mesh).filter((e) => /boundary vertex .* off the face's surface/.test(e));

describe('recordBoundaryTrims', () => {
    it('records the tube of the two edges at a corner standing off the surface, and the corner then validates', () => {
        const { mesh, face } = square(1e-7);
        expect(offSurface(mesh)).toHaveLength(1);
        const patch = (face.surface as TrimmedPatchFaceSurface).patch;
        expect(recordBoundaryTrims(mesh, face, patch)).toBe(2);
        const given = mesh.getFaceHalfEdges(face, 'outer').filter((h) => h.paramTrim);
        for (const h of given) {
            expect(h.vertex.position.z + h.twin!.vertex.position.z).toBe(1e-7);
            expect(h.paramTrim!.tolerance).toBeGreaterThan(0.9e-7);
            expect(h.paramTrim!.tolerance).toBeLessThan(1.1e-7);
        }
        expect(offSurface(mesh)).toEqual([]);
    });

    it('gives none where the boundary lies on the surface', () => {
        const { mesh, face } = square(0);
        expect(recordBoundaryTrims(mesh, face, (face.surface as TrimmedPatchFaceSurface).patch)).toBe(0);
    });

    it('gives none past what rule 27(c) lets an edge stand off (the corner a hundredth of the patch off)', () => {
        const { mesh, face } = square(1e-2);
        expect(recordBoundaryTrims(mesh, face, (face.surface as TrimmedPatchFaceSurface).patch)).toBe(0);
    });
});
