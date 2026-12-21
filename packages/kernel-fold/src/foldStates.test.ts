/**
 * FOLD files from outside: the FOLD specification's own examples, and the
 * shapes the FOLD tools write (Rabbit Ear and Origami Simulator write a
 * crease pattern followed by its folded form as coordinates, or the folded
 * form alone). Each folded state a file records is read as a fold step,
 * and the kernel's placement of that step puts the vertices where the file
 * does.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { kernelQuery } from '@commonplace-technologies/kernel/step-support';
import { validateMesh } from '@commonplace-technologies/kernel/step-support';
import { meshVerbContext } from '@commonplace-technologies/kernel/step-support';
import { fold } from '../../kernel/src/core/verbs/foldVerb';
import { placeStep, storedFoldSteps } from '@commonplace-technologies/kernel/step-support';
import { largestPanel } from '@commonplace-technologies/kernel/step-support';
import { readFold, writeFold } from './foldApi';
import type { FoldDocument } from './FoldFile';
import { anglesFromCoords, developFaces, keepsFaceShapes, splitCrossings } from './foldStates';
import '../../kernel/src/core/arrangement/ArrangementFaceSync';
import { meshOf } from '../../kernel/src/core/half-edge/ModelTable';

const SPEC = join(__dirname, '../../../test-models/import/fold');
const spec = (name: string) => readFileSync(join(SPEC, `${name}.fold`), 'utf8');

type P = [number, number, number];
/** A unit square creased on its diagonal 0–2: faces [0,1,2] and [0,2,3]. */
const square = { faces: [[0, 1, 2], [0, 2, 3]], edges: [[0, 1], [1, 2], [2, 3], [3, 0], [0, 2]] as [number, number][] };
/** The square with corner 3 turned `deg` about the diagonal, towards the front (+z) for positive. */
const turned = (deg: number): P[] => {
    const t = (deg * Math.PI) / 180;
    // Corner 3 at (0, 1): its offset from the diagonal is (−½, ½); turning it about the diagonal lifts it.
    const off = Math.SQRT1_2;
    return [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0.5 - 0.5 * Math.cos(t), 0.5 + 0.5 * Math.cos(t), off * Math.sin(t)]];
};

/**
 * The largest distance between the kernel's placement of each step and
 * the coordinates the file records for it, after the best translation and
 * rotation (Horn's quaternion method is overkill here: the ground panel
 * stays where the sheet lies flat, so the file's state is compared after
 * moving three of its corners onto the sheet's, by a rigid frame built on
 * them), over the sheet's size.
 */
async function stepMisses(text: string): Promise<number[]> {
    const doc = JSON.parse(text) as FoldDocument;
    const read = await readFold(text);
    if (!read.ok) throw new Error(read.error.message);
    const q = kernelQuery(meshOf(read.model));
    const stored = storedFoldSteps(q, q.faceIds());
    if (!stored.ok) throw new Error(stored.reason);
    return stored.steps.map((step, k) => {
        const pos = placeStep(stored.sheet, largestPanel(q, stored.sheet), step)!;
        const at = new Map(stored.sheet.vertexIds.map((id, i) => [id, [pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]] as P]));
        const frame = read.stepFrames[k] === 0 ? doc : doc.file_frames![read.stepFrames[k] - 1];
        const want = frame.vertices_coords!.map((p) => [p[0], p[1], p[2] ?? 0] as P);
        const pairs = read.vertexIds.flatMap((id, i) => (id && at.get(id) ? [[at.get(id)!, want[i]] as [P, P]] : []));
        return rigidMiss(pairs);
    });
}

/** Distances kept: every pair's distance in the placed state against the file's, scaled, over the size. */
function rigidMiss(pairs: [P, P][]): number {
    const d = (p: P, q: P) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
    let sa = 0, sb = 0, size = 0;
    for (let i = 0; i < pairs.length; i++) for (let j = i + 1; j < pairs.length; j++) {
        sa += d(pairs[i][0], pairs[j][0]); sb += d(pairs[i][1], pairs[j][1]); size = Math.max(size, d(pairs[i][0], pairs[j][0]));
    }
    const s = sa / sb;
    let worst = 0;
    for (let i = 0; i < pairs.length; i++) for (let j = i + 1; j < pairs.length; j++) {
        worst = Math.max(worst, Math.abs(d(pairs[i][0], pairs[j][0]) - s * d(pairs[i][1], pairs[j][1])));
    }
    return worst / size;
}

