/**
 * IFC solids as the import IR's shells and faces (`ImportIR.ts`): an
 * extruded profile as an exact shell (flat caps, flat sides on straight
 * pieces, the kernel's ruled face on arcs), and faceted B-reps, surface
 * models and face sets as polygons. Every point lands in the frame the
 * caller's matrix names.
 * @internal
 */
import type { ImportFace, ImportShell, ImportShellArc, Vec3 } from '../generated-import/ImportIR';
import type { StepEntity, StepValue } from '../StepFile';
import { apply, applyDir, cross, det3, dot, IfcModel, IfcUnsupported, isFalse, len, listOf, num, unit, type Mat4, type V3 } from './ifcModel';
import { segEnd, type Loop2, type Profile2 } from './ifcProfile';
import { RESOLUTION_REL, UNIT_ZERO } from '../../math/tolerances/basis';

/** Most points one item may hold: a guard against a file that names one point a billion times. */
const MAX_ITEM_POINTS = 2_000_000;

/**
 * The similarity factor of a matrix's linear part, or null when it scales unevenly or shears.
 * @internal
 */
export function similarityScale(m: Mat4): number | null {
    const cols = [[m[0], m[1], m[2]], [m[4], m[5], m[6]], [m[8], m[9], m[10]]];
    const s = cols.map(len);
    const tol = RESOLUTION_REL * Math.max(...s);
    if (Math.abs(s[0] - s[1]) > tol || Math.abs(s[0] - s[2]) > tol) return null;
    if (Math.abs(dot(cols[0], cols[1])) > tol * s[0] || Math.abs(dot(cols[0], cols[2])) > tol * s[0] || Math.abs(dot(cols[1], cols[2])) > tol * s[0]) return null;
    return s[0];
}

/** Points along a loop piece, its start included and its end left out. */
function samplePiece(loop: Loop2, i: number): [number, number][] {
    const s = loop[i];
    if (!s.arc) return [s.p];
    const { c, r, a0, sweep } = s.arc;
    const k = Math.max(2, Math.ceil(Math.abs(sweep) / (Math.PI / 12)));
    const out: [number, number][] = [s.p];
    for (let j = 1; j < k; j++) { const a = a0 + (sweep * j) / k; out.push([c[0] + r * Math.cos(a), c[1] + r * Math.sin(a)]); }
    return out;
}

/**
 * An extruded profile as one exact shell: the profile in the xy plane of
 * the frame `m` maps from, swept along `v` (that frame's coordinates).
 * Faces wind counter-clockwise about their outward normals; arcs become
 * circular edges and their sides the kernel's ruled faces, so a circle
 * extruded is a cylinder. `fallback` holds the same faces as polygons,
 * arcs sampled, for when the shell is not built.
 * @internal
 */
