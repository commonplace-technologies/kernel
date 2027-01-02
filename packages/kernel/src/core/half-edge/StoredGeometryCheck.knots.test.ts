// The load check's reading of stored knots: a knot list that goes back,
// and a stored NURBS surface whose knot lists are not clamped, are the
// wrong length or span nothing. One case for each end of each list and
// for each direction, so a check that looked at one end or one direction
// only would fail here.
//
// The surface is written by the kernel and then edited as saved data, as
// a file from elsewhere would arrive.
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { loadMesh } from './MeshDocument';
import { writtenGeometryProblem } from './StoredGeometryCheck';

interface StoredSurface {
    kind: string;
    countU?: unknown; countV?: unknown; degreeU?: unknown; degreeV?: unknown;
    controls: number[][]; weights: number[]; knotsU: unknown; knotsV: unknown;
}
type Saved = { vertices: unknown[]; halfEdges: Array<Record<string, unknown>>; faces: Array<{ id: string; surface: StoredSurface }> };

/** A saved model of one flat NURBS face: 5 × 4 controls, one knot inside `u`. */
function saved(): Saved {
    const mesh = new HalfEdgeMesh();
    const controls: Vector3[] = [];
    const weights: number[] = [];
    for (let i = 0; i < 5; i++) {
        for (let j = 0; j < 4; j++) {
            controls.push(new Vector3(i, j, 0));
            weights.push(1);
        }
    }
    const face = mesh.makeNurbsSurfaceBicubicFace({ degreeU: 3, degreeV: 3, controls, weights, uCount: 5, vCount: 4, knotsU: [0, 0, 0, 0, 0.5, 1, 1, 1, 1], knotsV: [0, 0, 0, 0, 1, 1, 1, 1] });
    if (!face) throw new Error('the NURBS face was not built');
    return JSON.parse(JSON.stringify(mesh.toJSON())) as Saved;
}

/** What the load check says of the saved face after `edit`, or `null`. */
function problem(edit: (s: StoredSurface) => void): string | null {
    const doc = saved();
    edit(doc.faces[0].surface);
    return writtenGeometryProblem(doc as unknown as Record<string, unknown>);
}

const holds = (value: string) => new RegExp(`^The surface of face \\S+ holds ${value.replace(/[\\^$.*+?()[\]{}|-]/g, '\\$&')} where it needs a finite number in range`);
const LEFT_OUT = /^The surface of face \S+ leaves out a number it needs/;

describe('the load check: a stored NURBS surface as the kernel writes it', () => {
    it('has the shape these tests edit, and loads', () => {
        const doc = saved();
        expect(doc.faces[0].surface).toMatchObject({ countU: 5, countV: 4, knotsU: [0, 0, 0, 0, 0.5, 1, 1, 1, 1], knotsV: [0, 0, 0, 0, 1, 1, 1, 1] });
        expect(doc.faces[0].surface.degreeU).toBeUndefined();
        expect(problem(() => {})).toBeNull();
        expect(loadMesh(doc).ok).toBe(true);
    });
});

describe('the load check: a knot list that goes back', () => {
    it.each([
        ['at the second knot', [0.5, 0, 0, 0, 0.5, 1, 1, 1, 1], '0'],
        ['inside', [0, 0, 0, 0, 0.5, 0.25, 1, 1, 1], '0.25'],
        ['at the last knot', [0, 0, 0, 0, 0.5, 1, 1, 1, 0.75], '0.75'],
    ])('is refused %s, naming the knot that went back', (_where, knots, value) => {
        expect(problem((s) => { s.knotsU = knots; })).toMatch(holds(value));
    });

    it('is refused in the other direction too', () => {
        expect(problem((s) => { s.knotsV = [0, 0, 0, 0, 1, 1, 1, 0.5]; })).toMatch(holds('0.5'));
    });

    it('is refused in a list named `knots`, which a curve holds', () => {
        const doc = saved();
        doc.halfEdges[0].curve = { type: 'made-up', knots: [0, 0, 0, 0, 0.5, 0.4, 1, 1, 1, 1] };
        expect(writtenGeometryProblem(doc as unknown as Record<string, unknown>)).toMatch(/^The curve of half-edge \S+ holds 0\.4 where it needs a finite number in range/);
    });

    it('is not asked of a list under another name: weights may fall', () => {
        expect(problem((s) => { s.weights[0] = 2; })).toBeNull();
    });
});