describe('fold angles read off a folded state', () => {
    it('signs them as FOLD does: positive is a valley, towards the faces\' front', async () => {
        for (const deg of [30, 90, 150, -30, -90, -150]) {
            const a = anglesFromCoords(turned(deg), square.faces, square.edges, ['B', 'B', 'B', 'B', 'U']);
            expect(a![4]).toBeCloseTo(deg, 9);
            expect(a!.slice(0, 4)).toEqual([null, null, null, null]);
        }
    });

    it('takes a crease folded shut from its assignment, and gives up when it has none', async () => {
        expect(anglesFromCoords(turned(180), square.faces, square.edges, ['B', 'B', 'B', 'B', 'V'])![4]).toBe(180);
        expect(anglesFromCoords(turned(-180), square.faces, square.edges, ['B', 'B', 'B', 'B', 'M'])![4]).toBe(-180);
        expect(anglesFromCoords(turned(180), square.faces, square.edges, ['B', 'B', 'B', 'B', 'U'])).toBeUndefined();
    });

    it('knows a frame that changes a face\'s shape is no folded state', async () => {
        const flat = turned(0);
        expect(keepsFaceShapes(flat, turned(90), square.faces)).toBe(true);
        const pulled = turned(90).map((p, i) => (i === 3 ? [p[0], p[1], p[2] * 1.1] : p));
        expect(keepsFaceShapes(flat, pulled, square.faces)).toBe(false);
    });
});

describe('a folded state developed into the plane', () => {
    it('lays a folded square flat, every face counter-clockwise and the same shape', async () => {
        const flat = developFaces(turned(120), square.faces)!;
        expect(flat).not.toBeNull();
        expect(keepsFaceShapes(turned(0), flat.map(([x, y]) => [x, y, 0]), square.faces)).toBe(true);
        for (const f of square.faces) {
            let area = 0;
            f.forEach((v, k) => { const p = flat[v], q = flat[f[(k + 1) % f.length]]; area += p[0] * q[1] - q[0] * p[1]; });
            expect(area).toBeGreaterThan(0);
        }
    });

    it('refuses a cone (the faces round a corner add to 270°) and faces in two pieces', async () => {
        const cone: P[] = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1], [0.5, 0.5, 0]];
        expect(developFaces(cone, [[0, 4, 1], [0, 2, 4], [0, 3, 2], [0, 1, 3]])).toBeNull();
        expect(developFaces([[0, 0, 0], [1, 0, 0], [0, 1, 0], [5, 0, 0], [6, 0, 0], [5, 1, 0]], [[0, 1, 2], [3, 4, 5]])).toBeNull();
    });
});

describe('a file of crossing lines', () => {
    it('splits them where they cross and where one ends on another', async () => {
        // A square's sides and both diagonals: the diagonals cross at the middle.
        const coords = [[0, 0], [1, 0], [1, 1], [0, 1]];
        const edges: [number, number][] = [[0, 1], [1, 2], [2, 3], [3, 0], [0, 2], [1, 3]];
        const s = splitCrossings(coords, edges, 1e-9);
        expect(s.coords).toHaveLength(5);
        expect(s.coords[4]).toEqual([0.5, 0.5]);
        expect(s.edges).toHaveLength(8);
        expect(s.from.filter((f) => f === 4)).toHaveLength(2);
        const read = await readFold(JSON.stringify({ file_spec: 1.1, frame_unit: 'mm', vertices_coords: coords, edges_vertices: edges, edges_assignment: ['B', 'B', 'B', 'B', 'V', 'M'] }));
        if (!read.ok) throw new Error(read.error.message);
        expect(kernelQuery(meshOf(read.model)).faceIds()).toHaveLength(4);
        expect(read.ledger.some((l) => l.subject === 'edges' && /split where they meet, into 8 edges/.test(l.detail))).toBe(true);
    });
});