export function extrusionShell(profile: Profile2, v: V3, m: Mat4): ImportShell {
    const loops = [profile.outer, ...profile.holes];
    const hasArc = loops.some((l) => l.some((s) => s.arc));
    const s = similarityScale(m);
    if (hasArc && s === null) throw new IfcUnsupported('IFCEXTRUDEDAREASOLID', 'arcs under an uneven scale (ellipses) are not read yet');
    if (!(Math.abs(v[2]) > 0)) throw new IfcUnsupported('IFCEXTRUDEDAREASOLID', 'an extrusion lying in its profile\'s plane');
    const mirror = det3(m) < 0;
    // Faces wound for an extrusion toward +z in a right-handed frame; turned over otherwise.
    const flip = (v[2] < 0) !== mirror;
    const vertices: Vec3[] = [];
    const edges: ImportShell['edges'] = [];
    const faces: ImportShell['faces'] = [];
    const fallback: ImportFace[] = [];
    const lift = (p: readonly number[], up: boolean): V3 => apply(m, up ? [p[0] + v[0], p[1] + v[1], v[2]] : [p[0], p[1], 0]);
    const nrm = unit(applyDir(m, [0, 0, 1]));
    const ref = unit(applyDir(m, [1, 0, 0]));
    // An arc's edge turns positively about its normal. Its normal is the profile plane's (turned over with a
    // mirroring `m`, which keeps its angles the profile's), and a piece that turns the other way uses its edge
    // backward. A whole circle that is a hole of a cap is the exception (the kernel's holes, ADR-026 4c-0): its
    // normal is its cap's outward one, as a STEP file's drilled hole has it.
    const topOut: V3 = v[2] > 0 ? nrm : [-nrm[0], -nrm[1], -nrm[2]];
    const isHoleCircle = (k: number, a: NonNullable<Loop2[number]['arc']>) => k > 0 && Math.abs(Math.abs(a.sweep) - 2 * Math.PI) < UNIT_ZERO;
    /** The arc's edge for ring `up`, and whether it runs against the loop. */
    const arc3 = (k: number, a: NonNullable<Loop2[number]['arc']>, up: boolean): { arc: ImportShellArc; back: boolean } => {
        let normal: V3 = mirror ? [-nrm[0], -nrm[1], -nrm[2]] : nrm;
        if (isHoleCircle(k, a)) normal = up ? topOut : [-topOut[0], -topOut[1], -topOut[2]];
        // Angles about `normal` are the profile's times `sense`.
        const sense = (dot(normal, nrm) > 0) !== mirror ? 1 : -1;
        const back = sense * a.sweep < 0;
        const a0 = back ? a.a0 + a.sweep : a.a0;
        return { arc: { center: lift(a.c, up), normal, refAxis: ref, radius: a.r * (s ?? 1), startAngle: sense * a0, sweepAngle: Math.abs(a.sweep) }, back };
    };
    const use = (e: number, forward: boolean) => (forward ? e : -(e + 1));
    const turn = (loop: number[]): number[] => (flip ? [...loop].reverse().map((u) => -(u + 1)) : loop);
    const turnPts = (pts: Vec3[]): Vec3[] => (flip ? [...pts].reverse() : pts);
    const capBottom: number[][] = [], capTop: number[][] = [];
    const sampledBottom: Vec3[][] = [], sampledTop: Vec3[][] = [];
    const sideFaces: { loop: number[]; ruled: boolean; poly: Vec3[][] }[] = [];
    for (const loop of loops) {
        const n = loop.length;
        const b0 = vertices.length;
        for (const seg of loop) vertices.push(lift(seg.p, false));
        const t0 = vertices.length;
        for (const seg of loop) vertices.push(lift(seg.p, true));
        // Each piece's edge runs as the loop does, unless its arc turns back (then from its end to its start).
        const k = loops.indexOf(loop);
        const backOf: boolean[][] = [[], []];
        const piece = (base: number, i: number, up: boolean) => {
            const [a, b] = [base + i, base + ((i + 1) % n)];
            const seg = loop[i];
            const made = seg.arc ? arc3(k, seg.arc, up) : null;
            const back = made?.back ?? false;
            backOf[up ? 1 : 0][i] = back;
            return { from: back ? b : a, to: back ? a : b, ...(made ? { arc: made.arc } : {}) };
        };
        const be = edges.length;
        loop.forEach((_, i) => edges.push(piece(b0, i, false)));
        const te = edges.length;
        loop.forEach((_, i) => edges.push(piece(t0, i, true)));
        const ve = edges.length;
        loop.forEach((_, i) => edges.push({ from: b0 + i, to: t0 + i }));
        // `along(e, i, up, forward)`: piece i's edge on ring `up` used as the loop runs (forward) or against it.
        const along = (e: number, i: number, up: boolean, forward: boolean) => use(e, forward !== backOf[up ? 1 : 0][i]);
        capBottom.push(loop.map((_, j) => along(be + (n - 1 - j), n - 1 - j, false, false)));
        capTop.push(loop.map((_, i) => along(te + i, i, true, true)));
        const ring = loop.flatMap((_, i) => samplePiece(loop, i));
        sampledBottom.push(ring.map((p) => lift(p, false)).reverse());
        sampledTop.push(ring.map((p) => lift(p, true)));
        loop.forEach((seg, i) => {
            const pts = [...samplePiece(loop, i), segEnd(loop, i)];
            const poly: Vec3[][] = [];
            for (let j = 0; j + 1 < pts.length; j++) poly.push([lift(pts[j], false), lift(pts[j + 1], false), lift(pts[j + 1], true), lift(pts[j], true)]);
            sideFaces.push({ loop: [along(be + i, i, false, true), use(ve + ((i + 1) % n), true), along(te + i, i, true, false), use(ve + i, false)], ruled: !!seg.arc, poly });
        });
    }
    faces.push({ loops: capBottom.map(turn) });
    fallback.push({ outer: turnPts(sampledBottom[0]), ...(sampledBottom.length > 1 ? { holes: sampledBottom.slice(1).map(turnPts) } : {}), shellFace: 0 });
    faces.push({ loops: capTop.map(turn) });
    fallback.push({ outer: turnPts(sampledTop[0]), ...(sampledTop.length > 1 ? { holes: sampledTop.slice(1).map(turnPts) } : {}), shellFace: 1 });
    for (const sf of sideFaces) {
        const k = faces.length;
        faces.push({ loops: [turn(sf.loop)], ...(sf.ruled ? { ruled: true } : {}) });
        for (const q of sf.poly) fallback.push({ outer: turnPts(q), shellFace: k });
    }
    return { vertices, edges, faces, fallback };
}

