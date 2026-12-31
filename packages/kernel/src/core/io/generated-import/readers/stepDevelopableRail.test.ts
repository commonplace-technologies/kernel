/**
 * A paper face written to STEP comes back a paper face (ADR-134, "recognize, don't add"): the writer puts a
 * `developable-bezier` or `tangent-developable` face down as a B-spline surface of degree 3 by 1, and the reader
 * builds it again as a cut paper face or a tangent developable, so the flat pattern of the read-back face is
 * exact and the same size as the designed one's (to the chord budget the outlines are drawn within).
 */
import { describe, expect, it } from 'vitest';
import '../../../kernel';
import { HalfEdgeMesh } from '../../../half-edge/HalfEdgeMesh';
import { develop, offset, unfold } from '../../../kernelApi';
import { developableBrush } from '../../../verbs/developableVerb';
import { meshVerbContext } from '../../../commands/MeshHistory';
import { activeMesh } from '../../../verbs/VerbCore';
import { readStep, writeStep } from '../../../../../../kernel-step/src/stepApi';
import type { ImportNurbsSurface, Vec3 } from '../ImportIR';
import { developableRailsOf, tangentOf } from './stepDevelopableRail';
import { meshOf } from '../../../half-edge/ModelTable';
import { modelOf } from '../../../Model';

type P3 = [number, number, number];
type Ctx = ReturnType<typeof meshVerbContext>;

/** Every face's kind (with a cut paper face's source), and the flat pattern's exact pieces and their area. */
function read(mesh: HalfEdgeMesh) {
    const kinds = [...mesh.faces.values()].map((f) => f.surface.kind === 'trimmed-rail' ? `trimmed-rail:${f.surface.sourceKind}` : f.surface.kind).sort();
    const pattern = unfold(mesh, undefined, { exactOnly: true, connect: false });
    const pieces = pattern.islands.flatMap((i) => i.pieces);
    const shoelace = (l: readonly (readonly [number, number])[]) => Math.abs(l.reduce((s, p, k) => s + p[0] * l[(k + 1) % l.length][1] - l[(k + 1) % l.length][0] * p[1], 0)) / 2;
    const area = pieces.reduce((s, p) => s + shoelace(p.loops[0]) - p.loops.slice(1).reduce((h, l) => h + shoelace(l), 0), 0);
    return { kinds, refused: pattern.refused.length, exact: pieces.filter((p) => p.exact).length, pieces: pieces.length, area };
}

/** The model `make` builds, and what a STEP file of it reads back as. */
async function roundTrip(make: (ctx: Ctx) => Promise<{ ok: boolean }>) {
    const ctx = meshVerbContext(new HalfEdgeMesh());
    expect((await make(ctx)).ok).toBe(true);
    const designed = activeMesh(ctx);
    const back = await readStep(new TextEncoder().encode(writeStep([{ model: modelOf(designed) }], { name: 'panel' }).text));
    if (!back.ok) throw new Error('the STEP file did not read back');
    expect(back.bodies).toHaveLength(1);
    return { before: read(designed), after: read(meshOf(back.bodies[0].model)) };
}

/** Both outlines are drawn within the pattern's chord budget, each edge sampled its own way: their areas agree to that. */
const SAME_AREA = 1e-3;

const RAIL: P3[] = [[0, 0, 0], [1, 1, 0], [2, 1, 0.5], [3, 0, 1]];
const DIRECTRIX: [P3, P3, P3, P3] = [[0, 0, 3], [6, 0, 3], [6, 6, 4.5], [0, 6, 6]];

describe('a paper face through STEP', () => {
    it('reads a cut paper face back from a Developable Brush face (rails meeting at a point past the patch)', async () => {
        const apex = [1.5, 3, 5];
        const railB = RAIL.map((p) => p.map((x, k) => apex[k] + 0.5 * (x - apex[k])) as P3);
        const { before, after } = await roundTrip((ctx) => developableBrush(ctx, { railA: RAIL, railB } as never));
        expect(before.kinds).toEqual(['developable-bezier']);
        expect(after.kinds).toEqual(['trimmed-rail:developable-bezier']);
        expect(after).toMatchObject({ refused: 0, exact: 1, pieces: 1 });
        expect(Math.abs(after.area / before.area - 1)).toBeLessThan(SAME_AREA);
    });

    it('reads a tangent developable back as one, its edge of regression on its boundary', async () => {
        const { before, after } = await roundTrip((ctx) => develop(ctx, { kind: 'tangent', directrix: DIRECTRIX, nearDistance: 0, farDistance: 0.3 }));
        expect(after.kinds).toEqual(['tangent-developable']);
        expect(after).toMatchObject({ refused: 0, exact: 1, pieces: 1 });
        expect(Math.abs(after.area / before.area - 1)).toBeLessThan(SAME_AREA);
    });

    it('reads both faces of a thickened tangent developable back as paper', async () => {
        const { before, after } = await roundTrip(async (ctx) => {
            const made = await develop(ctx, { kind: 'tangent', directrix: DIRECTRIX, nearDistance: 0, farDistance: 0.3 });
            if (!made.ok) return made;
            return offset(ctx, { mode: 'push', faceIds: [made.value!.faceId], distance: 0.02 } as never);
        });
        expect(after.kinds.filter((k) => k === 'tangent-developable')).toHaveLength(2);
        expect(after).toMatchObject({ refused: 0, exact: before.exact, pieces: before.pieces });
        expect(Math.abs(after.area / before.area - 1)).toBeLessThan(SAME_AREA);
        // A push and two STEP round trips: about 10 s on a desktop, past a host's 5 s default.
    }, 60_000);
});