describe('the load check: the number of knots in a stored NURBS surface', () => {
    it.each([
        ['one knot short in u', (s: StoredSurface) => { s.knotsU = [0, 0, 0, 0, 1, 1, 1, 1]; }],
        ['one knot over in u', (s: StoredSurface) => { s.knotsU = [0, 0, 0, 0, 0.25, 0.5, 1, 1, 1, 1]; }],
        ['one knot short in v', (s: StoredSurface) => { s.knotsV = [0, 0, 0, 0, 1, 1, 1]; }],
        ['one knot over in v', (s: StoredSurface) => { s.knotsV = [0, 0, 0, 0, 0.5, 1, 1, 1, 1]; }],
        ['one control row more than the knots serve in u', (s: StoredSurface) => { s.countU = 6; }],
        ['one control row fewer than the knots serve in v', (s: StoredSurface) => { s.countV = 3; }],
    ])('refuses %s', (_name, edit) => {
        expect(problem(edit)).toMatch(LEFT_OUT);
    });

    it('reads a written degree in place of 3', () => {
        // Degree 2 with five controls takes eight knots, clamped three deep.
        expect(problem((s) => { s.degreeU = 2; s.knotsU = [0, 0, 0, 0.25, 0.5, 1, 1, 1]; })).toBeNull();
        expect(problem((s) => { s.degreeU = 2; })).toMatch(LEFT_OUT);
        expect(problem((s) => { s.degreeV = 1; s.knotsV = [0, 0, 0.25, 0.5, 1, 1]; })).toBeNull();
        expect(problem((s) => { s.degreeV = 1; })).toMatch(LEFT_OUT);
    });

    it('reads a degree that is not a number as 3', () => {
        expect(problem((s) => { s.degreeU = '2'; })).toBeNull();
    });

    it('leaves a direction with no count alone, and still checks the other', () => {
        expect(problem((s) => { delete s.countU; s.knotsU = [0, 0, 1, 1]; })).toBeNull();
        expect(problem((s) => { delete s.countU; s.knotsU = [0, 0, 1, 1]; s.knotsV = [0, 0, 0, 0, 1, 1, 1]; })).toMatch(LEFT_OUT);
        expect(problem((s) => { s.countV = '4'; s.knotsV = [0, 0, 1, 1]; })).toBeNull();
    });
});

describe('the load check: knots that are not clamped', () => {
    it.each([
        ['the first knot apart', 'knotsU', [-1, 0, 0, 0, 0.5, 1, 1, 1, 1], '-1'],
        ['the fourth knot apart', 'knotsU', [0, 0, 0, 0.25, 0.5, 1, 1, 1, 1], '0.25'],
        ['the fourth knot from the end apart', 'knotsU', [0, 0, 0, 0, 0.5, 0.75, 1, 1, 1], '0.75'],
        ['the last knot apart', 'knotsU', [0, 0, 0, 0, 0.5, 1, 1, 1, 2], '2'],
        ['the first knot apart in v', 'knotsV', [-1, 0, 0, 0, 1, 1, 1, 1], '-1'],
        ['the last knot apart in v', 'knotsV', [0, 0, 0, 0, 1, 1, 1, 2], '2'],
    ] as const)('refuses %s, naming it', (_name, key, knots, value) => {
        expect(problem((s) => { s[key] = [...knots]; })).toMatch(holds(value));
    });

    it('names the knot unlike most of its end, wherever it stands', () => {
        // Three of the first four are 0.25: the 0 is the odd one.
        expect(problem((s) => { s.knotsU = [0, 0.25, 0.25, 0.25, 0.5, 1, 1, 1, 1]; })).toMatch(holds('0'));
        // Two and two: the first pair stands, the later one is named.
        expect(problem((s) => { s.knotsU = [0, 0, 0.25, 0.25, 0.5, 1, 1, 1, 1]; })).toMatch(holds('0.25'));
        expect(problem((s) => { s.knotsU = [0, 0, 0, 0, 0.5, 0.75, 0.75, 1, 1]; })).toMatch(holds('1'));
    });

    it('checks the start before the end', () => {
        expect(problem((s) => { s.knotsU = [0, 0, 0, 0.25, 0.5, 0.75, 1, 1, 1]; })).toMatch(holds('0.25'));
    });

    it('takes the clamp as deep as the written degree', () => {
        // Degree 2 looks at three knots at each end, not four.
        expect(problem((s) => { s.degreeU = 2; s.knotsU = [0, 0, 0.25, 0.5, 0.75, 1, 1, 1]; })).toMatch(holds('0.25'));
        expect(problem((s) => { s.degreeU = 2; s.knotsU = [0, 0, 0, 0.5, 0.75, 0.75, 1, 1]; })).toMatch(holds('0.75'));
    });
});

describe('the load check: knots that span nothing', () => {
    it('refuses a list whose every knot is one number, in either direction', () => {
        expect(problem((s) => { s.countU = 4; s.knotsU = [2, 2, 2, 2, 2, 2, 2, 2]; })).toMatch(holds('2'));
        expect(problem((s) => { s.knotsV = [0, 0, 0, 0, 0, 0, 0, 0]; })).toMatch(holds('0'));
    });
});

describe('the load check: loadMesh gives the same refusal', () => {
    it('refuses the surface as unreadable, with the sentence', () => {
        const doc = saved();
        doc.faces[0].surface.knotsU = [0, 0, 0, 0.25, 0.5, 1, 1, 1, 1];
        const result = loadMesh(doc);
        expect(result.ok).toBe(false);
        if (!result.ok) {
            expect(result.error.code).toBe('unreadable');
            expect(result.error.message).toMatch(holds('0.25'));
        }
    });
});
