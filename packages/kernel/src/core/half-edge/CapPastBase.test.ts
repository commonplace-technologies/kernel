/**
 * Plan 026 4c-7 — the top of a raised (or recessed) circle pushed back
 * onto the wall it stands on is the circle flat on the wall again, as
 * drawn; pushed past it, the circle is recessed (or raised) the other way
 * by the rest of the push. It was refused before (push it down first).
 *
 * Independent measures: the result is the model the same circle would be,
 * drawn on a bare copy of the wall and offset by the net distance in one
 * push — the same counts, the cap at the net offset, the side wall's area
 * (its BSP triangles) equal to 1e-9 — and the validator (strict).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import type { Face, HalfEdgeMesh } from './HalfEdgeMesh';
import { computeEulerPoincareCounts, validateMesh } from './MeshValidator';
import { developedArcImplOrNull, loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { imprintDevelopedCircle } from './DevelopedCircleImprint';
import { developedDiscOf } from './DevelopedDisc';
import { planOffset } from './OffsetPlan';
import { CROSS_FRAMES, CROSS_KINDS, crossWall } from './DevelopedCircleCrossing.testutil';
import { FRAMES as GEODESIC_FRAMES, tiltedBand } from './GeodesicCircle.testutil';
import { tessellateMeshForBsp } from '../bsp/TessellationGateway';

const STRICT = { checkLoopMembership: true, checkFaceLiveness: true } as const;

beforeAll(async () => { await loadDevelopedArcEvaluator(); });

function counts(mesh: HalfEdgeMesh): number[] {
    const c = computeEulerPoincareCounts(mesh);
    return [c.V, c.E, c.F, c.H];
}

function area(mesh: HalfEdgeMesh, keep: (f: Face) => boolean): number {
    const ids = new Set([...mesh.faces.values()].filter(keep).map((f) => f.id));
    let sum = 0;
    for (const p of tessellateMeshForBsp(mesh, 'A')) {
        if (!ids.has(p.sourceFace?.faceId ?? '')) continue;
        const [a, b, c] = p.vertices;
        sum += new Vector3().subVectors(b, a).cross(new Vector3().subVectors(c, a)).length() / 2;
    }
    return sum;
}

/** The cap: the one disc in the mesh at a nonzero offset, else the flat one. */
function discs(mesh: HalfEdgeMesh) {
    return [...mesh.faces.values()].map((f) => developedDiscOf(f, mesh)).filter((d) => !!d);
}

type Make = () => { mesh: HalfEdgeMesh; wall: Face; c: [number, number]; r: number; d: number };

function cases(name: string, make: Make) {
    for (const [d0, d1] of [[1, -1], [-1, 1]] as const) {
        const way = d0 > 0 ? 'raised, pushed down past the wall' : 'recessed, pulled out past the wall';
        it(`${way}: the circle offset the other way by the rest (${name})`, () => {
            const a = make();
            const { disc } = imprintDevelopedCircle(a.mesh, a.wall, a.c, a.r);
            a.mesh.extrudeFace(disc, d0 * a.d);
            const cap = discs(a.mesh).find((x) => x.offset !== 0)!.face;
            // Push by twice the height: through the base and as far again.
            const plan = planOffset(a.mesh, cap, -2 * d0 * a.d);
            expect(plan.kind).toBe('disc-reoffset');
            developedArcImplOrNull()!.bump.reoffsetCap(a.mesh, cap, -2 * d0 * a.d);
            expect(validateMesh(a.mesh, '+1', { expectClosed: true, ...STRICT })).toEqual([]);
            // The same circle drawn on a bare wall and offset by the net push.
            const b = make();
            const fresh = imprintDevelopedCircle(b.mesh, b.wall, b.c, b.r).disc;
            b.mesh.extrudeFace(fresh, d1 * b.d);
            expect(counts(a.mesh)).toEqual(counts(b.mesh));
            const offs = discs(a.mesh).map((x) => x.offset).filter((o) => o !== 0);
            expect(offs).toHaveLength(1);
            expect(offs[0]).toBeCloseTo(d1 * a.d, 9);
            const walls = (f: Face) => f.surface.kind === 'ruled' && f.id !== a.wall.id && f.id !== b.wall.id;
            expect(Math.abs(area(a.mesh, walls) / area(b.mesh, walls) - 1)).toBeLessThan(1e-9);
        });
    }

    it(`raised, pushed back exactly onto the wall: the circle flat on it, as drawn (${name})`, () => {
        const a = make();
        const { disc } = imprintDevelopedCircle(a.mesh, a.wall, a.c, a.r);
        const drawn = counts(a.mesh);
        a.mesh.extrudeFace(disc, a.d);
        const cap = discs(a.mesh).find((x) => x.offset !== 0)!.face;
        expect(planOffset(a.mesh, cap, -a.d).kind).toBe('disc-reoffset');
        developedArcImplOrNull()!.bump.reoffsetCap(a.mesh, cap, -a.d);
        expect(counts(a.mesh)).toEqual(drawn);
        expect(discs(a.mesh).map((x) => x.offset)).toEqual([0]);
        expect(validateMesh(a.mesh, '+1', { expectClosed: true, ...STRICT })).toEqual([]);
    });
}

describe('Plan 026 4c-7 — a raised circle pushed back past the wall it stands on', () => {
    for (const kind of CROSS_KINDS) {
        for (const f of CROSS_FRAMES) {
            cases(`${kind}, ${f.name}`, () => {
                const w = crossWall(kind, f);
                return { mesh: w.mesh, wall: w.wall, c: [0.3, 0.5], r: 1 * f.k, d: 0.4 * f.k };
            });
        }
    }
    for (const f of GEODESIC_FRAMES) {
        cases(`tilted band, ${f.name}`, () => {
            const g = tiltedBand(f);
            return { mesh: g.mesh, wall: g.host, c: g.center as [number, number], r: 1.5 * f.k, d: 1 * f.k };
        });
    }
});