/**
 * Faceted bodies and face sets as polygons in the frame `m` maps to. A
 * mirroring `m` turns each over so it still faces out.
 * @internal
 */
export class IfcFacets {
    private points = 0;
    private readonly g: IfcModel;
    constructor(g: IfcModel) {
        this.g = g;
    }

    private count(n: number, what: string) {
        if ((this.points += n) > MAX_ITEM_POINTS) throw new IfcUnsupported(what, `more than ${MAX_ITEM_POINTS} points in one element`);
    }

    /** A list of `IfcFace`s (`IfcConnectedFaceSet.CfsFaces`) as polygons. */
    faceList(faces: StepValue | undefined, m: Mat4): ImportFace[] {
        const mirror = det3(m) < 0;
        const out: ImportFace[] = [];
        for (const fv of listOf(faces)) {
            const f = this.g.entity(fv, 'IFCFACE');
            // IfcFace(Bounds); IfcFaceBound(Bound, Orientation); IfcPolyLoop(Polygon)
            const loops = listOf(f.args[0]).map((b) => {
                const bound = this.g.entity(b, 'IFCFACEBOUND');
                const loop = this.g.entity(bound.args[0], 'IFCPOLYLOOP');
                if (loop.type !== 'IFCPOLYLOOP') throw new IfcUnsupported(loop.type, 'a faceted face needs polygon loops');
                const refs = listOf(loop.args[0]);
                this.count(refs.length, f.type);
                let pts = refs.map((p) => apply(m, this.g.point(p)));
                if (isFalse(bound.args[1]) !== mirror) pts = pts.reverse();
                return { outer: bound.type === 'IFCFACEOUTERBOUND', pts };
            });
            if (!loops.length) continue;
            const k = Math.max(0, loops.findIndex((l) => l.outer));
            out.push({ outer: loops[k].pts, ...(loops.length > 1 ? { holes: loops.filter((_, j) => j !== k).map((l) => l.pts) } : {}) });
        }
        return out;
    }

