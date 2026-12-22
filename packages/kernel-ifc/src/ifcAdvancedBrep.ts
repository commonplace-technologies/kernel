/**
 * Advanced B-reps (`IfcAdvancedBrep`, `IfcAdvancedBrepWithVoids`) read by
 * the STEP reader's own B-rep code. IFC took its geometry and topology
 * from ISO 10303-42, so an IFC B-rep is a STEP one under other names: each
 * IFC entity is shown to that code as the STEP entity it is (the name its
 * representation items carry in STEP put in front, a rational B-spline
 * written as the complex instance STEP writes), so planes, cylinders,
 * spheres, tori and B-spline surfaces, and the edges on them, come in as
 * the STEP reader reads them.
 *
 * The item's placement is applied on the way in: each 3D point is moved,
 * each 3D direction turned, and each length scaled, so a mapped B-rep is
 * read where it is mapped to. A placement that mirrors, or scales unevenly,
 * is refused: it would turn the faces inside out, or make circles ellipses.
 * @internal
 */
import type { ImportShell } from '@commonplace-technologies/kernel/step-support';
import { StepUnsupported, say, sentences } from '@commonplace-technologies/kernel/step-support';
import { readBrepShells } from '@commonplace-technologies/kernel/step-support';
import type { StepEntity, StepFile, StepValue } from '@commonplace-technologies/kernel/step-support';
import { ifcClassName } from './ifcClasses';
import { apply, applyDir, cross, det3, IfcUnsupported, len, type Mat4, type V3 } from './ifcModel';
import { arcThrough3 } from './ifcSweptDisk';
import { similarityScale } from './ifcSolids';
import { libm } from '@commonplace-technologies/kernel/step-support';

/** IFC entities that are STEP ones with the same parameters after STEP's name. */
const AS_STEP: Readonly<Record<string, string>> = {
    'IFCCARTESIANPOINT': 'CARTESIAN_POINT',
    'IFCDIRECTION': 'DIRECTION',
    'IFCVECTOR': 'VECTOR',
    'IFCAXIS1PLACEMENT': 'AXIS1_PLACEMENT',
    'IFCAXIS2PLACEMENT2D': 'AXIS2_PLACEMENT_2D',
    'IFCAXIS2PLACEMENT3D': 'AXIS2_PLACEMENT_3D',
    'IFCLINE': 'LINE',
    'IFCCIRCLE': 'CIRCLE',
    'IFCELLIPSE': 'ELLIPSE',
    'IFCPOLYLINE': 'POLYLINE',
    'IFCTRIMMEDCURVE': 'TRIMMED_CURVE',
    'IFCSURFACECURVE': 'SURFACE_CURVE',
    'IFCINTERSECTIONCURVE': 'INTERSECTION_CURVE',
    'IFCSEAMCURVE': 'SEAM_CURVE',
    'IFCBSPLINECURVEWITHKNOTS': 'B_SPLINE_CURVE_WITH_KNOTS',
    'IFCPLANE': 'PLANE',
    'IFCCYLINDRICALSURFACE': 'CYLINDRICAL_SURFACE',
    'IFCSPHERICALSURFACE': 'SPHERICAL_SURFACE',
    'IFCTOROIDALSURFACE': 'TOROIDAL_SURFACE',
    'IFCBSPLINESURFACEWITHKNOTS': 'B_SPLINE_SURFACE_WITH_KNOTS',
    'IFCVERTEXPOINT': 'VERTEX_POINT',
    'IFCEDGECURVE': 'EDGE_CURVE',
    'IFCORIENTEDEDGE': 'ORIENTED_EDGE',
    'IFCEDGELOOP': 'EDGE_LOOP',
    'IFCVERTEXLOOP': 'VERTEX_LOOP',
    'IFCPOLYLOOP': 'POLY_LOOP',
    'IFCFACEBOUND': 'FACE_BOUND',
    'IFCFACEOUTERBOUND': 'FACE_OUTER_BOUND',
    'IFCADVANCEDFACE': 'ADVANCED_FACE',
    'IFCFACESURFACE': 'FACE_SURFACE',
    'IFCCLOSEDSHELL': 'CLOSED_SHELL',
    'IFCOPENSHELL': 'OPEN_SHELL',
    'IFCCONNECTEDFACESET': 'OPEN_SHELL',
    'IFCSHELLBASEDSURFACEMODEL': 'SHELL_BASED_SURFACE_MODEL',
    // A face-based surface model holds connected face sets as a shell-based one holds shells: read as one.
    'IFCFACEBASEDSURFACEMODEL': 'SHELL_BASED_SURFACE_MODEL',
    'IFCADVANCEDBREP': 'MANIFOLD_SOLID_BREP',
    'IFCADVANCEDBREPWITHVOIDS': 'BREP_WITH_VOIDS',
};

