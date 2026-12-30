/**
 * rhino3dm 9's bindings, seen as the reader sees a `.3dm` file
 * (`Rhino3dmModule` in `rhino3dmReader.ts`). rhino3dm 9 generates its
 * JavaScript API from RhinoCommon: tables, lists and attributes became
 * properties, points `{ X, Y, Z }` objects, intervals `{ T0, T1 }`, a
 * trim's edge an object. The reader was written against rhino3dm 8 (its
 * arrays and methods), and reads through these wrappers unchanged. Every
 * wrapper forwards `delete()`, so a caller frees what it frees.
 * @internal
 */
/* eslint-disable @typescript-eslint/no-explicit-any -- rhino3dm's runtime objects, typed where they are read */
import type { Rhino3dmModule, RhinoFile3dm } from './rhino3dmReader';

type P3 = { X: number; Y: number; Z: number };
const arr = (p: P3): number[] => [p.X, p.Y, p.Z];
const span = (d: { T0: number; T1: number }): number[] => [d.T0, d.T1];
const deleted = (o: any) => () => { try { o?.delete?.(); } catch { /* already freed */ } };

function list<T>(l: any, wrap: (x: any) => T): { count: number; get(i: number): T } {
    return { count: l.count, get: (i: number) => wrap(l.get(i)) };
}

/**

 * A curve (an edge, a trim's 3-D curve): domain `[t0, t1]`, points as arrays.

 * @internal

 */
export function modernCurve(c: any): any {
    return {
        get domain() { return span(c.domain); },
        pointAt: (t: number) => arr(c.pointAt(t)),
        isLinear: () => c.isLinear(),
        toNurbsCurve: () => { const n = c.toNurbsCurve(); return n ? modernNurbsCurve(n) : n; },
        delete: deleted(c),
    };
}

/** Homogeneous `(w·x, w·y, w·z, w)` of a control point, as rhino3dm 8 gave it. */
function homogeneous(got: any): number[] {
    // `getPoint4d` answers `[ok, { X, Y, Z, W }]`, already weighted.
    const q = Array.isArray(got) ? got[1] : got;
    return [q.X, q.Y, q.Z, q.W];
}

function modernNurbsCurve(n: any): any {
    return {
        degree: n.degree,
        knots: () => list(n.knots, (k) => k as number),
        points: () => ({ count: n.points.count, get: (i: number) => homogeneous(n.points.getPoint4d(i)) }),
        delete: deleted(n),
    };
}

/**

 * A surface: domains `[t0, t1]`, points as arrays.

 * @internal

 */
export function modernSurface(s: any): any {
    return {
        raw: s,
        domain: (d: number) => span(s.domain(d)),
        pointAt: (u: number, v: number) => arr(s.pointAt(u, v)),
        isPlanar: (tol: number) => s.isPlanar(tol),
        isClosed: (d: number) => s.isClosed(d),
        isSingular: (side: number) => s.isSingular(side),
        isPeriodic: (d: number) => s.isPeriodic(d),
        toNurbsSurface: () => { const n = s.toNurbsSurface(); return n ? modernNurbsSurface(n) : n; },
        getSurfaceParameterFromNurbsFormParameter: (u: number, v: number) => s.getSurfaceParameterFromNurbsFormParameter(u, v),
        getNurbsFormParameterFromSurfaceParameter: (u: number, v: number) => s.getNurbsFormParameterFromSurfaceParameter(u, v),
        delete: deleted(s),
    };
}

function modernNurbsSurface(n: any): any {
    return {
        degree: (d: number) => n.degree(d),
        domain: (d: number) => span(n.domain(d)),
        pointAt: (u: number, v: number) => arr(n.pointAt(u, v)),
        knotsU: () => list(n.knotsU, (k) => k as number),
        knotsV: () => list(n.knotsV, (k) => k as number),
        points: () => ({ countU: n.points.countU, countV: n.points.countV, get: (i: number, j: number) => homogeneous(n.points.getPoint4d(i, j)) }),
        delete: deleted(n),
    };
}

/**

 * A mesh: its points as arrays, its faces as `[a, b, c, d]` (`d === c` for a triangle).

 * @internal

 */
export function modernMesh(m: any): any {
    return {
        objectType: m.objectType,
        vertices: () => ({ count: m.vertices.count, point3dAt: (i: number) => arr(m.vertices.point3dAt(i)) }),
        faces: () => list(m.faces, (f) => [f.A, f.B, f.C, f.D]),
        delete: deleted(m),
    };
}

/**

 * A Brep, its faces, loops and trims as rhino3dm 8 named them.

 * @internal

 */
