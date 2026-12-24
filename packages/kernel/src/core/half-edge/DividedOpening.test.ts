/**
 * Ruled 2026-12-24: a line across an opening that several faces share (a
 * window frame with lines at its corners, a bar across the window) fills
 * every part of the opening, whichever was drawn first; an opening of one
 * face stays open (ADR-108 K9 row 2).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { loadKernel } from '../kernelLoad';
import { loadRailSweep } from '../scene/railSweepLoader';
import { Vector3 } from '../math/linear';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';
import { setEngineTally } from '../arrangement/EngineTally';
import { resolveDrawVertex } from '../controller/DrawCommit';
import { replayFuzz3D } from './limitations/shared.testutil';
import type { HalfEdgeMesh } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';

beforeAll(async () => { await loadKernel(); await loadRailSweep(); }, 60000);

type P = readonly [number, number];
type Line = readonly [P, P];
const OUTER: P[] = [[0, 0], [4, 0], [4, 5], [0, 5]];
const INNER: P[] = [[1, 1], [3, 1], [3, 4], [1, 4]];
const JOINTS: Line[] = OUTER.map((p, i) => [p, INNER[i]]);
const BAR: Line = [[1, 2.5], [3, 2.5]];
const DIAGONAL: Line = [[1, 1], [3, 4]];
const POST: Line = [[2, 1], [2, 2.5]];

/** A frame: a 4 × 5 slab with a window through it. */
const frame = (): HalfEdgeMesh => replayFuzz3D([0, 0], [4, 5, 1], [{ op: 'rect', r: [1, 1, 3, 4] }, { op: 'punch', rect: 0 }]);

function draw(mesh: HalfEdgeMesh, lines: readonly Line[]): void {
    const at = (p: P) => resolveDrawVertex(mesh, new Vector3(p[0], p[1], 1));
    for (const [a, b] of lines) {
        const tally: string[] = [];
        setEngineTally((e) => tally.push(e));
        sketchDrawSegment(mesh, at(a), at(b));
        setEngineTally(null);
        expect(tally).toContain('draw:routed');
    }
    expect(validateMesh(mesh)).toEqual([]);
}

/** The corners of each face on the frame's top, in one order whatever was drawn first. */
function topFaces(mesh: HalfEdgeMesh): string[] {
    const read = (which: 'outer' | number, f: Parameters<HalfEdgeMesh['getFaceVertices']>[0]) => {
        const ps = mesh.getFaceVertices(f, which).map((v) => `${v.position.x},${v.position.y}`);
        const s = ps.indexOf([...ps].sort()[0]);
        return [...ps.slice(s), ...ps.slice(0, s)].join(' ');
    };
    return [...mesh.faces.values()]
        .filter((f) => mesh.getFaceVertices(f).every((v) => Math.abs(v.position.z - 1) < 1e-9))
        .map((f) => [read('outer', f), ...f.innerLoops.map((_, i) => read(i, f)).sort()].join(' / ')).sort();
}

/** The faces lying in the window. */
const panes = (mesh: HalfEdgeMesh) => topFaces(mesh).filter((f) => f.split(/ \/ | /).every((p) => {
    const [x, y] = p.split(',').map(Number);
    return x >= 1 && x <= 3 && y >= 1 && y <= 4;
}));

function orders<T>(xs: readonly T[]): T[][] {
    return xs.length < 2 ? [[...xs]] : xs.flatMap((x, i) => orders([...xs.slice(0, i), ...xs.slice(i + 1)]).map((r) => [x, ...r]));
}

describe('a line across an opening several faces share', () => {
    it.each([['a bar', BAR], ['a diagonal', DIAGONAL]] as const)('%s: both parts fill, in every order with the joints', (_name, line) => {
        let first: string[] | null = null;
        for (const lines of orders([...JOINTS, line])) {
            const mesh = frame();
            draw(mesh, lines);
            expect(panes(mesh)).toHaveLength(2);
            first ??= topFaces(mesh);
            expect(topFaces(mesh)).toEqual(first);
            expect(first).toHaveLength(6);
        }
    }, 120000);

    it('two joints are enough: two faces share the opening', () => {
        for (const [i, j] of [[0, 3], [0, 1], [0, 2]]) {
            for (const lines of orders([JOINTS[i], JOINTS[j], BAR])) {
                const mesh = frame();
                draw(mesh, lines);
                expect(panes(mesh)).toHaveLength(2);
                expect(topFaces(mesh)).toHaveLength(4);
            }
        }
    });

    it('without joints, or with one, the opening is one face\'s and stays open', () => {
        for (const lines of [[BAR], [JOINTS[0], BAR], [BAR, JOINTS[0]], [DIAGONAL], [DIAGONAL, JOINTS[0]]]) {
            const mesh = frame();
            draw(mesh, lines);
            expect(panes(mesh)).toEqual([]);
        }
    });

    it('a bent bar, two lines that meet in the opening: the same as a straight one, in every order', () => {
        const BENT: Line[] = [[[1, 2.5], [2, 2.2]], [[2, 2.2], [3, 2.5]]];
        for (const [i, j] of [[0, 3], [0, 2]]) {
            for (const lines of orders([JOINTS[i], JOINTS[j], ...BENT])) {
                const mesh = frame();
                draw(mesh, lines);
                expect(panes(mesh)).toHaveLength(2);
                expect(topFaces(mesh)).toHaveLength(4);
            }
        }
        for (const lines of orders([JOINTS[0], ...BENT])) {
            const mesh = frame();
            draw(mesh, lines);
            expect(panes(mesh)).toEqual([]);
        }
    }, 60000);

    it('a bar and a post: three parts fill', () => {
        for (const lines of [[...JOINTS, BAR, POST], [BAR, POST, ...JOINTS], [JOINTS[0], BAR, JOINTS[1], POST, JOINTS[2], JOINTS[3]]]) {
            const mesh = frame();
            draw(mesh, lines);
            expect(panes(mesh)).toHaveLength(3);
        }
    });
});