/** The parameters of each entity that are lengths (scaled with the placement), by their position in the IFC entity. */
const LENGTHS: Readonly<Record<string, readonly number[]>> = {
    IFCVECTOR: [1],
    IFCCIRCLE: [1],
    IFCELLIPSE: [1, 2],
    IFCCYLINDRICALSURFACE: [1],
    IFCSPHERICALSURFACE: [1],
    IFCTOROIDALSURFACE: [1, 2],
};

const NAME: StepValue = { k: 'str', v: '' };
const real = (v: number): StepValue => ({ k: 'num', v, int: false });

/**
 * An IFC file shown as the STEP entities its B-rep entities are, moved by
 * `m` (the IR's units; `scale` the IR's units per file unit).
 */
class IfcAsStep implements StepFile {
    readonly schemas = ['AUTOMOTIVE_DESIGN'];
    private readonly seen = new Map<number, StepEntity>();
    /** Entities made up here (a pcurve's definitional representation, a polycurve's spline and its points), by negative ids. */
    private next = -1;
    private readonly rotate: Mat4;
    private readonly k: number;
    private readonly ifc: StepFile;
    private readonly m: Mat4;
    private readonly scale: number;
    constructor(ifc: StepFile, m: Mat4, scale: number, s: number) {
        this.ifc = ifc;
        this.m = m;
        this.scale = scale;
        this.k = s;
        this.rotate = m.map((x, i) => (i < 12 && i % 4 < 3 ? x / s : 0));
    }

    get(id: number): StepEntity | undefined {
        const had = this.seen.get(id);
        if (had) return had;
        const e = this.ifc.get(id);
        if (!e) return undefined;
        const out = this.asStep(e);
        this.seen.set(id, out);
        return out;
    }

    /** An entity made up here, under a new negative id: a reference to it. */
    private made(type: string, args: StepValue[], parts?: { type: string; args: StepValue[] }[]): StepValue {
        const id = this.next--;
        this.seen.set(id, parts ? complex(id, parts) : { id, type, args });
        return { k: 'ref', id };
    }

    /** A point in the file's coordinates as STEP's, moved (a 2D one, in a surface's parameters, as it is). */
    private point(c: number[]): StepValue[] {
        const moved = c.length !== 3 ? c : apply(this.m, c.map((x) => x * this.scale)).map((x) => x / this.scale);
        return [NAME, { k: 'list', items: moved.map(real) }];
    }

    private asStep(e: StepEntity): StepEntity {
        const a = e.args;
        if (e.type === 'IFCCARTESIANPOINT') return { id: e.id, type: 'CARTESIAN_POINT', args: this.point(numbers(a[0])) };
        if (e.type === 'IFCDIRECTION') {
            const c = numbers(a[0]);
            return { id: e.id, type: 'DIRECTION', args: [NAME, { k: 'list', items: (c.length === 3 ? applyDir(this.rotate, c) : c).map(real) }] };
        }
        if (e.type === 'IFCPCURVE') {
            // (BasisSurface, ReferenceCurve): STEP's PCURVE names its curve through a definitional representation.
            return { id: e.id, type: 'PCURVE', args: [NAME, a[0], this.made('DEFINITIONAL_REPRESENTATION', [NAME, { k: 'list', items: [a[1]] }, { k: 'null' }])] };
        }
        if (e.type === 'IFCINDEXEDPOLYCURVE') return this.polycurve(e);
        // An edge whose pcurve is its master is read by its 3D curve alone, the STEP code fitting each face's trim to
        // it as it does for an edge with no pcurve: it checks the curve on the face's surface and every vertex on the
        // curve, so a 3D curve that is only a sketch of the pcurve (a chord) is refused there, not read. (Files that
        // name the pcurve master often write it in other units than the surface's parameters.)
        if ((e.type === 'IFCSURFACECURVE' || e.type === 'IFCSEAMCURVE' || e.type === 'IFCINTERSECTIONCURVE') && a[2]?.k === 'enum' && a[2].v.startsWith('PCURVE')) {
            const curve = a[0]?.k === 'ref' ? this.get(a[0].id) : undefined;
            if (!curve) throw new IfcUnsupported(e.type, sentences(say('ifc-why.surface-curve-no-3d-curve')));
            return { ...curve, id: e.id };
        }
        if (e.type === 'IFCRATIONALBSPLINECURVEWITHKNOTS') {
            // (Degree, ControlPointsList, CurveForm, ClosedCurve, SelfIntersect, KnotMultiplicities, Knots, KnotSpec, WeightsData)
            return complex(e.id, [
                { type: 'B_SPLINE_CURVE', args: a.slice(0, 5) },
                { type: 'B_SPLINE_CURVE_WITH_KNOTS', args: a.slice(5, 8) },
                { type: 'RATIONAL_B_SPLINE_CURVE', args: [a[8]] },
            ]);
        }
        if (e.type === 'IFCRATIONALBSPLINESURFACEWITHKNOTS') {
            // (UDegree, VDegree, ControlPointsList, SurfaceForm, UClosed, VClosed, SelfIntersect, UMultiplicities, VMultiplicities, UKnots, VKnots, KnotSpec, WeightsData)
            return complex(e.id, [
                { type: 'B_SPLINE_SURFACE', args: a.slice(0, 7) },
                { type: 'B_SPLINE_SURFACE_WITH_KNOTS', args: a.slice(7, 12) },
                { type: 'RATIONAL_B_SPLINE_SURFACE', args: [a[12]] },
            ]);
        }
        const type = AS_STEP[e.type];
        // Any other entity is shown as it is: the STEP code names it in its refusal.
        if (!type) return e;
        const lengths = LENGTHS[e.type] ?? [];
        return { id: e.id, type, args: [NAME, ...a.map((v, i) => (lengths.includes(i) && v.k === 'num' ? real(v.v * this.k) : v))] };
    }