export function modernBrep(b: any): any {
    return {
        objectType: b.objectType,
        get isSurface() { return b.isSurface; },
        faces: () => list(b.faces, (f) => ({
            get orientationIsReversed() { return f.orientationIsReversed; },
            underlyingSurface: () => modernSurface(f.underlyingSurface()),
            getMesh: (type: any) => { const m = f.getMesh(type); return m ? modernMesh(m) : m; },
            loops: list(f.loops, (l) => ({
                loopType: l.loopType,
                trims: list(l.trims, (t) => ({
                    edgeIndex: t.edge ? t.edge.edgeIndex : -1,
                    isReversed: t.isReversed(),
                    startVertexIndex: t.startVertex ? t.startVertex.vertexIndex : -1,
                    endVertexIndex: t.endVertex ? t.endVertex.vertexIndex : -1,
                })),
            })),
            duplicateFace: (meshes: boolean) => { const d = f.duplicateFace(meshes); return d ? modernBrep(d) : d; },
        })),
        edges: () => list(b.edges, modernCurve),
        vertices: () => list(b.vertices, (v) => ({ location: arr(v.location) })),
        encode: () => b.encode(),
        delete: deleted(b),
    };
}

/** An instance reference's transform, keyed `m00` … `m33` as rhino3dm 8 keyed it. */
function lowerKeys(x: any): Record<string, number> {
    const out: Record<string, number> = {};
    for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) out[`m${r}${c}`] = Number(x[`M${r}${c}`] ?? x[`m${r}${c}`]);
    return out;
}

function modernGeometry(rh: any, g: any): any {
    if (!g) return g;
    const t = g.objectType?.value;
    const is = (name: string) => rh.ObjectType[name]?.value === t;
    if (is('Brep')) return modernBrep(g);
    if (is('Mesh')) return modernMesh(g);
    if (is('Extrusion')) return { objectType: g.objectType, toBrep: (split: boolean) => { const b = g.toBrep(split); return b ? modernBrep(b) : b; }, delete: deleted(g) };
    if (is('Surface')) return { ...modernSurface(g), objectType: g.objectType };
    if (is('InstanceReference')) return { objectType: g.objectType, parentIdefId: g.parentIdefId, xform: lowerKeys(g.xform), delete: deleted(g) };
    return { objectType: g.objectType, delete: deleted(g) };
}

function modernObject(rh: any, o: any): any {
    if (!o) return o;
    return {
        attributes: () => {
            const a = o.attributes;
            return { name: a.name, id: a.objectId, visible: a.visible, isInstanceDefinitionObject: a.isInstanceDefinitionObject, layerIndex: a.layerIndex };
        },
        geometry: () => modernGeometry(rh, o.geometry),
    };
}

function modernFile(rh: any, f: any): RhinoFile3dm {
    // rhino3dm 9's object table has no `get`: read it once, in order.
    let objects: any[] | null = null;
    const all = () => (objects ??= [...f.objects]);
    return {
        get archiveVersion() { return f.archiveVersion; },
        settings: () => f.settings,
        objects: () => ({
            get count() { return all().length; },
            get: (i: number) => modernObject(rh, all()[i]),
            findId: (id: string) => modernObject(rh, f.objects.findId(id)),
        }),
        instanceDefinitions: () => list(f.instanceDefinitions, (d) => ({ id: d.id, name: d.name, getObjectIds: () => d.getObjectIds() })),
        layers: () => list(f.layers, (l) => ({
            name: l.name, id: l.id, parentLayerId: l.parentLayerId, visible: l.isVisible,
            ...(l.color ? { color: { r: l.color.r, g: l.color.g, b: l.color.b } } : {}),
        })),
        materials: () => ({ count: f.materials.count }),
        delete: deleted(f),
    } as unknown as RhinoFile3dm;
}

/**

 * rhino3dm 9's module, as the reader reads it.

 * @internal

 */
export function modernModule(rh: any): Rhino3dmModule {
    return {
        File3dm: { fromByteArray: (bytes: Uint8Array) => { const f = rh.File3dm.fromByteArray(bytes); return f ? modernFile(rh, f) : f; } },
        MeshType: rh.MeshType,
        ObjectType: rh.ObjectType,
        BrepLoopType: rh.BrepLoopType,
        UnitSystem: rh.UnitSystem,
        Brep: {
            createFromSurface: (s: any) => { const b = rh.Brep.createFromSurface(s?.raw ?? s); return b ? modernBrep(b) : b; },
        },
    } as unknown as Rhino3dmModule;
}
