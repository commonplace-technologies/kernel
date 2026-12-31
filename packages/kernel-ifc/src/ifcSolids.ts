/**
 * IFC solids as the import IR's shells and faces (`ImportIR.ts`): an
 * extruded profile as an exact shell (flat caps, flat sides on straight
 * pieces, the kernel's ruled face on arcs), and faceted B-reps, surface
 * models and face sets as polygons. Every point lands in the frame the
 * caller's matrix names.
 * @internal
 */
import type { ImportFace, ImportShell, ImportShellArc, ImportShellTrim, ImportSurfaceFace, Vec3 } from '@commonplace-technologies/kernel/step-support';
import type { StepEntity, StepValue } from '@commonplace-technologies/kernel/step-support';
import { apply, applyDir, cross, det3, dot, IfcModel, IfcUnsupported, isFalse, len, listOf, num, unit, type Mat4, type V3 } from './ifcModel';
import { arcsAsSpans, segEnd, type Loop2, type Profile2 } from './ifcProfile';
import { crossesItself, touchesItself } from './ifcLoopCrossing';
import { bezElevated, bezSamples } from './ifcSpline';
import { ANGULAR_RESOLUTION, RESOLUTION_REL, UNIT_ZERO, say, sentences } from '@commonplace-technologies/kernel/step-support';
import { hypot2, hypot3 } from '@commonplace-technologies/kernel/step-support';
import { triangulateRings } from '@commonplace-technologies/kernel/step-support';
import { libm } from '@commonplace-technologies/kernel/step-support';
import { maxOf, pushAll } from '@commonplace-technologies/kernel/step-support';

/** Most points one item may hold: a guard against a file that names one point a billion times. */
const MAX_ITEM_POINTS = 2_000_000;

/**
 * The similarity factor of a matrix's linear part, or null when it scales unevenly or shears.
 * @internal
 */
export function similarityScale(m: Mat4): number | null {
    const cols = [[m[0], m[1], m[2]], [m[4], m[5], m[6]], [m[8], m[9], m[10]]];
    const s = cols.map(len);
    const tol = RESOLUTION_REL * maxOf(s);
    if (Math.abs(s[0] - s[1]) > tol || Math.abs(s[0] - s[2]) > tol) return null;
    if (Math.abs(dot(cols[0], cols[1])) > tol * s[0] || Math.abs(dot(cols[0], cols[2])) > tol * s[0] || Math.abs(dot(cols[1], cols[2])) > tol * s[0]) return null;
    return s[0];
}

/** Points along a loop piece, its start included and its end left out. */
function samplePiece(loop: Loop2, i: number): [number, number][] {
    const s = loop[i];
    if (s.bez) return bezSamples(s.bez, 8);
    if (!s.arc) return [s.p];
    const { c, r, a0, sweep } = s.arc;
    const k = Math.max(2, Math.ceil(Math.abs(sweep) / (Math.PI / 12)));
    const out: [number, number][] = [s.p];
    for (let j = 1; j < k; j++) { const a = a0 + (sweep * j) / k; out.push([c[0] + r * libm.cos(a), c[1] + r * libm.sin(a)]); }
    return out;
}

/**
 * A tapered extrusion's end loops, checked to match its start loops piece
 * for piece: as many loops and pieces, each arc above an arc of the same
 * angles, each straight piece above one parallel to it, so every side is
 * flat or the ruled face between two parallel arcs (part of a cone).
 */
