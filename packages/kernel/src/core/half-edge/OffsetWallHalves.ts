/**
 * The full circles of an Offset wall that are rebuilt as two half
 * circles (`OffsetWall.ts`, `planRings`): moved out of that file whole.
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { isArc, type ArcCurve } from './EdgeCurve';
import { frameNormalAt, type FaceFrame } from './PlaneResolveFrames';
import { newEntityId } from './EntityId';
import { newFace } from './KernelJournal';
import type { OffsetWallPlan } from './OffsetWall';

const isFullCircle = (he: HalfEdge): boolean => isArc(he.curve) && he.twin !== null && he.twin.vertex === he.vertex;

/**
 * Rebuild each circle in `plan.halved` — on the copy (`on` maps a
 * half-edge to its image, `facing = −1`) or on the originals (`on` is the
 * identity, `facing = 1`) — as two half circles, and split each wall
 * between two such circles into two halves with a second ruling. Called
 * before the shell is turned over, when the originals face as they did
 * and each copy faces the opposite way.
 *
 * For a circle at `v` with center `C`: the wall faces `N′ = facing · N`
 * (`N` the original's normal at that corner), and lies toward its other
 * circle, `g`; walking the circle with the wall on the left, the
 * direction of travel is `g × N′`, which fixes the axis the two half
 * circles turn about.
 *
 * Returns the new faces (the second half of each wall), and every
 * existing face whose loop was rebuilt.
 * @internal
 */
export function halveCircles(
    mesh: HalfEdgeMesh,
    plan: OffsetWallPlan,
    on: (he: HalfEdge) => HalfEdge,
    facing: 1 | -1,
    frameOf: (face: Face) => FaceFrame | null,
): { halves: Face[]; rebuilt: Face[] } {
    if (plan.halved.length === 0) return { halves: [], rebuilt: [] };
    const rebuilt = new Set<Face>();
    /** The far point of each halved copy circle, by the vertex it was drawn from. */
    const far = new Map<Vertex, Vertex>();
    const walls = new Set<Face>();
    // Read everything from the originals before any circle is rebuilt.
    const jobs = plan.halved.map((he) => {
        const wall = he.face!;
        const partner = mesh.getFaceHalfEdges(wall, 'outer').find((h) => h !== he && isFullCircle(h))!;
        return {
            inWall: on(he),            // v → v, in the wall
            inOther: on(he.twin!),     // its twin, in the face beside it
            normal: frameNormalAt(frameOf(wall)!, he.vertex.position)!.clone().multiplyScalar(facing),
            partnerAt: on(partner).vertex,
            besideIsWall: frameOf(he.twin!.face!)!.kind === 'cone',
        };
    });
    for (const { inWall, inOther, normal, partnerAt, besideIsWall } of jobs) {
        const at = inWall.vertex;
        const circle = inWall.curve as ArcCurve;
        const toward = partnerAt.position.clone().sub(at.position).normalize();
        const travel = new Vector3().crossVectors(toward, normal);
        const radial = at.position.clone().sub(circle.center).normalize();
        const axis = new Vector3().crossVectors(radial, travel).normalize();
        const half = (startAngle: number): ArcCurve => ({
            type: 'arc',
            center: circle.center.clone(),
            normal: axis.clone(),
            radius: circle.radius,
            startAngle,
            sweepAngle: Math.PI,
            refAxis: radial.clone(),
        });
        const opposite = mesh.addVertex(circle.center.clone().addScaledVector(radial, -circle.radius));
        far.set(at, opposite);
        // The existing pair becomes the first half (at → opposite in the
        // wall, opposite → at beside it); a new pair is the second.
        const first = half(0);
        inWall.vertex = opposite;
        inWall.curve = first;
        inOther.curve = first;
        const { h1: back, h2: out } = mesh.createHalfEdgePair(opposite, at, half(Math.PI));
        // In the wall: … → inWall (at → opposite) → back (opposite → at) → …
        const wallNext = inWall.next!;
        inWall.next = back;
        back.prev = inWall;
        back.next = wallNext;
        wallNext.prev = back;
        back.face = inWall.face;
        // Beside it: … → out (at → opposite) → inOther (opposite → at) → …,
        // or just those two when the circle was the whole loop (a disc).
        if (inOther.next === inOther) {
            out.prev = inOther;
            inOther.next = out;
        } else {
            const otherPrev = inOther.prev!;
            otherPrev.next = out;
            out.prev = otherPrev;
        }
        out.next = inOther;
        inOther.prev = out;
        out.face = inOther.face;
        for (const face of [inWall.face, inOther.face]) {
            if (!face) continue;
            face.isSimpleCache = null;
            rebuilt.add(face);
        }
        walls.add(inWall.face!);
        if (besideIsWall) walls.add(inOther.face!);
    }
    // Each wall copy is now a six-sided loop: two half circles at each
    // end and the seam twice. A second ruling between the two far points
    // makes it two four-sided halves.
    const halves: Face[] = [];
    const opposites = new Set(far.values());
    for (const wall of walls) {
        const loop = mesh.getFaceHalfEdges(wall, 'outer');
        const arriving = loop.filter((h) => opposites.has(h.vertex));
        if (loop.length !== 6 || arriving.length !== 2) continue;
        const [a1, b1] = arriving;
        const a2 = a1.next!;
        const b2 = b1.next!;
        const { h1: across, h2: acrossBack } = mesh.createHalfEdgePair(a1.vertex, b1.vertex);
        a1.next = across;
        across.prev = a1;
        across.next = b2;
        b2.prev = across;
        b1.next = acrossBack;
        acrossBack.prev = b1;
        acrossBack.next = a2;
        a2.prev = acrossBack;
        const half: Face = newFace({
            id: newEntityId(),
            outerLoop: a2,
            innerLoops: [],
            surface: { kind: 'planar' },
            ...(wall.semanticType !== undefined ? { semanticType: wall.semanticType } : {}),
            ...(wall.color !== undefined ? { color: wall.color } : {}),
            ...(wall.kind !== undefined ? { kind: wall.kind } : {}),
        });
        mesh.faces.set(half.id, half);
        wall.outerLoop = a1;
        wall.isSimpleCache = null;
        across.face = wall;
        let h: HalfEdge = a2;
        do {
            h.face = half;
            h = h.next!;
        } while (h !== a2);
        halves.push(half);
    }
    return { halves, rebuilt: [...rebuilt] };
}

