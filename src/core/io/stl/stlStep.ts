/**
 * A fitted STL B-rep written as a STEP file (AP214, `AUTOMOTIVE_DESIGN`):
 * each closed shell a `MANIFOLD_SOLID_BREP`, each open one a
 * `SHELL_BASED_SURFACE_MODEL`, faces on `PLANE`, `CYLINDRICAL_SURFACE`,
 * `CONICAL_SURFACE`, `SPHERICAL_SURFACE` and `TOROIDAL_SURFACE`, edges on
 * `LINE`, `CIRCLE`, `ELLIPSE` and `B_SPLINE_CURVE_WITH_KNOTS`. The import
 * reads it back through the STEP reader, so the fitted model is assembled,
 * checked and built by the same code as a STEP file's; and the text is a
 * STEP file any CAD program opens.
 * @internal
 */
import type { StlBrep } from './stlBrep';
import { cross, dot, perpendicular, scale, sub, unit, type V3 } from './stlMath';
import type { FitSurface } from './stlSurface';

/** The STEP name of a length unit (`SI_UNIT` prefix, or a conversion for inches and feet). */
const UNIT_ENTITY: Record<string, string> = {
    mm: '( LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.MILLI.,.METRE.) )',
    cm: '( LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.CENTI.,.METRE.) )',
    m: '( LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT($,.METRE.) )',
};

/** A real as STEP writes one: always with a decimal point. */
function real(x: number): string {
    const s = String(x === 0 ? 0 : x);
    const [m, e] = s.split('e');
    const mm = m.includes('.') ? m : `${m}.`;
    return e === undefined ? mm : `${mm}E${e}`;
}

/**
 * The B-rep as STEP text, lengths in `unit` (`mm`, `cm` or `m`), stating
 * `uncertainty` as the file's distance accuracy.
 * @internal
 */