describe('developableRailsOf', () => {
    // (3, 1): rows along u at v = 0 and v = 1.
    const patch = (a: readonly Vec3[], b: readonly Vec3[]): ImportNurbsSurface => ({
        degreeU: 3, degreeV: 1, countU: 4, countV: 2, controls: a.flatMap((p, i) => [p, b[i]]), weights: Array(8).fill(1),
        knotsU: [0, 0, 0, 0, 1, 1, 1, 1], knotsV: [0, 0, 1, 1],
    });

    it('takes a patch whose rulings do not twist, and refuses one whose rulings do', () => {
        const up = RAIL.map((p) => [p[0], p[1], p[2] + 2] as Vec3);
        expect(developableRailsOf(patch(RAIL, up), false, 1e-9)).toMatchObject({ a: { bezier: RAIL }, b: { bezier: up } });
        expect(developableRailsOf(patch(RAIL, up), true, 1e-9)).toMatchObject({ a: { bezier: up }, b: { bezier: RAIL } });
        const twisted = up.map((p, i) => (i === 3 ? [p[0], p[1] + 1, p[2]] : p) as Vec3);
        expect(developableRailsOf(patch(RAIL, twisted), false, 1e-9)).toBeNull();
    });

    it('finds the directrix and ruling range of a tangent developable from its two rails', () => {
        // c(t) and c′(t) of the directrix, as Bernstein controls of degree 3 (c′ raised from 2).
        const c = DIRECTRIX;
        const d = [0, 1, 2].map((k) => c[k + 1].map((x, j) => 3 * (x - c[k][j])) as Vec3);
        const dc: Vec3[] = [d[0], d[0].map((x, j) => x + (2 / 3) * (d[1][j] - x)) as Vec3, d[1].map((x, j) => x + (1 / 3) * (d[2][j] - x)) as Vec3, d[2]];
        const at = (s: number) => c.map((p, k) => p.map((x, j) => x + s * dc[k][j]) as Vec3) as [Vec3, Vec3, Vec3, Vec3];
        const t = tangentOf(at(0.1), at(0.4), 1e-9);
        expect(t?.sRange[0]).toBeCloseTo(0.1, 9);
        expect(t?.sRange[1]).toBeCloseTo(0.4, 9);
        t?.directrix.forEach((p, k) => p.forEach((x, j) => expect(x).toBeCloseTo(c[k][j], 9)));
        // A cylinder's rails are not a tangent developable's.
        expect(tangentOf(RAIL as never, RAIL.map((p) => [p[0], p[1], p[2] + 2]) as never, 1e-9)).toBeNull();
    });

    it('reads a patch only near a tangent developable as a cut paper face on its own rails (ABC 00062894)', () => {
        // A slightly twisted quad between two straight rails, 1.3 mm by 0.5 mm, from the file (degree 1 by 3). Its
        // rails meet `D = Δ·A′ − s0·D′` within 4.4e-6, under the import's fit tolerance (1.2e-5) but nowhere near
        // the writer's rounding: built on that fitted directrix, the part's area and volume moved and four pushes
        // into it were refused.
        const raw: ImportNurbsSurface = {
            degreeU: 1, degreeV: 3, countU: 2, countV: 4, weights: Array(8).fill(1),
            knotsU: [0, 0, 1, 1], knotsV: [0, 0, 0, 0, 0.00124479321260236, 0.00124479321260236, 0.00124479321260236, 0.00124479321260236],
            controls: [
                [0.0507563527022397, 0.0451689164120563, 0.00301625000000532], [0.0511694052511795, 0.0452083318648225, 0.00301624999992097],
                [0.0515821298309115, 0.0452512150767845, 0.0030162500000567], [0.0519944363610043, 0.0452978205155877, 0.00301625000000798],
                [0.0508046086974403, 0.0446632135754741, 0.00250825000000532], [0.0512204936487946, 0.0447028993278965, 0.00250824999994513],
                [0.0516361491941145, 0.0447460861362459, 0.00250825000003886], [0.0520514958410567, 0.0447930351991054, 0.00250825000000532],
            ],
        };
        const rails = developableRailsOf(raw, false, 1.2297909952001366e-5);
        expect(rails).not.toBeNull();
        expect(rails?.tangent).toBeUndefined();
        // Its own rails, the rows of the file's controls: the same surface as the file's.
        expect(rails?.a.bezier[0]).toEqual(raw.controls[0]);
        expect(rails?.a.bezier[3]).toEqual(raw.controls[4]);
    });
});