    /**
     * `IfcIndexedPolyCurve(Points, Segments, SelfIntersect)` as the
     * rational quadratic B-spline it is: each straight piece, and each arc
     * through three points in pieces of a quarter turn at most, exactly.
     */
    private polycurve(e: StepEntity): StepEntity {
        const list = this.ifc.get(e.args[0]?.k === 'ref' ? e.args[0].id : -1);
        if (!list || (list.type !== 'IFCCARTESIANPOINTLIST3D' && list.type !== 'IFCCARTESIANPOINTLIST2D')) throw new IfcUnsupported(e.type, sentences(say('ifc-why.point-list-kind')));
        const pts = (list.args[0]?.k === 'list' ? list.args[0].items : []).map((row) => { const c = numbers(row); return [c[0], c[1], c[2] ?? 0] as V3; });
        const at = (i: number): V3 => { const p = pts[i - 1]; if (!p) throw new IfcUnsupported(e.type, sentences(say('ifc-why.index-past-point-list'))); return p; };
        const segments = e.args[1]?.k === 'list' ? e.args[1].items : [];
        const runs: { kind: 'line' | 'arc'; idx: number[] }[] = segments.length
            ? segments.map((s) => {
                if (s.k !== 'typed' || (s.type !== 'IFCLINEINDEX' && s.type !== 'IFCARCINDEX')) throw new IfcUnsupported(e.type, sentences(say('ifc-why.segment-kind')));
                return { kind: s.type === 'IFCARCINDEX' ? 'arc' as const : 'line' as const, idx: numbers(s.args[0]) };
            })
            : [{ kind: 'line', idx: pts.map((_, i) => i + 1) }];
        const controls: V3[] = [], weights: number[] = [];
        const piece = (p0: V3, p1: V3, w: number, p2: V3) => {
            if (!controls.length) { controls.push(p0); weights.push(1); }
            controls.push(p1, p2);
            weights.push(w, 1);
        };
        for (const run of runs) {
            if (run.kind === 'line') {
                for (let i = 0; i + 1 < run.idx.length; i++) {
                    const p = at(run.idx[i]), q = at(run.idx[i + 1]);
                    piece(p, [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2, (p[2] + q[2]) / 2], 1, q);
                }
                continue;
            }
            if (run.idx.length !== 3) throw new IfcUnsupported(e.type, sentences(say('ifc-why.arc-not-through-three-points')));
            const [p, mid, q] = run.idx.map(at);
            const arc = arcThrough3(p, mid, q);
            if (!arc) { piece(p, mid, 1, q); continue; }
            const x = sub(p, arc.center), r = len(x);
            const u = scaled(x, 1 / r), v = cross(arc.normal, u);
            const n = Math.max(1, Math.ceil(arc.sweep / (Math.PI / 2)));
            const h = arc.sweep / n / 2;
            const on = (t: number, k: number): V3 => add(arc.center, add(scaled(u, k * libm.cos(t)), scaled(v, k * libm.sin(t))));
            for (let j = 0; j < n; j++) piece(on(2 * j * h, r), on((2 * j + 1) * h, r / libm.cos(h)), libm.cos(h), j + 1 === n ? q : on(2 * (j + 1) * h, r));
        }
        const spans = (controls.length - 1) / 2;
        if (!(spans >= 1)) throw new IfcUnsupported(e.type, sentences(say('ifc-why.curve-no-length')));
        const mults = [3, ...Array.from({ length: spans - 1 }, () => 2), 3];
        const knots = Array.from({ length: spans + 1 }, (_, i) => i);
        const flat = list.type === 'IFCCARTESIANPOINTLIST2D';
        const refs = controls.map((c) => this.made('CARTESIAN_POINT', this.point(flat ? [c[0], c[1]] : c)));
        const list2 = (xs: number[], int = false): StepValue => ({ k: 'list', items: xs.map((x) => ({ k: 'num', v: x, int })) });
        return complex(e.id, [
            { type: 'B_SPLINE_CURVE', args: [{ k: 'num', v: 2, int: true }, { k: 'list', items: refs }, { k: 'enum', v: 'UNSPECIFIED' }, { k: 'enum', v: 'F' }, { k: 'enum', v: 'F' }] },
            { type: 'B_SPLINE_CURVE_WITH_KNOTS', args: [list2(mults, true), list2(knots), { k: 'enum', v: 'UNSPECIFIED' }] },
            { type: 'RATIONAL_B_SPLINE_CURVE', args: [list2(weights)] },
        ]);
    }