export function writeStlBrepStep(brep: StlBrep, unit_: 'mm' | 'cm' | 'm', uncertainty: number, name = 'STL'): string {
    const lines: string[] = [];
    const add = (e: string): number => { lines.push(`#${lines.length + 1}=${e};`); return lines.length; };
    const point = (p: readonly number[]) => add(`CARTESIAN_POINT('',(${p.map(real).join(',')}))`);
    const dir = (d: V3) => add(`DIRECTION('',(${unit(d).map(real).join(',')}))`);
    const frame = (o: V3, z: V3, x?: V3) => {
        const zz = unit(z);
        const xx = x ? unit(sub(x, scale(zz, dot(x, zz)))) : perpendicular(zz);
        return add(`AXIS2_PLACEMENT_3D('',#${point(o)},#${dir(zz)},#${dir(xx)})`);
    };
    const vertexIds = brep.vertices.map((p) => add(`VERTEX_POINT('',#${point(p)})`));
    const edgeIds = brep.edges.map((e) => {
        const a = brep.vertices[e.from], b = brep.vertices[e.to];
        let curve: number;
        switch (e.curve.type) {
            case 'line': {
                const d = sub(b, a);
                const l = Math.sqrt(dot(d, d));
                curve = add(`LINE('',#${point(a)},#${add(`VECTOR('',#${dir(d)},${real(l)})`)})`);
                break;
            }
            case 'circle':
                curve = add(`CIRCLE('',#${frame(e.curve.center, e.curve.normal, e.curve.x)},${real(e.curve.radius)})`);
                break;
            case 'ellipse':
                curve = add(`ELLIPSE('',#${frame(e.curve.center, e.curve.normal, e.curve.x)},${real(e.curve.major)},${real(e.curve.minor)})`);
                break;
            case 'bspline': {
                const c = e.curve;
                const spans = c.knots.length - 1;
                const mults = [4, ...Array.from({ length: spans - 1 }, () => 3), 4];
                curve = add(`B_SPLINE_CURVE_WITH_KNOTS('',3,(${c.controls.map((p) => `#${point(p)}`).join(',')}),.UNSPECIFIED.,.F.,.F.,(${mults.join(',')}),(${c.knots.map(real).join(',')}),.UNSPECIFIED.)`);
                break;
            }
        }
        return add(`EDGE_CURVE('',#${vertexIds[e.from]},#${vertexIds[e.to]},#${curve},.T.)`);
    });
    const surfaceOf = (s: FitSurface, pts: V3[]): number => {
        switch (s.type) {
            case 'plane': return add(`PLANE('',#${frame(s.origin, s.normal)})`);
            case 'cylinder': return add(`CYLINDRICAL_SURFACE('',#${frame(s.origin, s.axis)},${real(s.radius)})`);
            case 'sphere': return add(`SPHERICAL_SURFACE('',#${frame(s.center, [0, 0, 1])},${real(s.radius)})`);
            case 'torus': return add(`TOROIDAL_SURFACE('',#${frame(s.center, s.axis)},${real(s.major)},${real(s.minor)})`);
            case 'cone': {
                // Placed where the face's points sit, on average, so the radius there is positive.
                let h = 0;
                for (const p of pts) h += dot(sub(p, s.apex), s.axis);
                h = Math.max(h / Math.max(pts.length, 1), 0);
                const o: V3 = [s.apex[0] + s.axis[0] * h, s.apex[1] + s.axis[1] * h, s.apex[2] + s.axis[2] * h];
                return add(`CONICAL_SURFACE('',#${frame(o, s.axis)},${real(h * Math.tan(s.semiAngle))},${real(s.semiAngle)})`);
            }
        }
    };
    /**
     * The bounds of a face that is its whole surface: a sphere's, a vertex
     * at its pole; a torus's, its seams (a meridian circle and the outer
     * parallel through one vertex, each run both ways).
     */
    function wholeBounds(s: FitSurface): number[] {
        if (s.type === 'sphere') {
            const v = add(`VERTEX_POINT('',#${point([s.center[0], s.center[1], s.center[2] + s.radius])})`);
            return [add(`FACE_BOUND('',#${add(`VERTEX_LOOP('',#${v})`)},.T.)`)];
        }
        if (s.type !== 'torus') return [];
        const x = perpendicular(s.axis);
        const at = (k: number): V3 => [s.center[0] + x[0] * k, s.center[1] + x[1] * k, s.center[2] + x[2] * k];
        const v = add(`VERTEX_POINT('',#${point(at(s.major + s.minor))})`);
        const meridian = add(`EDGE_CURVE('',#${v},#${v},#${add(`CIRCLE('',#${frame(at(s.major), cross(x, s.axis), x)},${real(s.minor)})`)},.T.)`);
        const parallel = add(`EDGE_CURVE('',#${v},#${v},#${add(`CIRCLE('',#${frame(s.center, s.axis, x)},${real(s.major + s.minor)})`)},.T.)`);
        const use = (e: number, t: boolean) => `#${add(`ORIENTED_EDGE('',*,*,#${e},${t ? '.T.' : '.F.'})`)}`;
        const loop = add(`EDGE_LOOP('',(${[use(meridian, true), use(parallel, false), use(meridian, false), use(parallel, true)].join(',')}))`);
        return [add(`FACE_BOUND('',#${loop},.T.)`)];
    }
    const items: string[] = [];
    for (const shell of brep.shells) {
        const faceIds = shell.faces.map((f) => {
            const pts: V3[] = [];
            const bounds = !f.loops.length ? wholeBounds(f.surface) : f.loops.map((loop, i) => {
                const oriented = loop.map((u) => {
                    const e = brep.edges[u.edge];
                    pts.push(brep.vertices[e.from]);
                    return add(`ORIENTED_EDGE('',*,*,#${edgeIds[u.edge]},${u.forward ? '.T.' : '.F.'})`);
                });
                const l = add(`EDGE_LOOP('',(${oriented.map((x) => `#${x}`).join(',')}))`);
                const outer = f.surface.type === 'plane' && i === outerLoop(f, brep);
                return add(`${outer ? 'FACE_OUTER_BOUND' : 'FACE_BOUND'}('',#${l},.T.)`);
            });
            return add(`ADVANCED_FACE('',(${bounds.map((x) => `#${x}`).join(',')}),#${surfaceOf(f.surface, pts)},${f.sense > 0 ? '.T.' : '.F.'})`);
        });
        const list = faceIds.map((x) => `#${x}`).join(',');
        if (shell.closed) items.push(`#${add(`MANIFOLD_SOLID_BREP('',#${add(`CLOSED_SHELL('',(${list}))`)})`)}`);
        else items.push(`#${add(`SHELL_BASED_SURFACE_MODEL('',(#${add(`OPEN_SHELL('',(${list}))`)}))`)}`);
    }
    const len = add(UNIT_ENTITY[unit_]);
    const rad = add(`( NAMED_UNIT(*) PLANE_ANGLE_UNIT() SI_UNIT($,.RADIAN.) )`);
    const sr = add(`( NAMED_UNIT(*) SI_UNIT($,.STERADIAN.) SOLID_ANGLE_UNIT() )`);
    const unc = add(`UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(${real(uncertainty)}),#${len},'distance_accuracy_value','')`);
    const ctx = add(`( GEOMETRIC_REPRESENTATION_CONTEXT(3) GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((#${unc})) GLOBAL_UNIT_ASSIGNED_CONTEXT((#${len},#${rad},#${sr})) REPRESENTATION_CONTEXT('',''))`);
    const rep = add(`ADVANCED_BREP_SHAPE_REPRESENTATION('',(${items.join(',')}),#${ctx})`);
    const app = add(`APPLICATION_CONTEXT('automotive design')`);
    const safe = name.replace(/['\\]/g, '');
    const prod = add(`PRODUCT('${safe}','${safe}','',(#${add(`PRODUCT_CONTEXT('',#${app},'mechanical')`)}))`);
    const pdf = add(`PRODUCT_DEFINITION_FORMATION('','',#${prod})`);
    const pd = add(`PRODUCT_DEFINITION('design','',#${pdf},#${add(`PRODUCT_DEFINITION_CONTEXT('part definition',#${app},'design')`)})`);
    add(`SHAPE_DEFINITION_REPRESENTATION(#${add(`PRODUCT_DEFINITION_SHAPE('','',#${pd})`)},#${rep})`);
    return `ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('Fitted from an STL mesh'),'2;1');\nFILE_NAME('${safe}','',(''),(''),'Commonplace kernel-stl','','');\nFILE_SCHEMA(('AUTOMOTIVE_DESIGN { 1 0 10303 214 1 1 1 1 }'));\nENDSEC;\nDATA;\n${lines.join('\n')}\nENDSEC;\nEND-ISO-10303-21;\n`;
}

/** The loop of a flat face that bounds the most area turned the face's way. */
function outerLoop(f: StlBrep['shells'][number]['faces'][number], brep: StlBrep): number {
    if (f.surface.type !== 'plane') return -1;
    const n = f.surface.normal;
    let best = 0, bestArea = -Infinity;
    f.loops.forEach((loop, i) => {
        let a: V3 = [0, 0, 0];
        for (const u of loop) {
            const e = brep.edges[u.edge];
            const p = brep.vertices[u.forward ? e.from : e.to], q = brep.vertices[u.forward ? e.to : e.from];
            const c = cross(p, q);
            a = [a[0] + c[0], a[1] + c[1], a[2] + c[2]];
        }
        const area = dot(a, n);
        if (area > bestArea) { bestArea = area; best = i; }
    });
    return best;
}
