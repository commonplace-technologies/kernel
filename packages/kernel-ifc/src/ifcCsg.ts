/**
 * CSG primitives (`IfcBlock`, `IfcRectangularPyramid`,
 * `IfcRightCircularCylinder`, `IfcRightCircularCone`, `IfcSphere`), each
 * placed by its `Position`. The block and the pyramid are flat faces; the
 * cylinder is a circle extruded, its wall exact; the cone and the sphere
 * are their meridians turned a whole turn by the kernel's revolve after
 * the IR build (`ifcSweptDiskBuild.ts`), so their walls come out as the
 * exact surfaces they are.
 * @internal
 */
import type { ImportFace, ImportShell, Vec3 } from '@commonplace-technologies/kernel/step-support';
import { RESOLUTION_REL, say, sentences } from '@commonplace-technologies/kernel/step-support';
import { segEnd, type Loop2, type Profile2 } from './ifcProfile';
import type { StepEntity } from '@commonplace-technologies/kernel/step-support';
import { apply, applyDir, det3, IfcUnsupported, mul, num, unit, type IfcModel, type Mat4, type V3 } from './ifcModel';
import { boxFaces, extrusionShell, outward, similarityScale } from './ifcSolids';
import type { PathPiece3 } from './ifcSweptDisk';
import { maxOf, pushAll } from '@commonplace-technologies/kernel/step-support';

/**
 * A meridian turned a whole turn about the axis `from` → `to`: an open
 * chain of lines and arcs whose two ends lie on the axis, in the frame of
 * the part it is in.
 * @internal
 */
export interface IfcTurned {
    /** The entity read, as IFC names it, for a refusal. */
    what: string;
    turn: PathPiece3[];
    axis: { from: V3; to: V3 };
    /**
     * A revolved profile (`IfcRevolvedAreaSolid`): `turn` is then its
     * outer loop, closed, filled as a face and turned right-handed about
     * the axis by `degrees`; each hole is turned the same way and cut
     * from it.
     */
    face?: { holes: PathPiece3[][]; degrees: number };
}

/**
 * A profile's loop as 3D pieces through `m` (rigid, or scaled alike in
 * every direction; a mirror turns each arc the other way about its moved
 * normal).
 * @internal
 */
export function loopPieces(loop: Loop2, m: Mat4): PathPiece3[] {
    if (loop.some((s) => s.bez)) throw new IfcUnsupported('IFCREVOLVEDAREASOLID', sentences(say('ifc-why.profile-curved-other-than-circle')));
    const flip = det3(m) < 0 ? -1 : 1;
    const z = unit(applyDir(m, [0, 0, 1]));
    return loop.map((seg, i) => {
        const q = segEnd(loop, i);
        const from = apply(m, [seg.p[0], seg.p[1], 0]), to = apply(m, [q[0], q[1], 0]);
        if (!seg.arc) return { from, to };
        const s = (seg.arc.sweep > 0 ? 1 : -1) * flip;
        return { from, to, arc: { center: apply(m, [seg.arc.c[0], seg.arc.c[1], 0]), normal: [z[0] * s, z[1] * s, z[2] * s] as V3, sweep: Math.abs(seg.arc.sweep) } };
    });
}

/**
 * Whether a profile's loops touch the line through `origin` along `axis`
 * (in their plane): a revolved solid whose meridian meets its axis.
 * @internal
 */
export function reachesAxis(loops: readonly Loop2[], origin: V3, axis: V3): boolean {
    const d = unit([axis[0], axis[1], 0]);
    const sides = loops.flat().map((seg) => d[0] * (seg.p[1] - origin[1]) - d[1] * (seg.p[0] - origin[0]));
    const reach = maxOf(sides.map(Math.abs));
    return sides.some((x) => Math.abs(x) <= RESOLUTION_REL * reach);
}

/**
 * A revolved profile the kernel's revolve turns after the build
 * (`IfcRevolvedAreaSolid` with an arc, which sweeps a torus, or reaching
 * its axis): the profile in the xy plane of the frame `m` maps from,
 * turned right-handed through `angle` radians about the line through
 * `origin` along `axis` in that plane.
 * @internal
 */
export function revolvedTurn(profile: Profile2, origin: V3, axis: V3, angle: number, m: Mat4): IfcTurned {
    const what = 'IfcRevolvedAreaSolid';
    if (similarityScale(m) === null) throw new IfcUnsupported(what, sentences(say('ifc-why.revolution-under-uneven-scale-not')));
    if (!(angle > 0) || angle > 2 * Math.PI * (1 + RESOLUTION_REL)) throw new IfcUnsupported(what, sentences(say('ifc-why.angle-not-part-turn')));
    const from = apply(m, [origin[0], origin[1], 0]);
    const to = apply(m, [origin[0] + axis[0], origin[1] + axis[1], 0]);
    // A mirror turns a right-handed turn into a left-handed one about the moved axis: the same turn about its opposite.
    const axisOf = det3(m) < 0 ? { from: to, to: from } : { from, to };
    const degrees = Math.min(360, (angle * 180) / Math.PI);
    return { what, turn: loopPieces(profile.outer, m), axis: axisOf, face: { holes: profile.holes.map((h) => loopPieces(h, m)), degrees } };
}