    /**
     * An `IfcClosedShell`, `IfcOpenShell` or `IfcConnectedFaceSet` as one
     * shell by its own topology: its corners are the points its loops
     * name (one corner for each point named, and for points written twice
     * at the same place), its edges the pairs of corners its loops step
     * between, so faces that share an edge in the file share it here.
     * Flat faces only; `fallback` holds the same faces as polygons.
     */
    topoShell(v: StepValue | undefined, m: Mat4): ImportShell {
        const faces = this.shell(v, m);
        const vertices: Vec3[] = [];
        const at = new Map<string, number>();
        const vertex = (p: Vec3): number => {
            const key = `${p[0]},${p[1]},${p[2]}`;
            let k = at.get(key);
            if (k === undefined) { k = vertices.length; vertices.push(p); at.set(key, k); }
            return k;
        };
        // Corner loops first, each face's as the file winds it.
        const ring = (pts: Vec3[]): number[] => {
            const ids = pts.map(vertex).filter((k, i, all) => k !== all[(i + 1) % all.length]);
            return ids.length < 3 ? [] : ids;
        };
        const kept: { face: ImportFace; loops: number[][] }[] = [];
        for (const f of faces) {
            const outer = ring(f.outer);
            if (outer.length) kept.push({ face: f, loops: [outer, ...(f.holes ?? []).map(ring).filter((l) => l.length)] });
        }
        // Writers wind a surface model's faces either way: turn faces over, neighbor by neighbor, until each shared
        // side is run once each way (where the faces allow it; a shell that cannot be is left to the checks).
        const sides = new Map<string, { face: number; ab: boolean }[]>();
        kept.forEach(({ loops }, fi) => loops.forEach((l) => l.forEach((a, i) => {
            const b = l[(i + 1) % l.length];
            const key = a < b ? `${a},${b}` : `${b},${a}`;
            (sides.get(key) ?? sides.set(key, []).get(key)!).push({ face: fi, ab: a < b });
        })));
        const turned = new Int8Array(kept.length); // 0 unseen, 1 as written, -1 turned over
        for (let seed = 0; seed < kept.length; seed++) {
            if (turned[seed]) continue;
            turned[seed] = 1;
            const queue = [seed];
            while (queue.length) {
                const fi = queue.pop()!;
                for (const l of kept[fi].loops) l.forEach((a, i) => {
                    const b = l[(i + 1) % l.length];
                    const users = sides.get(a < b ? `${a},${b}` : `${b},${a}`)!;
                    if (users.length !== 2) return;
                    const me = users.find((u) => u.face === fi)!, other = users.find((u) => u.face !== fi);
                    if (!other || turned[other.face]) return;
                    // Neighbors agree when they run the shared side opposite ways, as each is now turned.
                    turned[other.face] = (me.ab === other.ab ? -1 : 1) * turned[fi] as 1 | -1;
                    queue.push(other.face);
                });
            }
        }
        const edges: ImportShell['edges'] = [];
        const edgeOf = new Map<string, number>();
        const use = (a: number, b: number): number => {
            const key = a < b ? `${a},${b}` : `${b},${a}`;
            let e = edgeOf.get(key);
            if (e === undefined) { e = edges.length; edges.push({ from: Math.min(a, b), to: Math.max(a, b) }); edgeOf.set(key, e); }
            return a < b ? e : -(e + 1);
        };
        const shellFaces: ImportShell['faces'] = [];
        const fallback: ImportFace[] = [];
        kept.forEach(({ face, loops }, fi) => {
            const flip = turned[fi] < 0;
            const oriented = loops.map((l) => (flip ? [...l].reverse() : l));
            const pts = (f: Vec3[]) => (flip ? [...f].reverse() : f);
            fallback.push({ outer: pts(face.outer), ...(face.holes ? { holes: face.holes.map(pts) } : {}), shellFace: shellFaces.length });
            shellFaces.push({ loops: oriented.map((l) => l.map((a, i) => use(a, l[(i + 1) % l.length]))) });
        });
        return { vertices, edges, faces: shellFaces, fallback };
    }

    /** An `IfcClosedShell` or `IfcOpenShell`. */
    shell(v: StepValue | undefined, m: Mat4): ImportFace[] {
        const sh = this.g.entity(v, 'IFCCLOSEDSHELL');
        if (sh.type !== 'IFCCLOSEDSHELL' && sh.type !== 'IFCOPENSHELL' && sh.type !== 'IFCCONNECTEDFACESET') throw new IfcUnsupported(sh.type, 'expected a shell');
        return this.faceList(sh.args[0], m);
    }

    /** `IfcTriangulatedFaceSet` (IFC4: Coordinates, Normals, Closed, CoordIndex, PnIndex; IFC4X3 swaps the second and third). */
    triangulated(e: StepEntity, m: Mat4): ImportFace[] {
        const pts = this.pointList(e.args[0], m);
        // Files written to the IFC4 release before Addendum 1 have NormalIndex
        // here, a list of index triples, not PnIndex: it does not remap points.
        const fifth = listOf(e.args[4]);
        const pn = fifth.every((x) => num(x) !== null) ? fifth.map((x) => num(x)!) : [];
        const at = (k: number | null): Vec3 => {
            const i = k === null ? undefined : pn.length ? pn[k - 1] : k;
            const p = i === undefined ? undefined : pts[i - 1];
            if (!p) throw new IfcUnsupported(e.type, 'an index past the point list');
            return p;
        };
        const mirror = det3(m) < 0;
        const out: ImportFace[] = [];
        const tris = listOf(e.args[3]);
        this.count(tris.length * 3, e.type);
        for (const t of tris) {
            const [a, b, c] = listOf(t).map((x) => at(num(x)));
            if (!a || !b || !c) continue;
            out.push({ outer: mirror ? [a, c, b] : [a, b, c] });
        }
        return out;
    }