describe('the FOLD specification\'s examples', () => {
    it('reads each as a valid sheet, every face it lists a face', async () => {
        for (const [name, faces, steps] of [['simple', 4, 1], ['diagonal-cp', 2, 0], ['diagonal-folded', 2, 1], ['squaretwist', 9, 1], ['box', 42, 1]] as const) {
            const read = await readFold(spec(name));
            if (!read.ok) throw new Error(`${name}: ${read.error.message}`);
            expect(kernelQuery(meshOf(read.model)).faceIds(), name).toHaveLength(faces);
            expect(read.foldStepCount, name).toBe(steps);
            expect(validateMesh(meshOf(read.model), '+1', { expectClosed: false }), name).toEqual([]);
            expect(read.vertexIds.every((id) => id !== null), name).toBe(true);
        }
    });

    it('reads a folded key frame laid flat, with the folded state as its first step', async () => {
        const read = await readFold(spec('diagonal-folded'));
        if (!read.ok) throw new Error(read.error.message);
        // Laid flat: the two triangles side by side, not stacked.
        const q = kernelQuery(meshOf(read.model));
        const zs = q.vertexIds().map((id) => q.position(id)![2]);
        expect(Math.max(...zs) - Math.min(...zs)).toBeLessThan(1e-12);
        expect(q.vertexIds()).toHaveLength(4);
        expect(read.stepFrames).toEqual([0]);
        expect(read.ledger.some((l) => l.subject === 'folded state' && /developed into the plane/.test(l.detail))).toBe(true);
    });

    it('places each folded state where the file has it', async () => {
        for (const name of ['simple', 'diagonal-folded', 'squaretwist', 'box']) {
            for (const miss of await stepMisses(spec(name))) expect(miss, name).toBeLessThan(1e-5);
        }
    });

    it('refuses to fold the square twist to its state with Fold, from flat', async () => {
        const read = await readFold(spec('squaretwist'));
        if (!read.ok) throw new Error(read.error.message);
        const r = await fold(meshVerbContext(meshOf(read.model)), { faceIds: kernelQuery(meshOf(read.model)).faceIds(), step: 1 });
        // A square twist is not rigidly foldable from flat (its panels bend
        // on the way): Fold refuses it rather than stop partway.
        expect(r.ok).toBe(false);
        if (!r.ok) expect(r.error?.code).toBe('no-rigid-path');
    });

    it('writes each back as a file that reads back the same', async () => {
        for (const name of ['simple', 'diagonal-cp', 'diagonal-folded', 'squaretwist', 'box']) {
            const read = await readFold(spec(name));
            if (!read.ok) throw new Error(read.error.message);
            const w = writeFold(meshOf(read.model), { units: 'mm' });
            if (!w.ok) throw new Error(`${name}: ${w.error.message}`);
            const back = await readFold(w.text);
            if (!back.ok) throw new Error(back.error.message);
            expect(kernelQuery(meshOf(back.model)).faceIds().length, name).toBe(kernelQuery(meshOf(read.model)).faceIds().length);
            expect(back.foldStepCount, name).toBe(read.foldStepCount);
        }
    });
});

