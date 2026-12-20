/**
 * The front of a flat face, as the open-fan sort reads it
 * (`HalfEdgeMesh.labeledFaceFrontNormal`), is taken along its curved edges,
 * not their chords.
 *
 * Found by the tool fuzzer (pin `circle-after-vertex-erase-null-label`): a
 * disc sheet bounded by an arc of more than a half-turn had its front read
 * from the chords, which wind the other way round; the sort then put a wire
 * lying inside the sheet in the gap outside it, and the face's loop was cut.
 *
 * Fixture: a crescent, the unit circle less a second circle (center
 * (1.5, 0), through the corners at ±30°), with a corner where the second
 * circle crosses the x-axis. Its corners (A at 30°, B at −30°, P on the axis)
 * wind clockwise; the crescent winds counter-clockwise. Three frames.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type Vertex } from './HalfEdgeMesh';
import { densifyLoop, newellNormal } from './ShortCurvedLoop';
import { labeledFaceFrontNormal } from './FanGeometry';
import { arcFromThreePoints } from '../math/ArcMath';
import { FRAMES, type Frame } from '../math/CurveSurfaceIntersection.testutil';

const v3 = (x: number, y: number) => new Vector3(x, y, 0);

function crescent(f: Frame): { mesh: HalfEdgeMesh; face: Face; a: Vertex } {
    const s = 0.5;
    const c = Math.sqrt(3) / 2;
    const r2 = Math.hypot(1.5 - c, s);
    const onSecond = (deg: number) => v3(1.5 + r2 * Math.cos(deg * Math.PI / 180), r2 * Math.sin(deg * Math.PI / 180));
    const bAngle = 180 + Math.atan2(s, 1.5 - c) * 180 / Math.PI;
    const mesh = new HalfEdgeMesh();
    const [a, b, p] = [v3(c, s), v3(c, -s), onSecond(180)].map((q) => mesh.addVertex(f.map(q)));
    // A → B the long way round the unit circle (300°), through (−1, 0).
    mesh.makeArcEdgeWithCrossings(a, b, arcFromThreePoints(f.map(v3(c, s)), f.map(v3(-1, 0)), f.map(v3(c, -s))), true);
    // B → P → A along the second circle, bulging into the first.
    mesh.makeArcEdgeWithCrossings(b, p, arcFromThreePoints(f.map(v3(c, -s)), f.map(onSecond((bAngle + 180) / 2)), f.map(onSecond(180))), true);
    mesh.makeArcEdgeWithCrossings(p, a, arcFromThreePoints(f.map(onSecond(180)), f.map(onSecond(180 - (bAngle - 180) / 2)), f.map(v3(c, s))), true);
    expect(mesh.faces.size).toBe(1);
    return { mesh, face: [...mesh.faces.values()][0], a };
}

describe.each(FRAMES)('labeledFaceFrontNormal — $name', (f: Frame) => {
    it('a crescent whose corners wind against it: the front is the face\'s own', () => {
        const { mesh, face, a } = crescent(f);
        const faceNormal = newellNormal(densifyLoop(mesh.getFaceHalfEdges(face))).normalize();
        // The corners alone wind the other way (the case the chords got wrong).
        const corners = mesh.getFaceVertices(face).map((v) => v.position);
        expect(newellNormal(corners).normalize().dot(faceNormal)).toBeLessThan(-0.99);
        for (const v of [a, ...mesh.getFaceVertices(face)]) {
            const front = labeledFaceFrontNormal(mesh, face, v.position);
            expect(front).not.toBeNull();
            expect(front!.normal.dot(faceNormal)).toBeGreaterThan(0.999);
        }
    });
});