    /** `IfcPolygonalFaceSet(Coordinates, Closed, Faces, PnIndex)`. */
    polygonal(e: StepEntity, m: Mat4): ImportFace[] {
        const pts = this.pointList(e.args[0], m);
        const pn = listOf(e.args[3]).map((x) => num(x)!);
        const at = (x: StepValue): Vec3 => {
            const k = num(x);
            const i = k === null ? undefined : pn.length ? pn[k - 1] : k;
            const p = i === undefined ? undefined : pts[i - 1];
            if (!p) throw new IfcUnsupported(e.type, 'an index past the point list');
            return p;
        };
        const mirror = det3(m) < 0;
        const orient = (l: Vec3[]) => (mirror ? l.reverse() : l);
        const out: ImportFace[] = [];
        for (const fv of listOf(e.args[2])) {
            const f = this.g.entity(fv, 'IFCINDEXEDPOLYGONALFACE');
            // IfcIndexedPolygonalFace(CoordIndex); …WithVoids(CoordIndex, InnerCoordIndices)
            const outer = orient(listOf(f.args[0]).map(at));
            this.count(outer.length, e.type);
            const holes = f.type === 'IFCINDEXEDPOLYGONALFACEWITHVOIDS' ? listOf(f.args[1]).map((h) => orient(listOf(h).map(at))) : [];
            out.push({ outer, ...(holes.length ? { holes } : {}) });
        }
        return out;
    }

    private pointList(v: StepValue | undefined, m: Mat4): Vec3[] {
        const list = this.g.entity(v, 'IFCCARTESIANPOINTLIST3D');
        if (list.type !== 'IFCCARTESIANPOINTLIST3D') throw new IfcUnsupported(list.type, 'expected a 3D point list');
        const rows = listOf(list.args[0]);
        this.count(rows.length, list.type);
        const k = this.g.scale;
        return rows.map((r) => { const c = this.g.nums(r, list.type); return apply(m, [c[0] * k, c[1] * k, (c[2] ?? 0) * k]); });
    }
}

/**
 * A box as six faces wound outward, `o` its corner and `a`, `b`, `c` its edges (a right-handed triple).
 * @internal
 */
export function boxFaces(o: V3, a: V3, b: V3, c: V3): ImportFace[] {
    const p = (i: number, j: number, k: number): Vec3 => [o[0] + i * a[0] + j * b[0] + k * c[0], o[1] + i * a[1] + j * b[1] + k * c[1], o[2] + i * a[2] + j * b[2] + k * c[2]];
    const right = dot(cross(a, b), c) > 0;
    const quads: Vec3[][] = [
        [p(0, 0, 0), p(0, 1, 0), p(1, 1, 0), p(1, 0, 0)], [p(0, 0, 1), p(1, 0, 1), p(1, 1, 1), p(0, 1, 1)],
        [p(0, 0, 0), p(1, 0, 0), p(1, 0, 1), p(0, 0, 1)], [p(0, 1, 0), p(0, 1, 1), p(1, 1, 1), p(1, 1, 0)],
        [p(0, 0, 0), p(0, 0, 1), p(0, 1, 1), p(0, 1, 0)], [p(1, 0, 0), p(1, 1, 0), p(1, 1, 1), p(1, 0, 1)],
    ];
    return quads.map((q) => ({ outer: right ? q : q.reverse() }));
}

/**
 * A closed polyhedron's faces wound outward: all turned over when they enclose a negative volume.
 * @internal
 */
export function outward(faces: ImportFace[]): ImportFace[] {
    let v = 0;
    for (const f of faces) {
        const p = f.outer;
        for (let i = 1; i + 1 < p.length; i++) v += dot(p[0], cross(p[i], p[i + 1]));
    }
    return v >= 0 ? faces : faces.map((f) => ({ ...f, outer: [...f.outer].reverse(), ...(f.holes ? { holes: f.holes.map((h) => [...h].reverse()) } : {}) }));
}