describe('the shapes FOLD tools write', () => {
    /** A 2 × 1 sheet halved by a crease on x = 1, its right half turned `deg` (FOLD's sign) as 3D coordinates. */
    const halves = (deg: number, assignment = deg < 0 ? 'M' : 'V'): FoldDocument => {
        const t = (deg * Math.PI) / 180;
        return {
            file_spec: 1.1,
            frame_classes: ['creasePattern'],
            frame_unit: 'mm',
            vertices_coords: [[0, 0], [1, 0], [2, 0], [2, 1], [1, 1], [0, 1]],
            edges_vertices: [[0, 1], [1, 2], [2, 3], [3, 4], [4, 5], [5, 0], [1, 4]],
            edges_assignment: ['B', 'B', 'B', 'B', 'B', 'B', assignment],
            faces_vertices: [[0, 1, 4, 5], [1, 2, 3, 4]],
            // A valley turns the right half up, towards the front.
            file_frames: [{
                frame_classes: ['foldedForm'], frame_parent: 0, frame_inherit: true,
                vertices_coords: [[0, 0, 0], [1, 0, 0], [1 + Math.cos(t), 0, Math.sin(t)], [1 + Math.cos(t), 1, Math.sin(t)], [1, 1, 0], [0, 1, 0]],
            }],
        };
    };

    it('reads a crease pattern followed by its folded form as coordinates (no angles) as one step', async () => {
        for (const deg of [60, -60, 135]) {
            const read = await readFold(JSON.stringify(halves(deg)));
            if (!read.ok) throw new Error(read.error.message);
            expect(read.foldStepCount).toBe(1);
            expect(read.stepFrames).toEqual([1]);
            for (const miss of await stepMisses(JSON.stringify(halves(deg)))) expect(miss).toBeLessThan(1e-9);
        }
    });

    it('settles a folded form whose faces are not quite rigid onto the nearest state, and says so', async () => {
        // A 2 × 2 square with a middle vertex, folded 90° (valley) along y = 1; the top-left
        // corner leaning a hair out of its face's plane, so the two halves of the fold line read different angles
        // and the loop round the middle does not close.
        const top = (x: number, d: number) => [x, 1, d];
        const doc: FoldDocument = {
            file_spec: 1.1, frame_unit: 'mm', frame_classes: ['creasePattern'],
            vertices_coords: [[0, 0], [1, 0], [2, 0], [2, 1], [2, 2], [1, 2], [0, 2], [0, 1], [1, 1]],
            edges_vertices: [[0, 1], [1, 2], [2, 3], [3, 4], [4, 5], [5, 6], [6, 7], [7, 0], [7, 8], [8, 3], [1, 8], [8, 5]],
            edges_assignment: ['B', 'B', 'B', 'B', 'B', 'B', 'B', 'B', 'V', 'V', 'F', 'F'],
            faces_vertices: [[0, 1, 8, 7], [1, 2, 3, 8], [8, 3, 4, 5], [7, 8, 5, 6]],
            file_frames: [{
                frame_classes: ['foldedForm'], frame_parent: 0, frame_inherit: true,
                vertices_coords: [[0, 0, 0], [1, 0, 0], [2, 0, 0], [2, 1, 0], top(2, 1), top(1, 1), [0, 1 + 1e-3, 1], [0, 1, 0], [1, 1, 0]],
            }],
        };
        const read = await readFold(JSON.stringify(doc));
        if (!read.ok) throw new Error(read.error.message);
        expect(read.foldStepCount).toBe(1);
        const moved = read.ledger.find((l) => l.subject === 'fold steps' && l.effect === 'changed');
        expect(moved?.detail).toMatch(/moved by up to [0-9.]+° to the nearest state the sheet can take/);
        const q = kernelQuery(meshOf(read.model));
        expect(storedFoldSteps(q, q.faceIds()).ok).toBe(true);
        expect((await stepMisses(JSON.stringify(doc)))[0]).toBeLessThan(1e-3);
    });

    it('does not read a frame that changes the faces\' shape as a step, and says why', async () => {
        const pulled = halves(90);
        pulled.file_frames![0].vertices_coords![2] = [1.5, 0, 0.5];
        const read = await readFold(JSON.stringify(pulled));
        if (!read.ok) throw new Error(read.error.message);
        expect(read.foldStepCount).toBe(0);
        expect(read.ledger.some((l) => l.subject === 'fold steps' && l.effect === 'lost' && /change the shape/i.test(l.detail))).toBe(true);
    });

    it('writes a sheet in two pieces as one file, the pieces side by side', async () => {
        const two = {
            file_spec: 1.1, frame_unit: 'mm',
            vertices_coords: [[0, 0], [1, 0], [1, 1], [0, 1], [3, 0], [4, 0], [4, 1], [3, 1]],
            edges_vertices: [[0, 1], [1, 2], [2, 3], [3, 0], [0, 2], [4, 5], [5, 6], [6, 7], [7, 4]],
            edges_assignment: ['B', 'B', 'B', 'B', 'V', 'B', 'B', 'B', 'B'],
            faces_vertices: [[0, 1, 2], [0, 2, 3], [4, 5, 6, 7]],
        };
        const read = await readFold(JSON.stringify(two));
        if (!read.ok) throw new Error(read.error.message);
        const w = writeFold(meshOf(read.model), { units: 'mm' });
        if (!w.ok) throw new Error(w.error.message);
        const doc = JSON.parse(w.text) as FoldDocument;
        expect(doc.faces_vertices).toHaveLength(3);
        expect(doc.edges_assignment!.filter((a) => a === 'V')).toHaveLength(1);
        const back = await readFold(w.text);
        expect(back.ok && kernelQuery(meshOf(back.model)).faceIds().length).toBe(3);
    });

    it('does not write a sheet that cannot lie flat, and says why', async () => {
        // Four faces round a corner adding to 270°: a cone, read as it is folded.
        const cone = {
            file_spec: 1.1, frame_unit: 'mm', frame_classes: ['foldedForm'],
            vertices_coords: [[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1], [0.5, 0.5, 0]],
            edges_vertices: [[1, 4], [4, 2], [2, 3], [3, 1], [0, 1], [0, 2], [0, 3], [0, 4]],
            edges_assignment: ['B', 'B', 'B', 'B', 'M', 'M', 'M', 'V'],
            faces_vertices: [[0, 4, 1], [0, 2, 4], [0, 3, 2], [0, 1, 3]],
        };
        const read = await readFold(JSON.stringify(cone));
        if (!read.ok) throw new Error(read.error.message);
        expect(read.ledger.some((l) => l.subject === 'folded state' && /do not develop/.test(l.detail))).toBe(true);
        const w = writeFold(meshOf(read.model));
        expect(w.ok).toBe(false);
        expect(w.ok ? '' : w.error.message).toMatch(/does not lie flat: the faces around one corner add to other than 360° \(by up to 90°\)/);
    });
});