/** Where a CSG primitive goes: flat faces and shells into the IR, turned meridians beside it. */
interface CsgPart { shells: ImportShell[]; faces: ImportFace[]; sweeps: unknown[] }

/**
 * The primitive entities {@link readCsgPrimitive} reads.
 * @internal
 */
export const CSG_PRIMITIVES: ReadonlySet<string> = new Set(['IFCBLOCK', 'IFCRECTANGULARPYRAMID', 'IFCRIGHTCIRCULARCYLINDER', 'IFCRIGHTCIRCULARCONE', 'IFCSPHERE']);

/**
 * One CSG primitive into `part`, its points through `m`.
 * @internal
 */
export function readCsgPrimitive(g: IfcModel, e: StepEntity, m: Mat4, part: CsgPart, turned: (t: IfcTurned) => void): void {
    const a = e.args;
    const at = mul(m, g.axis2(a[0]));
    /** A positive length of the primitive, in the IR's units. */
    const length = (i: number, what: string): number => {
        const v = (num(a[i]) ?? NaN) * g.scale;
        if (!(v > 0)) throw new IfcUnsupported(e.type, sentences(say('ifc-why.not-positive', { size: what })));
        return v;
    };
    switch (e.type) {
        case 'IFCBLOCK': {
            // (Position, XLength, YLength, ZLength): from the corner at Position along its +x, +y and +z.
            const x = length(1, 'length'), y = length(2, 'width'), z = length(3, 'height');
            pushAll(part.faces, boxFaces(apply(at, [0, 0, 0]), applyDir(at, [x, 0, 0]), applyDir(at, [0, y, 0]), applyDir(at, [0, 0, z])));
            return;
        }
        case 'IFCRECTANGULARPYRAMID': {
            // (Position, XLength, YLength, Height): the base from the corner at Position, the apex above its middle.
            const x = length(1, 'length'), y = length(2, 'width'), h = length(3, 'height');
            const base: Vec3[] = [[0, 0, 0], [x, 0, 0], [x, y, 0], [0, y, 0]].map((p) => apply(at, p));
            const apex = apply(at, [x / 2, y / 2, h]);
            const sides = base.map((p, i): ImportFace => ({ outer: [p, base[(i + 1) % 4], apex] }));
            pushAll(part.faces, outward([{ outer: [...base].reverse() }, ...sides]));
            return;
        }
        case 'IFCRIGHTCIRCULARCYLINDER': {
            // (Position, Height, Radius): the base disk centered at Position, the axis its +z.
            const h = length(1, 'height'), r = length(2, 'radius');
            part.shells.push(extrusionShell({ outer: [{ p: [r, 0], arc: { c: [0, 0], r, a0: 0, sweep: 2 * Math.PI } }], holes: [] }, [0, 0, h], at));
            return;
        }
        case 'IFCRIGHTCIRCULARCONE': {
            // (Position, Height, BottomRadius): the base disk centered at Position, the apex on its +z.
            const h = length(1, 'height'), r = length(2, 'radius');
            similar(at, e.type);
            const base = apply(at, [0, 0, 0]), rim = apply(at, [r, 0, 0]), apex = apply(at, [0, 0, h]);
            turned({ what: 'IfcRightCircularCone', turn: [{ from: apex, to: rim }, { from: rim, to: base }], axis: { from: base, to: apex } });
            return;
        }
        case 'IFCSPHERE': {
            // (Position, Radius): centered at Position. Its meridian runs from the south pole through +x to the north pole.
            const r = length(1, 'radius');
            similar(at, e.type);
            const center = apply(at, [0, 0, 0]);
            const south = apply(at, [0, 0, -r]), north = apply(at, [0, 0, r]);
            // -z turns to +x about -y; a mirror turns the arc the other way about its moved normal.
            const n = unit(applyDir(at, [0, det3(at) < 0 ? 1 : -1, 0]));
            turned({ what: 'IfcSphere', turn: [{ from: south, to: north, arc: { center, normal: n, sweep: Math.PI } }], axis: { from: south, to: north } });
            return;
        }
        default:
            throw new IfcUnsupported(e.type, sentences(say('ifc-why.primitive-not-read')));
    }
}

/** Refuses a map that does not keep shapes (a rotation, a uniform scale and a mirror keep them). */
function similar(m: Mat4, what: string): void {
    if (similarityScale(m) === null) throw new IfcUnsupported(what, sentences(say('ifc-why.primitive-under-nonuniform-map')));
}