    ofType(): StepEntity[] { return []; }
    types(): string[] { return []; }
    ids(): number[] { return []; }
    header(): { type: string; args: StepValue[] }[] { return []; }
}

/** A list of numbers. */
const numbers = (v: StepValue | undefined): number[] => (v?.k === 'list' ? v.items.map((x) => (x.k === 'num' ? x.v : NaN)) : []);
const sub = (a: readonly number[], b: readonly number[]): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: readonly number[], b: readonly number[]): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scaled = (a: readonly number[], s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];

/** A complex instance as STEP writes a rational B-spline, its name in the representation item part. */
function complex(id: number, parts: { type: string; args: StepValue[] }[]): StepEntity {
    const all = [...parts, { type: 'REPRESENTATION_ITEM', args: [NAME] }].sort((x, y) => (x.type < y.type ? -1 : 1));
    return { id, type: all[0].type, args: all[0].args, parts: all };
}

/**
 * Whether a surface model (`IfcFaceBasedSurfaceModel`,
 * `IfcShellBasedSurfaceModel`) holds an advanced face: then it is read
 * as {@link readAdvancedBrep} reads a B-rep.
 * @internal
 */
export function holdsAdvancedFaces(file: StepFile, e: StepEntity): boolean {
    const refs = (v: StepValue | undefined) => (v?.k === 'list' ? v.items : []).map((x) => (x.k === 'ref' ? file.get(x.id) : undefined));
    return refs(e.args[0]).some((set) => set && refs(set.args[0]).some((f) => f?.type === 'IFCADVANCEDFACE'));
}

/**
 * An `IfcAdvancedBrep` or `IfcAdvancedBrepWithVoids` (or a surface model
 * of advanced faces) as exact shells,
 * moved by `m`; refused with the STEP reader's reason where it reads no
 * shell, or where `m` mirrors or scales unevenly.
 * @internal
 */
export function readAdvancedBrep(file: StepFile, e: StepEntity, m: Mat4, scale: number, radians: number, tol: number): ImportShell[] {
    const s = similarityScale(m);
    if (s === null || !(s > 0)) throw new IfcUnsupported(e.type, sentences(say('ifc-why.advanced-b-rep-under-nonuniform')));
    if (det3(m) < 0) throw new IfcUnsupported(e.type, sentences(say('ifc-why.mirrored-advanced-b-rep-not')));
    const view = new IfcAsStep(file, m, scale, s);
    const brep = view.get(e.id);
    if (!brep) throw new IfcUnsupported(e.type, sentences(say('ifc-why.missing')));
    try {
        return readBrepShells(view, brep, scale, tol, radians);
    } catch (err) {
        if (!(err instanceof StepUnsupported)) throw err;
        // The STEP code's reason, in IFC's names.
        const ifcName = Object.entries(AS_STEP).find(([, step]) => err.entity === step)?.[0] ?? err.entity;
        const detail = err.message.slice(`STEP ${err.entity}`.length).replace(/^: /, '');
        throw new IfcUnsupported(e.type, `${ifcClassNameOr(ifcName)}${detail ? `: ${detail}` : ''}`);
    }
}

/** An entity's IFC class name where it is an IFC entity, else as given. */
function ifcClassNameOr(type: string): string {
    return type.startsWith('IFC') ? ifcClassName(type) : type;
}
