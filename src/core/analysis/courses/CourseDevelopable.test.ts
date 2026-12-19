/**
 * Course fitting slice 2 (plan 113 §2.2–2.3): the
 * developable touching the skin along a course's edge, as exact cone and
 * cylinder pieces, built as faces by the Developable Brush's builder.
 */
import { sentences } from '../../messages/say';
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../../math/linear';
import { HalfEdgeMesh, type Face } from '../../half-edge/HalfEdgeMesh';
import { buildDevelopableChain } from '../../half-edge/DevelopableChainBuild';
import { validateMesh } from '../../half-edge/MeshValidator';
import { paperReading } from '../PaperCertificate';
import { fitSectionEdge, projectToSkin, readSkin, sectionPolylines, type Skin } from './CourseSection';
import { courseChain, piecePoint, ruleEdge, type CourseChain, type RuledEdge } from './CourseDevelopable';
import { bulgeSkin, curvedWallSkin, saddleSkin } from './CourseFit.skins.testutil';

const UP = new Vector3(0, 0, 1);

function course(mesh: HalfEdgeMesh, faces: Face[], z: number, side: Vector3, w0: number): { skin: Skin; ruled: RuledEdge; chain: CourseChain } {
    const skin = readSkin(mesh, faces) as Skin;
    const plane = { point: new Vector3(0, 0, z), normal: UP.clone() };
    const polys = sectionPolylines(mesh, skin, plane);
    if (typeof polys === 'string') throw new Error(polys);
    const edge = fitSectionEdge(skin, polys[0], plane, 0.0005);
    if (typeof edge === 'string') throw new Error(edge);
    const ruled = ruleEdge(skin, edge, side);
    if ('ok' in ruled) throw new Error(sentences(ruled.reason));
    const chain = courseChain(ruled, w0);
    if (!chain.ok) throw new Error(sentences(chain.reason));
    return { skin, ruled, chain };
}

/** Largest distance from the course's pieces to the skin, sampled. */
function deviation(skin: Skin, ruled: RuledEdge, chain: CourseChain): number {
    let worst = 0;
    chain.pieces.forEach((p, i) => {
        for (let a = 0; a <= 4; a++) for (let b = 0; b <= 4; b++) {
            const q = piecePoint(p, a / 4, b / 4);
            worst = Math.max(worst, projectToSkin(skin, q, ruled.nodes[i].at).dist);
        }
    });
    return worst;
}

describe('the course developable', () => {
    it('on a cylinder wall is cylinders along the wall’s rulings, lying on the wall', () => {
        const mesh = new HalfEdgeMesh();
        const wall = curvedWallSkin(mesh, 0, 10, 10, 0);
        const { skin, ruled, chain } = course(mesh, [wall], 5, UP.clone().negate(), 2);
        for (const p of chain.pieces) {
            expect(p.apex).toBeNull();
            expect(Math.abs(Math.abs(p.direction.z) - 1)).toBeLessThan(1e-6);
            expect(p.strip.kind).toBe('developable-bezier');
        }
        for (const w of chain.widths) expect(w).toBeCloseTo(2, 9);
        // The wall's rulings are the wall: the course lies on it, to the edge fit.
        expect(deviation(skin, ruled, chain)).toBeLessThan(0.001);
    });

    it('on a cone wall is cones whose apex is the wall’s apex', () => {
        const mesh = new HalfEdgeMesh();
        // Radius 10 at z = 0 to 9 at z = 10: apex on the axis at z = 100.
        const wall = curvedWallSkin(mesh, 0, 10, 10, 1);
        const { skin, ruled, chain } = course(mesh, [wall], 5, UP.clone().negate(), 2);
        for (const p of chain.pieces) {
            expect(p.apex).not.toBeNull();
            expect(p.apex!.distanceTo(new Vector3(0, 0, 100))).toBeLessThan(0.05);
        }
        expect(deviation(skin, ruled, chain)).toBeLessThan(0.001);
    });

    it('on a doubly curved bulge stands off by about ½·κ·w²', () => {
        const mesh = new HalfEdgeMesh();
        const skinFace = bulgeSkin(mesh);
        const w = 0.5;
        const { skin, ruled, chain } = course(mesh, [skinFace], 4, UP.clone().negate(), w);
        const kMax = Math.max(...ruled.nodes.map((n) => Math.abs(n.kappa)));
        const dev = deviation(skin, ruled, chain);
        expect(dev).toBeGreaterThan(0);
        expect(dev).toBeLessThan(0.75 * kMax * w * w + 0.001);
    });

    it('builds as paper faces sharing their rulings, each constructed', () => {
        for (const make of [bulgeSkin, saddleSkin]) {
            const mesh = new HalfEdgeMesh();
            const skinFace = make(mesh);
            const { chain } = course(mesh, [skinFace], 4, UP.clone().negate(), 0.4);
            expect(chain.chains).toHaveLength(1);
            const built = buildDevelopableChain(mesh, chain.chains[0]);
            expect(built).not.toBeNull();
            expect(built!.faces.length).toBe(chain.pieces.length);
            for (const f of built!.faces) expect(paperReading(mesh, f)?.certificate).toBe('constructed');
            expect(validateMesh(mesh)).toEqual([]);
        }
    });

    it('refuses a width past the edge of regression', () => {
        const mesh = new HalfEdgeMesh();
        // A cone wall hanging toward its apex, 100 above, with a course 150 wide.
        const wall = curvedWallSkin(mesh, 0, 10, 10, 1);
        const skin = readSkin(mesh, [wall]) as Skin;
        const plane = { point: new Vector3(0, 0, 5), normal: UP.clone() };
        const polys = sectionPolylines(mesh, skin, plane) as Exclude<ReturnType<typeof sectionPolylines>, string>;
        const edge = fitSectionEdge(skin, polys[0], plane, 0.0005);
        if (typeof edge === 'string') throw new Error(edge);
        const ruled = ruleEdge(skin, edge, UP) as RuledEdge;
        const res = courseChain(ruled, 150);
        expect(res.ok).toBe(false);
        if (!res.ok) expect(res.code).toBe('course-fit.edge-of-regression');
    });
});
