/**
 * A hole whose rims touch another edge of the flat faces they are on (ABC
 * 00060671: a pin hole at the bottom of the groove round its boss). The
 * hole's corner is a corner of that outline too, so the slide of its wall has
 * no plan, and the push was refused. It is cut wider as a cylinder, and
 * filled by a ring (`pushBandWithoutSlide`).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { loadExactCarve } from '../bsp/TrimmedRailDrill';
import { meshVerbContext } from '../commands/MeshHistory';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { loadKernel } from '../kernelLoad';
import { pushFaceVerb } from '../verbs/offsetVerb';

beforeAll(async () => { await loadKernel(); await loadExactCarve(); });

const HIGH = 2;
/** The outline of the plate, its first corner the one the hole's rim runs through. */
const OUTLINE = [[0, 0], [-1, -2], [4, -2], [4, 2], [-1, 2]] as const;
const AREA = 4 * 5 - 2; // the square less the notch down to that corner

/** The plate `HIGH` thick with a hole of radius 1 about (1, 0), whose rims touch the bottom of the notch. */
function notchedPlate(): { mesh: HalfEdgeMesh; wall: string } {
    const n = OUTLINE.length;
    const vertices: object[] = [], halfEdges: Array<{ id: string; prev?: string; next?: string; face?: string }> = [], faces: object[] = [];
    const arc = (z: number) => ({ type: 'arc', center: [1, 0, z], normal: [0, 0, 1], radius: 1, startAngle: 0, sweepAngle: -2 * Math.PI, refAxis: [-1, 0, 0] });
    const edge = (name: string, from: string, to: string, curve?: object) => {
        halfEdges.push({ id: `${name}+`, vertex: to, twin: `${name}-`, ...(curve ? { curve } : {}) } as never, { id: `${name}-`, vertex: from, twin: `${name}+`, ...(curve ? { curve } : {}) } as never);
    };
    const face = (id: string, loop: string[], surface: object = { kind: 'planar' }) => {
        faces.push({ id, outerLoop: loop[0], innerLoops: [], surface });
        loop.forEach((h, i) => Object.assign(halfEdges.find((x) => x.id === h)!, { next: loop[(i + 1) % loop.length], prev: loop.at(i - 1), face: id }));
    };
    const ring = OUTLINE.map((_, i) => i);
    for (const i of ring) {
        for (const [k, z] of [['b', 0], ['t', HIGH]] as const) {
            vertices.push({ id: `${k}${i}`, position: [...OUTLINE[i], z], halfEdge: `${k}s${i}+` });
            edge(`${k}s${i}`, `${k}${i}`, `${k}${(i + 1) % n}`);
        }
        edge(`up${i}`, `b${i}`, `t${i}`);
    }
    edge('seam', 'b0', 't0');
    edge('rimB', 'b0', 'b0', arc(0));
    edge('rimT', 't0', 't0', arc(HIGH));
    // The rims run clockwise seen from above, the material on their left.
    face('top', [...ring.map((i) => `ts${i}+`), 'rimT+']);
    face('bottom', [...ring.map((i) => `bs${i}-`).reverse(), 'rimB-']);
    for (const i of ring) face(`side${i}`, [`bs${i}+`, `up${(i + 1) % n}+`, `ts${i}-`, `up${i}-`]);
    face('wall', ['seam-', 'rimB+', 'seam+', 'rimT-'], { kind: 'ruled', railA: 'rimB+', railB: 'rimT-' });
    const mesh = new HalfEdgeMesh();
    mesh.fromJSON({ vertices, halfEdges, faces } as never);
    return { mesh, wall: 'wall' };
}

describe('a hole whose rims touch another edge of the faces they are on', () => {
    const start = (AREA - Math.PI) * HIGH;

    it('is a valid solid', () => {
        const { mesh } = notchedPlate();
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(computeSignedVolume(mesh)).toBeCloseTo(start, 6);
    });

    it.each([['narrower', 0.25], ['a little wider, through the notch', -0.25]])('is made %s', async (_name, distance) => {
        const { mesh, wall } = notchedPlate();
        const r = await pushFaceVerb(meshVerbContext(mesh), { faceId: wall, distance });
        expect(r.ok).toBe(true);
        expect(validateMesh(mesh, '+1', { expectClosed: true, checkFacesMeet: true })).toEqual([]);
        const radius = 1 - distance;
        // Past the notch's bottom the wider hole takes only what is right of the notch's sides, y = -2x and y = 2x.
        const outside = distance > 0 ? 0 : lens(radius);
        expect(computeSignedVolume(mesh)).toBeCloseTo((AREA - Math.PI * radius * radius + outside) * HIGH, 6);
    });
});

/** The part of the circle of `radius` about (1, 0) inside the notch (|y| < -2x), by the midpoint rule. */
function lens(radius: number): number {
    const from = 1 - radius, n = 400_000;
    let sum = 0;
    for (let i = 0; i < n; i++) {
        const x = from * (1 - (i + 0.5) / n);
        sum += 2 * Math.min(-2 * x, Math.sqrt(radius * radius - (x - 1) ** 2));
    }
    return sum * -from / n;
}
