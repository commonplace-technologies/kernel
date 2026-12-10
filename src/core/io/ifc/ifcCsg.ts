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
import type { ImportFace, ImportShell, Vec3 } from '../generated-import/ImportIR';
import type { StepEntity } from '../StepFile';
import { apply, applyDir, det3, IfcUnsupported, mul, num, unit, type IfcModel, type Mat4, type V3 } from './ifcModel';
import { boxFaces, extrusionShell, outward, similarityScale } from './ifcSolids';
import type { PathPiece3 } from './ifcSweptDisk';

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
        if (!(v > 0)) throw new IfcUnsupported(e.type, `a ${what} that is not positive`);
        return v;
    };
    switch (e.type) {
        case 'IFCBLOCK': {
            // (Position, XLength, YLength, ZLength): from the corner at Position along its +x, +y and +z.
            const x = length(1, 'length'), y = length(2, 'width'), z = length(3, 'height');
            part.faces.push(...boxFaces(apply(at, [0, 0, 0]), applyDir(at, [x, 0, 0]), applyDir(at, [0, y, 0]), applyDir(at, [0, 0, z])));
            return;
        }
        case 'IFCRECTANGULARPYRAMID': {
            // (Position, XLength, YLength, Height): the base from the corner at Position, the apex above its middle.
            const x = length(1, 'length'), y = length(2, 'width'), h = length(3, 'height');
            const base: Vec3[] = [[0, 0, 0], [x, 0, 0], [x, y, 0], [0, y, 0]].map((p) => apply(at, p));
            const apex = apply(at, [x / 2, y / 2, h]);
            const sides = base.map((p, i): ImportFace => ({ outer: [p, base[(i + 1) % 4], apex] }));
            part.faces.push(...outward([{ outer: [...base].reverse() }, ...sides]));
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
            throw new IfcUnsupported(e.type, 'this primitive is not read yet');
    }
}

/** Refuses a map that does not keep shapes (a rotation, a uniform scale and a mirror keep them). */
function similar(m: Mat4, what: string): void {
    if (similarityScale(m) === null) throw new IfcUnsupported(what, 'a primitive under a nonuniform map');
}
