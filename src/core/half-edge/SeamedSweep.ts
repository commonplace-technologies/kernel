/**
 * The solid a whole-turn face sweeps when shifted along `by`: a cone's
 * tip (a rim circle and a seam to the apex) or a closed band (two rim
 * circles and a seam between them), each with its seam run both ways in
 * its one loop. The face at both ends, and a wall along each rim, built
 * from its topology (`buildBrepShell`): the seam is one edge at each end,
 * and each rim's wall a closed band with a seam of its own up the shift.
 *
 * The shift's own sweep (`freeformSweep`) extrudes the face's loop edge by
 * edge: the seam's two runs each raised a wall, the two walls lay on one
 * another, and the far loop came apart at the seam (an arc between two
 * vertices at one point, rule 36). The exact Boolean refused that cutter
 * (`input:not-closed`), so a pulled-out cone tip could not be built
 * (ABC 00060778, 00061888, 00064094, NIST STC 06 AP242-e3).
 *
 * `null` for any other face, or a shell the builder refuses or that
 * does not close round a volume.
 * @internal
 */
import type { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { HalfEdgeMesh as Mesh } from './HalfEdgeMesh';
import type { EdgeCurve } from './EdgeCurve';
import { buildBrepShell, isBrepShellRefusal, type BrepEdgeUse, type BrepShellSpec } from './BrepShellBuilder';
import { selfLoopArcForward } from './EdgeTessellation';
import { computeSignedVolume } from './MeshValidator';
import { TOLERANCES } from '../math/KernelTolerances';

/** A whole circle or ellipse on one vertex. */
const isRim = (h: HalfEdge): boolean => (h.curve.type === 'arc' || h.curve.type === 'ellipse')
    && h.vertex === h.twin?.vertex && Math.abs(Math.abs(h.curve.sweepAngle) - 2 * Math.PI) <= TOLERANCES.retagFullCircleSweep;

/** A rim's curve moved by `by`. */
function moved(c: EdgeCurve, by: Vector3): EdgeCurve | null {
    if (c.type === 'arc' || c.type === 'ellipse') return { ...c, center: c.center.clone().add(by) } as EdgeCurve;
    return null;
}

/**
 * A face {@link seamedSweep} sweeps: one loop of one or two whole rims and
 * a straight seam run both ways, each rim on an end of the seam; `null`
 * for any other.
 * @internal
 */
export function seamedFace(host: HalfEdgeMesh, face: Face): { loop: HalfEdge[]; seams: HalfEdge[]; rims: HalfEdge[]; ends: Vertex[] } | null {
    if (face.innerLoops.length > 0) return null;
    const loop = host.getFaceHalfEdges(face, 'outer');
    const seams = loop.filter((h) => h.curve.type === 'line' && !!h.twin && loop.includes(h.twin));
    const rims = loop.filter(isRim);
    if (seams.length !== 2 || rims.length + 2 !== loop.length || (rims.length !== 1 && rims.length !== 2)) return null;
    // Near vertices first, then far: the seam's two ends.
    const ends: Vertex[] = [seams[0].twin!.vertex, seams[0].vertex];
    if (rims.some((r) => !ends.includes(r.vertex)) || (rims.length === 2 && rims[0].vertex === rims[1].vertex)) return null;
    return { loop, seams, rims, ends };
}

/**
 * The cone tip's or closed band's sweep along `by`, outward; `null` as
 * the module comment says.
 * @internal
 */
export function seamedSweep(host: HalfEdgeMesh, face: Face, by: Vector3): HalfEdgeMesh | null {
    const shape = seamedFace(host, face);
    if (!shape || !(by.lengthSq() > 0)) return null;
    const { loop, seams, rims, ends } = shape;
    const at = (v: Vertex) => ends.indexOf(v);
    const vertices = [...ends.map((v) => v.position.clone()), ...ends.map((v) => v.position.clone().add(by))];
    const edges: BrepShellSpec['edges'][number][] = [];
    // The seam, near and far.
    const seam = { near: edges.push({ from: 0, to: 1, tol: seams[0].tol }) - 1, far: edges.push({ from: 2, to: 3, tol: seams[0].tol }) - 1 };
    const rim = new Map<HalfEdge, { near: number; far: number; up: number; forward: boolean }>();
    for (const r of rims) {
        const far = moved(r.curve, by);
        if (!far) return null;
        const i = at(r.vertex);
        rim.set(r, {
            near: edges.push({ from: i, to: i, curve: r.curve, tol: r.tol }) - 1,
            far: edges.push({ from: i + 2, to: i + 2, curve: far, tol: r.tol }) - 1,
            up: edges.push({ from: i, to: i + 2 }) - 1,
            forward: selfLoopArcForward(r),
        });
    }
    // The near end runs the face's loop; the far end the same loop backward.
    const nearUses: BrepEdgeUse[] = loop.map((h) => {
        const r = rim.get(h);
        if (r) return { edge: r.near, reversed: !r.forward };
        return { edge: seam.near, reversed: h.vertex !== ends[1] };
    });
    const farUses: BrepEdgeUse[] = loop.map((h) => {
        const r = rim.get(h);
        if (r) return { edge: r.far, reversed: r.forward };
        return { edge: seam.far, reversed: h.vertex === ends[1] };
    }).reverse();
    const cap = rims.length === 1 ? { tip: true } : { ruled: true };
    const walls = [...rim.values()].map((r) => ({
        surface: { kind: 'planar' as const },
        ruled: true,
        loops: [[
            { edge: r.near, reversed: r.forward },
            { edge: r.up, reversed: false },
            { edge: r.far, reversed: !r.forward },
            { edge: r.up, reversed: true },
        ]],
    }));
    const faces = [
        { surface: { kind: 'planar' as const }, ...cap, loops: [nearUses] },
        { surface: { kind: 'planar' as const }, ...cap, loops: [farUses] },
        ...walls,
    ];
    // Built as the face winds, then turned round if that encloses the volume inside out.
    for (const flip of [false, true]) {
        const spec: BrepShellSpec = {
            vertices,
            edges,
            faces: flip ? faces.map((f) => ({ ...f, loops: f.loops.map((l) => [...l].reverse().map((u) => ({ ...u, reversed: !u.reversed }))) })) : faces,
        };
        const mesh = new Mesh();
        const built = buildBrepShell(mesh, spec);
        if (isBrepShellRefusal(built) || !built.closed) return null;
        if (computeSignedVolume(mesh) > 0) return mesh;
    }
    return null;
}