function taperedEnds(loops: Loop2[], ends: Loop2[], what: string): Loop2[] {
    const differ = () => new IfcUnsupported(what, sentences(say('ifc-why.end-profile-not-start-profile')));
    if (ends.length !== loops.length) throw differ();
    return loops.map((loop, k) => {
        const top = ends[k];
        if (top.length !== loop.length) throw differ();
        loop.forEach((a, i) => {
            const b = top[i];
            if (!a.bez !== !b.bez) throw differ();
            if (a.bez && b.bez) {
                // A ruled NURBS face between two spans of one degree and weights.
                if (a.bez.weights.length !== b.bez.weights.length || a.bez.weights.some((w, j) => Math.abs(w - b.bez!.weights[j]) > RESOLUTION_REL * w)) throw differ();
                return;
            }
            if (!a.arc !== !b.arc) throw differ();
            if (a.arc && b.arc) {
                if (Math.abs(a.arc.a0 - b.arc.a0) > ANGULAR_RESOLUTION || Math.abs(a.arc.sweep - b.arc.sweep) > ANGULAR_RESOLUTION) throw differ();
                return;
            }
            const ea = segEnd(loop, i), eb = segEnd(top, i);
            const da = [ea[0] - a.p[0], ea[1] - a.p[1]], db = [eb[0] - b.p[0], eb[1] - b.p[1]];
            const la = hypot2(da[0], da[1]), lb = hypot2(db[0], db[1]);
            // Parallel and the same way: a side between them is a flat trapezoid.
            if (!(lb > 0) || Math.abs(da[0] * db[1] - da[1] * db[0]) > ANGULAR_RESOLUTION * la * lb || da[0] * db[0] + da[1] * db[1] <= 0) throw differ();
        });
        return top;
    });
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
export function extrusionShell(profile: Profile2, v: V3, m: Mat4, end?: Profile2): ImportShell {
    const what = end ? 'IFCEXTRUDEDAREASOLIDTAPERED' : 'IFCEXTRUDEDAREASOLID';
    const s = similarityScale(m);
    // Under an uneven scale a circle's arc is an ellipse's: its rational quadratic spans, mapped, are exactly that.
    const even = (l: Loop2) => (s === null ? arcsAsSpans(l) : l);
    const loops = [profile.outer, ...profile.holes].map(even);
    if (!(Math.abs(v[2]) > 0)) throw new IfcUnsupported(what, sentences(say('ifc-why.extrusion-lying-profile-s-plane')));
    // The top ring: the profile moved by `v`, or the end profile moved by `v` (a taper), piece for piece.
    const ends = end ? taperedEnds(loops, [end.outer, ...end.holes].map(even), what) : loops;
    const mirror = det3(m) < 0;
    // Faces wound for an extrusion toward +z in a right-handed frame; turned over otherwise.
    const flip = (v[2] < 0) !== mirror;
    const vertices: Vec3[] = [];
    const edges: ImportShell['edges'] = [];
    const faces: ImportShell['faces'] = [];
    const fallback: ImportFace[] = [];
    const lift = (p: readonly number[], up: boolean): V3 => apply(m, up ? [p[0] + v[0], p[1] + v[1], v[2]] : [p[0], p[1], 0]);
    /** Piece `i` of loop `k` on ring `up`: the start profile's below, the end profile's above. */
    const pieceOf = (k: number, i: number, up: boolean) => (up ? ends : loops)[k][i];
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
    const sideFaces: { loop: number[]; ruled: boolean; poly: Vec3[][]; surface?: ImportSurfaceFace }[] = [];
    /** A span lifted to ring `up` as an edge's rational Bézier (cubic at least), its ends the edge's vertices. */
    const liftBez = (b: NonNullable<Loop2[number]['bez']>, from: Vec3, to: Vec3, up: boolean) => {
        const e = bezElevated(b, 3);
        const controls = e.controls.map((c) => lift(c, up));
        controls[0] = from;
        controls[controls.length - 1] = to;
        return { controls, weights: e.weights };
    };
    for (const loop of loops) {
        const n = loop.length;
        const k = loops.indexOf(loop);
        const top = ends[k];
        const b0 = vertices.length;
        for (const seg of loop) vertices.push(lift(seg.p, false));
        const t0 = vertices.length;
        for (const seg of top) vertices.push(lift(seg.p, true));
        // Each piece's edge runs as the loop does, unless its arc turns back (then from its end to its start).
        const backOf: boolean[][] = [[], []];
        const piece = (base: number, i: number, up: boolean) => {
            const [a, b] = [base + i, base + ((i + 1) % n)];
            const seg = pieceOf(k, i, up);
            if (seg.bez) { backOf[up ? 1 : 0][i] = false; return { from: a, to: b, bezier: liftBez(seg.bez, vertices[a], vertices[b], up) }; }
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
        sampledBottom.push(loop.flatMap((_, i) => samplePiece(loop, i)).map((p) => lift(p, false)).reverse());
        sampledTop.push(top.flatMap((_, i) => samplePiece(top, i)).map((p) => lift(p, true)));
        loop.forEach((seg, i) => {
            const pts = [...samplePiece(loop, i), segEnd(loop, i)];
            const tops = [...samplePiece(top, i), segEnd(top, i)];
            const poly: Vec3[][] = [];
            for (let j = 0; j + 1 < pts.length; j++) poly.push([lift(pts[j], false), lift(pts[j + 1], false), lift(tops[j + 1], true), lift(tops[j], true)]);
            const sideLoop = [along(be + i, i, false, true), use(ve + ((i + 1) % n), true), along(te + i, i, true, false), use(ve + i, false)];
            sideFaces.push({ loop: sideLoop, ruled: !!seg.arc, poly, ...(seg.bez ? { surface: sideSurface(edges[be + i].bezier!, edges[te + i].bezier!, flip) } : {}) });
        });
    }
    faces.push({ loops: capBottom.map(turn) });
    fallback.push({ outer: turnPts(sampledBottom[0]), ...(sampledBottom.length > 1 ? { holes: sampledBottom.slice(1).map(turnPts) } : {}), shellFace: 0 });
    faces.push({ loops: capTop.map(turn) });
    fallback.push({ outer: turnPts(sampledTop[0]), ...(sampledTop.length > 1 ? { holes: sampledTop.slice(1).map(turnPts) } : {}), shellFace: 1 });
    for (const sf of sideFaces) {
        const k = faces.length;
        faces.push({ loops: [turn(sf.loop)], ...(sf.ruled ? { ruled: true } : {}), ...(sf.surface ? { surface: sf.surface } : {}), ...(sf.surface && sf.surface.nurbs.degreeU > 3 ? { trims: [rectangleTrims(flip)] } : {}) });
        for (const q of sf.poly) fallback.push({ outer: turnPts(q), shellFace: k });
    }
    return { vertices, edges, faces, fallback };
}

/**
 * The ruled NURBS face between the span edges `bottom` and `top` (one
 * degree, one set of weights): straight across (as a cubic), `u` along the spans as
 * the loop runs (turned when `flip`, so `S_u × S_v` stays the outward
 * normal), `v` from bottom to top. With equal weights in both rows the
 * surface at `(u, v)` is `(1 − v)·B(u) + v·T(u)`, which gives its samples.
 * @internal
 */
export function sideSurface(bottom: { controls: Vec3[]; weights: number[] }, top: { controls: Vec3[]; weights: number[] }, flip: boolean): ImportSurfaceFace {
    const order = (x: Vec3[]) => (flip ? [...x].reverse() : x);
    const b = order(bottom.controls), t = order(top.controls), w = flip ? [...bottom.weights].reverse() : bottom.weights;
    const d = b.length - 1;
    // Cubic across as well (the straight ruling raised to degree 3, its controls at thirds): the kernel holds an untrimmed patch bicubic.
    const controls: Vec3[] = [];
    const weights: number[] = [];
    for (let i = 0; i <= d; i++) {
        for (let j = 0; j <= 3; j++) {
            const f = j / 3;
            controls.push([b[i][0] + f * (t[i][0] - b[i][0]), b[i][1] + f * (t[i][1] - b[i][1]), b[i][2] + f * (t[i][2] - b[i][2])]);
            weights.push(w[i]);
        }
    }
    const nurbs = { degreeU: d, degreeV: 3, countU: d + 1, countV: 4, controls, weights, knotsU: [...Array(d + 1).fill(0), ...Array(d + 1).fill(1)], knotsV: [0, 0, 0, 0, 1, 1, 1, 1] };
    // The rational Bézier rows at u, by de Casteljau's algorithm on the homogeneous controls.
    const row = (pts: Vec3[], u: number): Vec3 => {
        let q = pts.map((p, i) => [p[0] * w[i], p[1] * w[i], p[2] * w[i], w[i]]);
        while (q.length > 1) q = q.slice(1).map((x, i) => x.map((c, e) => (1 - u) * q[i][e] + u * c));
        return [q[0][0] / q[0][3], q[0][1] / q[0][3], q[0][2] / q[0][3]];
    };
    const samples: ImportSurfaceFace['samples'] = [];
    for (const u of [0.25, 0.5, 0.75]) {
        const lo = row(b, u), hi = row(t, u);
        for (const v of [0.25, 0.75]) samples.push({ uv: [u, v], p: [lo[0] + v * (hi[0] - lo[0]), lo[1] + v * (hi[1] - lo[1]), lo[2] + v * (hi[2] - lo[2])] });
    }
    return { nurbs, samples };
}

/**
 * The trims of a side face that is its whole surface (the kernel holds a
 * patch above degree 3 only with its trims): the four sides of the unit
 * square in `(u, v)`, each a straight cubic, in the order the face's loop
 * uses its edges (bottom, far end, top, near end; from the far bottom
 * corner when the loop was turned).
 */
function rectangleTrims(flip: boolean): ImportShellTrim[] {
    const corners: [number, number][] = flip ? [[1, 0], [1, 1], [0, 1], [0, 0]] : [[0, 0], [1, 0], [1, 1], [0, 1]];
    return corners.map((a, i) => {
        const b = corners[(i + 1) % 4];
        const at = (f: number): [number, number] => [a[0] + f * (b[0] - a[0]), a[1] + f * (b[1] - a[1])];
        return { pieces: [{ controls: [at(0), at(1 / 3), at(2 / 3), at(1)], weights: [1, 1, 1, 1] }], tolerance: 0 };
    });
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
        if ((this.points += n) > MAX_ITEM_POINTS) throw new IfcUnsupported(what, sentences(say('ifc-why.too-many-points', { count: MAX_ITEM_POINTS })));
    }

    /** A list of `IfcFace`s (`IfcConnectedFaceSet.CfsFaces`) as polygons. */
    faceList(faces: StepValue | undefined, m: Mat4): ImportFace[] {
        const mirror = det3(m) < 0;
        const out: ImportFace[] = [];
        for (const fv of listOf(faces)) {
            const read = this.g.faceLoops(fv, (f) => ({ type: f.type, loops: listOf(f.args[0]).map((b) => {
                // IfcFace(Bounds); IfcFaceBound(Bound, Orientation); IfcPolyLoop(Polygon)
                const bound = this.g.entity(b, 'IFCFACEBOUND');
                const loop = this.g.entity(bound.args[0], 'IFCPOLYLOOP');
                if (loop.type !== 'IFCPOLYLOOP') throw new IfcUnsupported(loop.type, sentences(say('ifc-why.faceted-face-needs-polygon-loops')));
                const refs = listOf(loop.args[0]);
                // GEM111: no point within the precision of the one before it (the first after the last included).
                const raw = refs.map((p) => this.g.point(p));
                let near = 0;
                const kept = raw.filter((p, i) => {
                    const q = raw[(i + raw.length - 1) % raw.length];
                    const repeat = raw.length > 1 && hypot3(p[0] - q[0], p[1] - q[1], p[2] - q[2]) <= this.g.eps;
                    if (repeat) near++;
                    return !repeat;
                });
                return { outer: bound.type === 'IFCFACEOUTERBOUND', reversed: isFalse(bound.args[1]), named: refs.length, near, pts: kept };
            }) }));
            const loops = read.loops.map((l) => {
                this.count(l.named, read.type);
                if (l.near) this.g.rules.note('GEM111', l.near);
                let pts = l.pts.map((p) => apply(m, p));
                if (l.reversed !== mirror) pts = pts.reverse();
                return { outer: l.outer, pts };
            });
            if (!loops.length) continue;
            const k = Math.max(0, loops.findIndex((l) => l.outer));
            const face: ImportFace = { outer: loops[k].pts, ...(loops.length > 1 ? { holes: loops.filter((_, j) => j !== k).map((l) => l.pts) } : {}) };
            // BRP001: a face whose boundary crosses itself bounds no one area; one that only touches itself does, and is read.
            const selfMeet = crossingFace(face, this.g.eps * scaleOf(m));
            if (selfMeet) this.g.rules.note('BRP001');
            if (selfMeet === 'crosses') throw new IfcUnsupported(read.type, sentences(say('ifc-why.face-boundary-crosses-itself-brp001')));
            // BRP003: a face not flat within the precision is not one plane; its own points, as triangles, are.
            const normal = bentNormal(face, this.g.eps * scaleOf(m));
            if (normal) {
                this.g.rules.note('BRP003');
                pushAll(out, asTriangles(face, normal));
            } else out.push(face);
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
        const ring = (ids: number[]): number[] => {
            const out = ids.filter((k, i, all) => k !== all[(i + 1) % all.length]);
            return out.length < 3 ? [] : out;
        };
        const kept: { face: ImportFace; loops: number[][] }[] = [];
        for (const f of faces) {
            // A corner named from several faces is one point: each face's polygon holds the corner's own (the same
            // coordinates), not a copy of its own.
            const outerIds = f.outer.map(vertex);
            const holeIds = (f.holes ?? []).map((h) => h.map(vertex));
            f.outer = outerIds.map((k) => vertices[k]);
            if (f.holes) f.holes = holeIds.map((h) => h.map((k) => vertices[k]));
            const outer = ring(outerIds);
            if (outer.length) kept.push({ face: f, loops: [outer, ...holeIds.map(ring).filter((l) => l.length)] });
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
        if (sh.type !== 'IFCCLOSEDSHELL' && sh.type !== 'IFCOPENSHELL' && sh.type !== 'IFCCONNECTEDFACESET') throw new IfcUnsupported(sh.type, sentences(say('ifc-why.expected-shell')));
        return this.faceList(sh.args[0], m);
    }

    /** `IfcTriangulatedFaceSet` (IFC4: Coordinates, Normals, Closed, CoordIndex, PnIndex; IFC4X3 swaps the second and third). */
    triangulated(e: StepEntity, m: Mat4): { faces: ImportFace[]; missing: number } {
        const { faces, missing } = this.triangles(e, m);
        return { faces: faces.filter((f): f is ImportFace => f !== null), missing };
    }

    /**
     * The triangles of a triangulated face set or network, in the file's
     * order: `null` for one that names a point the point list does not
     * hold (left out and counted in `missing`, rather than losing the
     * whole surface), unless every triangle does.
     */
    private triangles(e: StepEntity, m: Mat4): { faces: (ImportFace | null)[]; missing: number } {
        const pts = this.pointList(e.args[0], m);
        // Files written to the IFC4 release before Addendum 1 have NormalIndex
        // here, a list of index triples, not PnIndex: it does not remap points.
        const fifth = listOf(e.args[4]);
        const pn = fifth.every((x) => num(x) !== null) ? fifth.map((x) => num(x)!) : [];
        const at = (k: number | null): Vec3 | undefined => {
            const i = k === null ? undefined : pn.length ? pn[k - 1] : k;
            return i === undefined ? undefined : pts[i - 1];
        };
        const mirror = det3(m) < 0;
        const out: (ImportFace | null)[] = [];
        const tris = listOf(e.args[3]);
        this.count(tris.length * 3, e.type);
        let missing = 0;
        for (const t of tris) {
            const [a, b, c] = listOf(t).map((x) => at(num(x)));
            if (!a || !b || !c) { out.push(null); missing++; continue; }
            out.push({ outer: mirror ? [a, c, b] : [a, b, c] });
        }
        if (tris.length && missing === tris.length) throw new IfcUnsupported(e.type, sentences(say('ifc-why.index-past-point-list')));
        return { faces: out, missing };
    }

    /**
     * `IfcTriangulatedIrregularNetwork(Coordinates, Normals, Closed,
     * CoordIndex, PnIndex, Flags)`: a terrain. Flags give each triangle
     * -2 (an invisible void) or -1 (an invisible hole), left out as the
     * file says, or bits 1, 2 and 4 for a breakline on its first, second
     * or third edge. A triangle on a breakline (either side) merges with
     * no other, so the breakline stays an edge even between coplanar
     * triangles; the rest merge as any faces do.
     */
    tin(e: StepEntity, m: Mat4): { faces: ImportFace[]; holes: number; breaklines: number; missing: number } {
        const { faces: all, missing } = this.triangles(e, m);
        const flags = listOf(e.args[5]).map((x) => num(x) ?? 0);
        // The flags run one to a triangle, the left-out ones too.
        if (flags.length !== all.length) return { faces: all.filter((f): f is ImportFace => f !== null), holes: 0, breaklines: 0, missing };
        const edgeKey = (f: ImportFace, k: number) => {
            const a = f.outer[k].join(','), b = f.outer[(k + 1) % 3].join(',');
            return a < b ? `${a}|${b}` : `${b}|${a}`;
        };
        const lines = new Set<string>();
        all.forEach((f, i) => { if (f) for (let k = 0; k < 3; k++) if (flags[i] > 0 && flags[i] & (1 << k)) lines.add(edgeKey(f, k)); });
        const kept: ImportFace[] = [];
        let holes = 0;
        all.forEach((f, i) => {
            if (!f) return;
            if (flags[i] < 0) { holes++; return; }
            const onLine = lines.size > 0 && [0, 1, 2].some((k) => lines.has(edgeKey(f, k)));
            kept.push(onLine ? { ...f, mergeGroup: this.g.mergeGroups++ } : f);
        });
        return { faces: kept, holes, breaklines: lines.size, missing };
    }

    /** `IfcPolygonalFaceSet(Coordinates, Closed, Faces, PnIndex)`. */
    polygonal(e: StepEntity, m: Mat4): ImportFace[] {
        const pts = this.pointList(e.args[0], m);
        const pn = listOf(e.args[3]).map((x) => num(x)!);
        const at = (x: StepValue): Vec3 => {
            const k = num(x);
            const i = k === null ? undefined : pn.length ? pn[k - 1] : k;
            const p = i === undefined ? undefined : pts[i - 1];
            if (!p) throw new IfcUnsupported(e.type, sentences(say('ifc-why.index-past-point-list')));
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
            const face: ImportFace = { outer, ...(holes.length ? { holes } : {}) };
            // TAS001: a polygon whose boundary crosses itself bounds no one area; one that only touches itself does, and is read.
            const selfMeet = crossingFace(face, this.g.eps * scaleOf(m));
            if (selfMeet) this.g.rules.note('TAS001');
            if (selfMeet === 'crosses') throw new IfcUnsupported(e.type, sentences(say('ifc-why.face-boundary-crosses-itself-tas001')));
            // A polygon not flat within the precision is not one plane; its own points, as triangles, are (as BRP003 for faceted faces).
            const normal = bentNormal(face, this.g.eps * scaleOf(m));
            if (normal) {
                this.g.rules.note('BRP003');
                pushAll(out, asTriangles(face, normal));
            } else out.push(face);
        }
        return out;
    }

    private pointList(v: StepValue | undefined, m: Mat4): Vec3[] {
        const list = this.g.entity(v, 'IFCCARTESIANPOINTLIST3D');
        if (list.type !== 'IFCCARTESIANPOINTLIST3D') throw new IfcUnsupported(list.type, sentences(say('ifc-why.expected-3d-point-list')));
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

/**
 * A revolved profile as one exact shell (`IfcRevolvedAreaSolid`): the
 * profile in the xy plane of the frame `m` maps from, turned right-handed
 * through `angle` (radians, up to a whole turn) about the line through
 * `origin` along `axis` (unit, in that plane). Each straight piece sweeps
 * the kernel's ruled face between the circles its ends sweep (a
 * cylinder, a cone), or a flat ring where it is square to the axis; a
 * part turn has flat caps at both ends. The profile must lie on one side
 * of the axis, clear of it, and its pieces be straight: an arc would
 * sweep a torus, which is not read yet. `fallback` holds the same faces
 * as polygons.
 * @internal
 */
export function revolutionShell(profile: Profile2, origin: V3, axis: V3, angle: number, m: Mat4): ImportShell {
    const what = 'IFCREVOLVEDAREASOLID';
    const loops = [profile.outer, ...profile.holes];
    if (loops.some((l) => l.some((s) => s.arc))) throw new IfcUnsupported(what, sentences(say('ifc-why.revolved-arc-torus-not-read')));
    if (!(angle > 0) || angle > 2 * Math.PI * (1 + RESOLUTION_REL)) throw new IfcUnsupported(what, sentences(say('ifc-why.angle-not-part-turn')));
    const whole = Math.abs(angle - 2 * Math.PI) <= 2 * Math.PI * RESOLUTION_REL;
    const s = similarityScale(m);
    if (s === null) throw new IfcUnsupported(what, sentences(say('ifc-why.revolution-under-uneven-scale-not')));
    if (Math.abs(axis[2]) > UNIT_ZERO) throw new IfcUnsupported(what, sentences(say('ifc-why.axis-out-of-plane')));
    const d = unit([axis[0], axis[1], 0]);
    // The side of the axis each point lies on: + to its left in the profile's plane (where the turn sweeps toward +z).
    const side = (p: readonly number[]) => d[0] * (p[1] - origin[1]) - d[1] * (p[0] - origin[0]);
    const sides = loops.flat().map((seg) => side(seg.p));
    const reach = maxOf(sides.map(Math.abs));
    if (!(reach > 0) || sides.some((x) => Math.abs(x) <= RESOLUTION_REL * reach) || (sides.some((x) => x > 0) && sides.some((x) => x < 0))) {
        throw new IfcUnsupported(what, sentences(say('ifc-why.profile-reaches-axis-not-read')));
    }
    const left = sides[0] > 0;
    const mirror = det3(m) < 0;
    // Faces wound as an extrusion toward +z would be, turned over where the turn sweeps toward -z.
    const flip = !left !== mirror;
    const along = (p: readonly number[]) => (p[0] - origin[0]) * d[0] + (p[1] - origin[1]) * d[1];
    const nW = unit(applyDir(m, d));
    const normal: V3 = mirror ? [-nW[0], -nW[1], -nW[2]] : nW;
    /** A profile point turned by `phi` about the axis, in the frame `m` maps to. */
    const turned = (p: readonly number[], phi: number): V3 => {
        const t = along(p);
        const c = [origin[0] + t * d[0], origin[1] + t * d[1], 0];
        const r = [p[0] - c[0], p[1] - c[1], 0];
        const q = cross(d, r);
        return apply(m, [c[0] + libm.cos(phi) * r[0] + libm.sin(phi) * q[0], c[1] + libm.cos(phi) * r[1] + libm.sin(phi) * q[1], libm.sin(phi) * q[2]]);
    };
    /** The circle a profile point sweeps, turning positively about `normal`, or about its opposite (`against`). */
    const circleOf = (p: readonly number[], against: boolean): ImportShellArc => {
        const t = along(p);
        const c: V3 = [origin[0] + t * d[0], origin[1] + t * d[1], 0];
        const r: V3 = [p[0] - c[0], p[1] - c[1], 0];
        const n: V3 = against ? [-normal[0], -normal[1], -normal[2]] : normal;
        return { center: apply(m, c), normal: n, refAxis: unit(applyDir(m, r)), radius: len(r) * s, startAngle: 0, sweepAngle: angle };
    };
    const vertices: Vec3[] = [];
    const edges: ImportShell['edges'] = [];
    const faces: ImportShell['faces'] = [];
    const fallback: ImportFace[] = [];
    const use = (e: number, forward: boolean) => (forward ? e : -(e + 1));
    const turn = (loop: number[]): number[] => (flip ? [...loop].reverse().map((u) => -(u + 1)) : loop);
    const turnPts = (pts: Vec3[]): Vec3[] => (flip ? [...pts].reverse() : pts);
    const steps = Math.max(2, Math.ceil(angle / (Math.PI / 12)));
    const startCap: number[][] = [], endCap: number[][] = [];
    const startPts: Vec3[][] = [], endPts: Vec3[][] = [];
    for (const loop of loops) {
        const n = loop.length;
        const s0 = vertices.length;
        for (const seg of loop) vertices.push(turned(seg.p, 0));
        const e0 = whole ? s0 : vertices.length;
        if (!whole) for (const seg of loop) vertices.push(turned(seg.p, angle));
        // A piece square to the axis sweeps a flat ring; in a whole turn it then needs no seam.
        const square = loop.map((seg, i) => Math.abs(along(seg.p) - along(segEnd(loop, i))) <= RESOLUTION_REL * reach);
        // A whole ring's inner circle is a hole in it, and the kernel's whole-circle holes turn about their face's
        // outward normal (as the extrusion's do): such a circle turns about `-normal` where the ring faces that way.
        const outward = (i: number) => Math.abs(side(segEnd(loop, i))) > Math.abs(side(loop[i].p));
        const against = loop.map(() => false);
        loop.forEach((_, i) => {
            if (!whole || !square[i]) return;
            const faceSign = (outward(i) ? 1 : -1) * (flip ? -1 : 1);
            if (faceSign < 0) against[outward(i) ? i : (i + 1) % n] = true;
        });
        const ce = edges.length;
        loop.forEach((seg, i) => edges.push({ from: s0 + i, to: e0 + i, arc: circleOf(seg.p, against[i]) }));
        /** Circle `i` used turning positively about `normal` (forward) or the other way. */
        const circ = (i: number, forward: boolean) => use(ce + i, forward !== against[i]);
        const se: number[] = [], ee: number[] = [];
        loop.forEach((_, i) => {
            if (whole && square[i]) { se.push(-1); ee.push(-1); return; }
            se.push(edges.length);
            edges.push({ from: s0 + i, to: s0 + ((i + 1) % n) });
            if (whole) { ee.push(se[i]); return; }
            ee.push(edges.length);
            edges.push({ from: e0 + i, to: e0 + ((i + 1) % n) });
        });
        if (!whole) {
            startCap.push(loop.map((_, j) => use(se[n - 1 - j], false)));
            endCap.push(loop.map((_, i) => use(ee[i], true)));
            startPts.push(loop.map((seg) => turned(seg.p, 0)).reverse());
            endPts.push(loop.map((seg) => turned(seg.p, angle)));
        }
        loop.forEach((seg, i) => {
            const j = (i + 1) % n, q = segEnd(loop, i);
            const k = faces.length;
            if (whole && square[i]) {
                // A whole flat ring: the circle farther out its outer loop. Turned about the axis the piece runs out from
                // the axis (its normal +axis) or in toward it; either way the loop below winds about that normal.
                const out = outward(i);
                const loopsOf = [[circ(j, true)], [circ(i, false)]];
                faces.push({ loops: (out ? loopsOf : [loopsOf[1], loopsOf[0]]).map(turn) });
            } else {
                faces.push({ loops: [turn([use(se[i], true), circ(j, true), use(ee[i], false), circ(i, false)])], ...(square[i] ? {} : { ruled: true }) });
            }
            for (let t = 0; t < steps; t++) {
                const a0 = (angle * t) / steps, a1 = (angle * (t + 1)) / steps;
                fallback.push({ outer: turnPts([turned(seg.p, a0), turned(q, a0), turned(q, a1), turned(seg.p, a1)]), shellFace: k });
            }
        });
    }
    if (!whole) {
        const k = faces.length;
        faces.push({ loops: startCap.map(turn) });
        fallback.push({ outer: turnPts(startPts[0]), ...(startPts.length > 1 ? { holes: startPts.slice(1).map(turnPts) } : {}), shellFace: k });
        faces.push({ loops: endCap.map(turn) });
        fallback.push({ outer: turnPts(endPts[0]), ...(endPts.length > 1 ? { holes: endPts.slice(1).map(turnPts) } : {}), shellFace: k + 1 });
    }
    return { vertices, edges, faces, fallback };
}

/** The largest factor by which `m` stretches a length. */
function scaleOf(m: Mat4): number {
    return Math.max(hypot3(m[0], m[1], m[2]), hypot3(m[4], m[5], m[6]), hypot3(m[8], m[9], m[10]));
}

/**
 * A face's normal by Newell's method on its outer loop when some point of
 * its loops lies more than `eps` from the plane through the outer loop's
 * points (BRP003), or null when it is flat.
 */
function bentNormal(face: ImportFace, eps: number): V3 | null {
    const outer = face.outer;
    if (outer.length < 4 && !face.holes?.length) return null;
    let nx = 0, ny = 0, nz = 0, cx = 0, cy = 0, cz = 0;
    for (let i = 0; i < outer.length; i++) {
        const p = outer[i], q = outer[(i + 1) % outer.length];
        nx += (p[1] - q[1]) * (p[2] + q[2]); ny += (p[2] - q[2]) * (p[0] + q[0]); nz += (p[0] - q[0]) * (p[1] + q[1]);
        cx += p[0]; cy += p[1]; cz += p[2];
    }
    const l = hypot3(nx, ny, nz);
    if (!(l > 0)) return null;
    const k = outer.length;
    cx /= k; cy /= k; cz /= k;
    const flat = [outer, ...(face.holes ?? [])].every((pts) => pts.every((p) => Math.abs(((p[0] - cx) * nx + (p[1] - cy) * ny + (p[2] - cz) * nz) / l) <= eps));
    return flat ? null : [nx / l, ny / l, nz / l];
}

/** Whether a loop of `face`, seen along its outer loop's Newell normal, crosses itself (`crossesItself`, as SWE001 for profiles) or only touches itself (`touchesItself`). */
function crossingFace(face: ImportFace, eps: number): 'crosses' | 'touches' | null {
    const outer = face.outer;
    if (outer.length < 4 && !face.holes?.length) return null;
    let nx = 0, ny = 0, nz = 0;
    for (let i = 0; i < outer.length; i++) {
        const p = outer[i], q = outer[(i + 1) % outer.length];
        nx += (p[1] - q[1]) * (p[2] + q[2]); ny += (p[2] - q[2]) * (p[0] + q[0]); nz += (p[0] - q[0]) * (p[1] + q[1]);
    }
    // A bow tie's Newell normal is nothing: then the largest turn of two pieces in a row gives the plane.
    const newell = hypot3(nx, ny, nz) > 0;
    for (let i = 0; !newell && i < outer.length; i++) {
        const [a, b, c] = [outer[i], outer[(i + 1) % outer.length], outer[(i + 2) % outer.length]];
        const t = cross([b[0] - a[0], b[1] - a[1], b[2] - a[2]], [c[0] - b[0], c[1] - b[1], c[2] - b[2]]);
        if (hypot3(t[0], t[1], t[2]) > hypot3(nx, ny, nz)) [nx, ny, nz] = t;
    }
    const l = hypot3(nx, ny, nz);
    if (!(l > 0)) return null;
    const n: V3 = [nx / l, ny / l, nz / l];
    const u = unit(cross(Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0], n)), v = cross(n, u);
    const loops = [outer, ...(face.holes ?? [])].map((pts) => pts.map((p) => ({ p: [dot(p, u), dot(p, v)] as [number, number] })));
    if (loops.some((pts) => crossesItself(pts, eps))) return 'crosses';
    return loops.some((pts) => touchesItself(pts, eps)) ? 'touches' : null;
}

/** A face as triangles over its own points (earcut, every point kept), each wound as the face, seen along `n`. */
function asTriangles(face: ImportFace, n: V3): ImportFace[] {
    const a: V3 = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    const u = unit(cross(a, n)), v = cross(n, u);
    const pts = [face.outer, ...(face.holes ?? [])];
    const all = pts.flat();
    const flat = all.flatMap((p) => [dot(p, u), dot(p, v)]);
    const holeIdx: number[] = [];
    let at = face.outer.length;
    for (const h of face.holes ?? []) { holeIdx.push(at); at += h.length; }
    const tris = triangulateRings(flat, holeIdx);
    const out: ImportFace[] = [];
    for (let i = 0; i + 2 < tris.length; i += 3) {
        const [p, q, r] = [all[tris[i]], all[tris[i + 1]], all[tris[i + 2]]];
        // Earcut winds as it pleases: turn each triangle to face along n.
        const t = dot(cross([q[0] - p[0], q[1] - p[1], q[2] - p[2]], [r[0] - p[0], r[1] - p[1], r[2] - p[2]]), n);
        out.push({ outer: t >= 0 ? [p, q, r] : [p, r, q] });
    }
    return out;
}

/**
 * How a shell's faces use its edges and hang together: whether each edge
 * is used twice, once each way (GEM001), and how many pieces of faces
 * joined by shared edges it has (BRP002).
 * @internal
 */
export function shellUse(shell: ImportShell): { twiceEachWay: boolean; pieces: number } {
    const fwd = new Int32Array(shell.edges.length), back = new Int32Array(shell.edges.length);
    const faceOf: number[][] = shell.edges.map(() => []);
    shell.faces.forEach((f, fi) => f.loops.forEach((l) => l.forEach((r) => {
        const e = r >= 0 ? r : -r - 1;
        if (r >= 0) fwd[e]++; else back[e]++;
        faceOf[e].push(fi);
    })));
    let twiceEachWay = true;
    for (let e = 0; e < fwd.length; e++) if (fwd[e] !== 1 || back[e] !== 1) { twiceEachWay = false; break; }
    // Pieces: faces joined through the edges they share (union–find).
    const up = shell.faces.map((_, i) => i);
    const root = (i: number): number => { while (up[i] !== i) { up[i] = up[up[i]]; i = up[i]; } return i; };
    for (const fs of faceOf) for (let k = 1; k < fs.length; k++) up[root(fs[k])] = root(fs[0]);
    let pieces = 0;
    up.forEach((_, i) => { if (root(i) === i) pieces++; });
    return { twiceEachWay, pieces };
}
