/**
 * The sheet of a part read as one (`SheetReading.readSheet`): the
 * zero-thickness sheet and the material whose plate (ADR-135,
 * `folding/SheetPlate.ts`) is the part.
 *
 * ADR-135 D2: flat, the sheet is the flat pattern, each crease the center
 * line of the band its bend takes; folded, each panel's plate is the
 * panel less half the bend allowance at each crease, moved across the
 * crease. Here the part is read back into that form:
 *
 * - The sheet's faces are one skin's flats (the reading's `inside`
 *   skin), each with its own edges, holes and curved sides as the file
 *   has them, and facing out of the part, so the plate lies behind them
 *   (`side: 'front'`).
 * - At each bend, each of the two flats is drawn on by half the bend
 *   allowance `BA = θ·(r + K·t)` along the bend's arc, `K` from the shop's
 *   bend table or K-factor when the host gives one, else DIN 6935
 *   (`dinKFactor`: the file does not say), so the two meet on one line,
 *   the crease, once each flat is moved by the translation that puts its
 *   line on its neighbor's. Translations are composed from the first flat
 *   along the tree of bends.
 * - The two edges on each crease are joined (`JoinSeams.joinSeams`) and
 *   marked mountain or valley with the angle it is folded to (as Lay Out
 *   Net marks a net), so the sheet unfolds flat and folds back to the part.
 *
 * Last, the sheet's plate (`sheetPlate`) is laid over the part: every
 * corner of every plate must be a corner of the part's flat it stands
 * for, each plate must lie on the part's side of its face, and each band
 * must be one of the part's bends (axis, radii, angle), all within the
 * reading's thickness spread. The largest miss is returned; a sheet
 * whose plate misses by more is refused (`plate-not-part`), and the part
 * then stays as the file has it. The part's own mesh is not changed.
 *
 * @module
 */
import type { HalfEdge, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { carryGeometryWithVertices } from '../half-edge/CarryTransform';
import { reindexMovedVertices } from '../half-edge/ReindexMovedVertices';
import { joinSeams } from '../half-edge/JoinSeams';
import { kernelQuery } from '../half-edge/KernelQuery';
import { readFoldSheet, type FoldSheet } from '../folding/FoldSheet';
import { sheetMaterialFrom, sheetPlate, type PlainSheetMaterial } from '../folding/SheetPlate';
import { dinKFactor, tableKFactor } from '../folding/BendAllowance';
import { Matrix4 } from '../math/linear';
import { hypot2, hypot3 } from '../math/hypot';
import { SHEET_THICKNESS_SPREAD } from '../math/tolerances/sheetReading';
import type { SheetReading } from './SheetReading';
import * as libm from '../math/fdlibm';
import type { Pattern, Point2 } from './Unfolding';
import type { Vector3Like } from '../math/Vec3Like';
import { sampleHalfEdgeAtParameters } from '../half-edge/EdgeTessellation';

type V = { readonly x: number; readonly y: number; readonly z: number };

/**
 * Why a reading gives no sheet.
 * @internal
 */
export type SheetFromPartRefusal =
    /** A bend's skin face does not lie between exactly two flats. */
    | 'bend-not-between-flats'
    /** A bend edge's end has a curved side: drawing it on would bend that curve. */
    | 'curved-side-at-bend'
    /** The bends do not join the flats into one tree. */
    | 'flats-not-joined'
    /** The moved flats' crease edges did not join, or the sheet does not read as a fold sheet. */
    | 'creases-not-joined'
    /** The sheet's plate is not the part: a corner, a plate's side or a band misses by more than the thickness spread. */
    | 'plate-not-part';

/**
 * A feature cut into a sheet's thickness: a countersink or an engraving,
 * kept with the panel it is cut into (`faceId`), on the side the sheet's
 * faces look toward (`side: 'front'`) or on the plate's other face
 * (`'back'`), in the sheet's own coordinates, in meters.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type SheetFeature =
    | {
        /** A cone round a hole (a countersink). */
        readonly kind: 'countersink';
        /** The panel's face in the sheet. */
        readonly faceId: string;
        /** Cut into the side the sheet's faces look toward (`front`) or the plate's other face (`back`). */
        readonly side: 'front' | 'back';
        /** The center of the cone's wide circle, on the panel's plane. */
        readonly center: Vector3Like;
        /** Unit, from the wide circle into the plate. */
        readonly axis: Vector3Like;
        /** The cone's included angle, in degrees (90 for a common countersink). */
        readonly degrees: number;
        /** The wide circle's diameter. */
        readonly diameter: number;
    }
    | {
        /** A floor part-way into the plate (engraving, a pocket). */
        readonly kind: 'engraving';
        /** The panel's face in the sheet. */
        readonly faceId: string;
        /** Cut into the side the sheet's faces look toward (`front`) or the plate's other face (`back`). */
        readonly side: 'front' | 'back';
        /** The floor's outline, on the panel's plane. */
        readonly outline: readonly Vector3Like[];
        /** How far the floor lies below the skin it is cut from. */
        readonly depth: number;
    };

/**
 * {@link sheetFromPart}'s answer.
 * @internal
 */
export type SheetFromPartResult =
    | {
        readonly ok: true;
        readonly mesh: HalfEdgeMesh;
        readonly material: PlainSheetMaterial;
        readonly creaseEdgeIds: readonly string[];
        /** The farthest the sheet's plate lies from the part: a corner, a plate's side, or a band. */
        readonly miss: number;
        /** Countersinks and engraving, on their panels. */
        readonly features: readonly SheetFeature[];
    }
    | { readonly ok: false; readonly reason: SheetFromPartRefusal; readonly faceIds: readonly string[] };

const sub = (a: V, b: V): V => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const add = (a: V, b: V): V => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });
const scale = (a: V, k: number): V => ({ x: a.x * k, y: a.y * k, z: a.z * k });
const dot = (a: V, b: V) => a.x * b.x + a.y * b.y + a.z * b.z;
const cross = (a: V, b: V): V => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });
const unit = (a: V): V => scale(a, 1 / hypot3(a.x, a.y, a.z));
/** `v` less its part along unit `axis`. */
const across = (v: V, axis: V): V => sub(v, scale(axis, dot(v, axis)));

/** One flat's side of a bend: the half-edges it shares with the bend's skin face. */
interface BendSide {
    readonly flat: string;
    readonly halfEdgeIds: string[];
    /** A point of the shared line. */
    point: V;
    /** Unit, from the axis to the shared line. */
    radial: V;
    /** Unit, along the arc from this flat towards the other (set once both sides are known). */
    tangent: V;
}

interface Bend {
    readonly sides: readonly [BendSide, BendSide];
    readonly axis: V;
    readonly radius: number;
    /** Half the bend allowance. */
    readonly reach: number;
}

const isLine = (h: HalfEdge): boolean => !h.curve || h.curve.type === 'line';

/**
 * The sheet and material whose plate is the part `mesh` read as
 * `reading`. `mesh` is not changed.
 * @internal
 */
export function sheetFromPart(mesh: HalfEdgeMesh, reading: SheetReading, shop?: Pick<PlainSheetMaterial, 'kFactor' | 'bendTable'>): SheetFromPartResult {
    const t = reading.thickness;
    const skin = new Set(reading.inside);
    const bendFaces = new Set(reading.bends.flatMap((b) => [b.insideFaceId, b.outsideFaceId]));
    const flats = new Set([...skin].filter((f) => !bendFaces.has(f)));

    // Each bend's two flats, read on the part.
    const bends: Bend[] = [];
    for (const b of reading.bends) {
        const face = skin.has(b.insideFaceId) ? b.insideFaceId : b.outsideFaceId;
        const sides = new Map<string, BendSide>();
        for (const h of mesh.halfEdges.values()) {
            const flat = h.twin?.face?.id;
            if (h.face?.id !== face || !flat || !flats.has(flat)) continue;
            const point = h.vertex.position;
            const side = sides.get(flat) ?? { flat, halfEdgeIds: [], point, radial: unit(across(sub(point, b.origin), b.axis)), tangent: point };
            side.halfEdgeIds.push(h.twin!.id);
            sides.set(flat, side);
        }
        if (sides.size !== 2) return { ok: false, reason: 'bend-not-between-flats', faceIds: [face] };
        const [a, c] = [...sides.values()];
        // Along the arc from each side towards the other.
        const towards = (from: V, to: V) => { const g = unit(cross(b.axis, from)); return dot(g, to) > 0 ? g : scale(g, -1); };
        a.tangent = towards(a.radial, c.radial);
        c.tangent = towards(c.radial, a.radial);
        const theta = libm.acos(Math.min(1, Math.max(-1, dot(a.radial, c.radial))));
        const K = tableKFactor(shop?.bendTable, theta, b.radius, t) ?? shop?.kFactor ?? dinKFactor(b.radius, t);
        bends.push({ sides: [a, c], axis: b.axis, radius: b.radius, reach: (theta * (b.radius + K * t)) / 2 });
    }

    // Each flat's translation, along the tree of bends from the first.
    const first = [...flats][0];
    const shift = new Map<string, V>([[first, { x: 0, y: 0, z: 0 }]]);
    for (let grew = true; grew;) {
        grew = false;
        for (const b of bends) {
            for (const [from, to] of [[b.sides[0], b.sides[1]], [b.sides[1], b.sides[0]]] as const) {
                if (!shift.has(from.flat) || shift.has(to.flat)) continue;
                const line = (s: BendSide) => add(s.point, scale(s.tangent, b.reach));
                shift.set(to.flat, add(shift.get(from.flat)!, across(sub(line(from), line(to)), b.axis)));
                grew = true;
            }
        }
    }
    if (shift.size !== flats.size) return { ok: false, reason: 'flats-not-joined', faceIds: [...flats].filter((f) => !shift.has(f)) };

    // The flats alone, in a copy.
    const sheet = mesh.clone();
    sheet.deleteEntities(new Set([...sheet.faces.keys()].filter((f) => !flats.has(f))));
    sheet.deleteEntities(new Set([...sheet.halfEdges.values()].filter((h) => !h.face && !h.twin?.face).map((h) => h.id)));
    const used = new Set([...sheet.halfEdges.values()].map((h) => h.vertex.id));
    sheet.deleteEntities(new Set([...sheet.vertices.keys()].filter((v) => !used.has(v))));

    // Draw each flat on to its crease.
    const drawn = new Set<string>();
    for (const b of bends) {
        for (const side of b.sides) {
            for (const id of side.halfEdgeIds) {
                const h = sheet.halfEdges.get(id)!;
                for (const v of [h.vertex, h.twin!.vertex]) {
                    if (drawn.has(v.id)) continue;
                    // Its other edges must be straight to be drawn on.
                    for (const g of sheet.halfEdges.values()) {
                        if (g.vertex === v && g !== h && g !== h.twin && g.twin !== h && !isLine(g)) {
                            return { ok: false, reason: 'curved-side-at-bend', faceIds: [side.flat] };
                        }
                    }
                    const p = add(v.position, scale(side.tangent, b.reach));
                    v.position.set(p.x, p.y, p.z);
                    drawn.add(v.id);
                }
            }
        }
    }
    reindexMovedVertices(sheet, drawn);

    // Move each flat by its translation.
    const vertsOf = new Map<string, Set<string>>();
    for (const h of sheet.halfEdges.values()) {
        if (!h.face) continue;
        const set = vertsOf.get(h.face.id) ?? new Set<string>();
        set.add(h.vertex.id);
        vertsOf.set(h.face.id, set);
    }
    const moved = new Set<string>();
    for (const [flat, verts] of vertsOf) {
        const d = shift.get(flat)!;
        if (d.x === 0 && d.y === 0 && d.z === 0) continue;
        carryGeometryWithVertices(sheet, verts, new Matrix4().makeTranslation(d.x, d.y, d.z));
        for (const id of verts) {
            const v = sheet.vertices.get(id)!;
            v.position.set(v.position.x + d.x, v.position.y + d.y, v.position.z + d.z);
            moved.add(id);
        }
    }
    reindexMovedVertices(sheet, moved);

    const joined = joinSeams(sheet, [...sheet.faces.values()]);
    const read = readFoldSheet(kernelQuery(sheet), [...sheet.faces.keys()]);
    if (joined.joined !== bends.length || !read.ok || read.sheet.creases.length !== bends.length) {
        return { ok: false, reason: 'creases-not-joined', faceIds: [...flats] };
    }

    // Each crease marked with the fold it has.
    for (const c of read.sheet.creases) {
        const h = sheet.halfEdges.get(c.edgeId)!;
        const degrees = (c.angle0 * 180) / Math.PI;
        const mark = { kind: degrees >= 0 ? 'mountain' as const : 'valley' as const, angle: Math.min(180, Math.abs(degrees)) };
        h.crease = { ...mark };
        h.twin!.crease = { ...mark };
    }

    // Each crease's inside radius: the bend whose axis runs nearest it.
    const creaseRadius = read.sheet.creases.map((c) => {
        const mid = scale(add(at(read.sheet.positions, c.start), at(read.sheet.positions, c.end)), 0.5);
        let best = bends[0];
        let bestGap = Infinity;
        for (const b of bends) {
            const line = add(b.sides[0].point, scale(b.sides[0].tangent, b.reach));
            const gap = hypot3(...xyz(across(sub(add(mid, scale(shift.get(b.sides[0].flat)!, -1)), line), b.axis)));
            if (gap < bestGap) { bestGap = gap; best = b; }
        }
        return best.radius;
    });
    const radius = mostCommon(creaseRadius, t);
    const own = read.sheet.creases
        .map((c, k) => ({ edgeId: c.edgeId, radius: creaseRadius[k] }))
        .filter((c) => Math.abs(c.radius - radius) > SHEET_THICKNESS_SPREAD * t);
    const material: PlainSheetMaterial = {
        thickness: t, side: 'front', joint: 'bend', radius,
        ...(shop?.kFactor !== undefined ? { kFactor: shop.kFactor } : {}),
        ...(shop?.bendTable?.length ? { bendTable: shop.bendTable } : {}),
        ...(own.length ? { creases: own } : {}),
    };
    const miss = plateMiss(mesh, reading, read.sheet, material);
    if (!(miss <= SHEET_THICKNESS_SPREAD * t)) return { ok: false, reason: 'plate-not-part', faceIds: [...flats] };
    const features = featuresOf(mesh, reading, flats, shift);
    return { ok: true, mesh: sheet, material, creaseEdgeIds: read.sheet.creases.map((c) => c.edgeId), miss, features };
}

/**
 * How far the plate of `sheet` with `material` lies from the part
 * `mesh` read as `reading`; `Infinity` when it has no plate. A panel's
 * curved sides are left out of the plate: no curved side meets a crease
 * here (`curved-side-at-bend`), so they move with the panel and place
 * nothing; the corners they end at are checked.
 */
function plateMiss(mesh: HalfEdgeMesh, reading: SheetReading, sheet: FoldSheet, material: PlainSheetMaterial): number {
    const t = reading.thickness;
    const plate = sheetPlate({ ...sheet, panelCurvedEdges: sheet.panelCurvedEdges.map(() => []) }, sheet.positions, sheetMaterialFrom(material));
    if (!plate.ok) return Infinity;
    let miss = 0;
    for (const panel of plate.panels) {
        // The panel is the part's flat of the same id.
        const face = mesh.faces.get(sheet.panelIds[panel.panel]);
        if (!face) return Infinity;
        const corners = new Set<V>();
        for (const loop of [face.outerLoop, ...face.innerLoops]) {
            let h = loop;
            if (h) do { corners.add(h.vertex.position); h = h.next!; } while (h && h !== loop);
        }
        const near = (x: number, y: number, z: number) => {
            let best = Infinity;
            for (const c of corners) best = Math.min(best, hypot3(c.x - x, c.y - y, c.z - z));
            return best;
        };
        for (const ring of [panel.outline, ...panel.holes]) {
            for (let i = 0; i < ring.length; i += 3) miss = Math.max(miss, near(ring[i], ring[i + 1], ring[i + 2]));
        }
        // The plate lies behind its face (side 'front'): the part's other skin is at −t along the normal.
        const n = { x: panel.normal[0], y: panel.normal[1], z: panel.normal[2] };
        const o = { x: panel.outline[0], y: panel.outline[1], z: panel.outline[2] };
        let back = Infinity;
        for (const id of reading.outside) {
            const f = mesh.faces.get(id);
            const p = f?.outerLoop?.vertex.position;
            if (!f || !p || f.recognized) continue;
            const depth = dot(sub(p, o), n);
            back = Math.min(back, Math.abs(depth + t) + Math.abs(Math.abs(dot(n, faceNormal(f))) - 1) * t);
        }
        miss = Math.max(miss, back);
    }
    // Each band is one of the part's bends.
    for (const band of plate.bands) {
        const a = { x: band.axis[0], y: band.axis[1], z: band.axis[2] };
        const o = { x: band.axisPoint[0], y: band.axisPoint[1], z: band.axisPoint[2] };
        let best = Infinity;
        for (const b of reading.bends) {
            const off = hypot3(...xyz(across(sub(o, b.origin), b.axis)));
            const tilt = (1 - Math.abs(dot(a, b.axis))) * t;
            best = Math.min(best, Math.max(off, tilt, Math.abs(band.inner - b.radius), Math.abs(band.outer - b.radius - t)));
        }
        miss = Math.max(miss, best);
    }
    return miss;
}

/** A flat face's unit normal from its outer loop (Newell's method). */
function faceNormal(face: { readonly outerLoop: HalfEdge | null }): V {
    let x = 0, y = 0, z = 0;
    let h = face.outerLoop;
    const start = h;
    if (h) do {
        const p = h.twin!.vertex.position, q = h.vertex.position;
        x += (p.y - q.y) * (p.z + q.z);
        y += (p.z - q.z) * (p.x + q.x);
        z += (p.x - q.x) * (p.y + q.y);
        h = h.next;
    } while (h && h !== start);
    return unit({ x, y, z });
}

/**
 * The countersinks and engraving of the part, each on the flat it lies
 * under (the flat whose slab holds it and whose outline it is inside),
 * moved with that flat to the sheet. A feature under no flat is left out.
 */
function featuresOf(mesh: HalfEdgeMesh, reading: SheetReading, flats: ReadonlySet<string>, shift: ReadonlyMap<string, V>): SheetFeature[] {
    const t = reading.thickness;
    const spread = SHEET_THICKNESS_SPREAD * t;
    const planes = [...flats].map((id) => {
        const face = mesh.faces.get(id)!;
        const n = faceNormal(face);
        const rings = loopsOf(face);
        return { id, n, o: rings[0][0], rings };
    });
    // The flat a point lies under, and how deep (0 at the sheet's face, t at the other skin).
    const under = (x: V) => {
        for (const f of planes) {
            const depth = -dot(sub(x, f.o), f.n);
            if (depth < -spread || depth > t + spread) continue;
            if (insideRings(f.rings, add(x, scale(f.n, depth)), f.n)) return { flat: f, depth };
        }
        return null;
    };
    const onSheet = (f: { id: string; n: V; o: V }, x: V) => add(sub(x, scale(f.n, dot(sub(x, f.o), f.n))), shift.get(f.id)!);
    const out: SheetFeature[] = [];
    for (const id of reading.countersunk) {
        const face = mesh.faces.get(id);
        const cone = face?.recognized;
        if (!face || cone?.type !== 'cone') continue;
        const circles = halfEdgesOf(face).map((h) => h.curve).filter((c) => c.type === 'arc');
        if (!circles.length) continue;
        const wide = circles.reduce((a, b) => (b.radius > a.radius ? b : a));
        // A point just outside its wide circle, in the plate.
        const at = under(add(wide.center, scale(wide.refAxis, wide.radius + spread)));
        if (!at) continue;
        const side = at.depth <= t / 2 ? 'front' : 'back';
        const into = side === 'front' ? scale(at.flat.n, -1) : at.flat.n;
        const center = onSheet(at.flat, wide.center);
        // A file may split one cone into pieces (two half cones): one countersink.
        const seen = out.some((f) => f.kind === 'countersink' && f.faceId === at.flat.id && f.side === side
            && Math.abs(f.diameter - 2 * wide.radius) <= spread && hypot3(f.center.x - center.x, f.center.y - center.y, f.center.z - center.z) <= spread);
        if (seen) continue;
        out.push({
            kind: 'countersink', faceId: at.flat.id, side,
            center, axis: into, degrees: (2 * cone.semiAngle * 180) / Math.PI, diameter: 2 * wide.radius,
        });
    }
    for (const id of reading.engraved) {
        const face = mesh.faces.get(id);
        if (!face) continue;
        const ring = loopsOf(face)[0];
        // A point inside the floor: its outline's centroid, else a corner.
        const mid = scale(ring.reduce((a, b) => add(a, b), { x: 0, y: 0, z: 0 }), 1 / ring.length);
        const at = under(mid) ?? under(ring[0]);
        if (!at) continue;
        // The floor faces the skin it was cut from.
        const side = dot(faceNormal(face), at.flat.n) > 0 ? 'front' : 'back';
        const depth = side === 'front' ? at.depth : t - at.depth;
        out.push({ kind: 'engraving', faceId: at.flat.id, side, outline: ring.map((x) => onSheet(at.flat, x)), depth });
    }
    return out;
}

/** Whether `x` (in the rings' plane) is inside the region the closed `rings` bound: crossings of a ray in that plane (even–odd rule). */
function insideRings(rings: readonly (readonly V[])[], x: V, n: V): boolean {
    const u = unit(Math.abs(n.x) < 0.9 ? cross(n, { x: 1, y: 0, z: 0 }) : cross(n, { x: 0, y: 1, z: 0 }));
    const w = cross(n, u);
    const px = dot(x, u), py = dot(x, w);
    let inside = false;
    for (const ring of rings) {
        for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
            const ax = dot(ring[i], u), ay = dot(ring[i], w), bx = dot(ring[j], u), by = dot(ring[j], w);
            if ((ay > py) !== (by > py) && px < ((bx - ax) * (py - ay)) / (by - ay) + ax) inside = !inside;
        }
    }
    return inside;
}

/** Each loop of a face as points: its vertices, and samples along its curved edges. */
function loopsOf(face: { readonly outerLoop: HalfEdge | null; readonly innerLoops: readonly HalfEdge[] }): V[][] {
    return [face.outerLoop, ...face.innerLoops].map((loop) => {
        const pts: V[] = [];
        let h = loop;
        if (h) do {
            pts.push(h.twin!.vertex.position);
            if (h.curve.type !== 'line') pts.push(...sampleHalfEdgeAtParameters(h, [0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875]));
            h = h.next!;
        } while (h && h !== loop);
        return pts;
    });
}

function halfEdgesOf(face: { readonly outerLoop: HalfEdge | null; readonly innerLoops: readonly HalfEdge[] }): HalfEdge[] {
    const out: HalfEdge[] = [];
    for (const loop of [face.outerLoop, ...face.innerLoops]) {
        let h = loop;
        if (h) do { out.push(h); h = h.next!; } while (h && h !== loop);
    }
    return out;
}

/**
 * A feature laid on a flat pattern: on the piece of its panel, in the
 * page's coordinates.
 * @internal
 */
export type PatternFeature = NonNullable<Pattern['features']>[number];

/**
 * `features` of the sheet `mesh` laid on `pattern`, the sheet unfolded
 * with no material (ADR-135 D2: flat, the sheet is the flat pattern). A
 * flat piece is the panel moved rigidly to the page, so each feature
 * goes with the map that takes the piece's corners from the panel to
 * the page. A feature whose panel has no flat piece is left out.
 * @internal
 */
export function placeFeatures(mesh: HalfEdgeMesh, pattern: Pattern, features: readonly SheetFeature[]): PatternFeature[] {
    const maps = new Map<string, (x: V) => Point2>();
    for (const island of pattern.islands) {
        for (const piece of island.pieces) {
            if (piece.method !== 'planar' || maps.has(piece.faceId)) continue;
            // Corners: each edge's first point on the page, and its half-edge's start in the model.
            const pairs: { a: V; b: Point2 }[] = [];
            for (const e of piece.edges) {
                const h = mesh.halfEdges.get(e.halfEdgeId);
                if (h?.twin && e.path.length) pairs.push({ a: h.twin.vertex.position, b: e.path[0] });
            }
            const map = rigidMap(pairs);
            if (map) maps.set(piece.faceId, map);
        }
    }
    const out: PatternFeature[] = [];
    for (const f of features) {
        const map = maps.get(f.faceId);
        if (!map) continue;
        if (f.kind === 'countersink') out.push({ kind: 'countersink', faceId: f.faceId, side: f.side, center: map(f.center), degrees: f.degrees, diameter: f.diameter });
        else out.push({ kind: 'engraving', faceId: f.faceId, side: f.side, outline: f.outline.map(map), depth: f.depth });
    }
    return out;
}

/**
 * The map of a plane in space to the page that takes `pairs`' points in
 * space to theirs on the page: a frame from the first point and the two
 * others farthest from it and from their line, matched on the page.
 */
function rigidMap(pairs: readonly { a: V; b: Point2 }[]): ((x: V) => Point2) | null {
    if (pairs.length < 3) return null;
    const p = pairs[0];
    let q = pairs[1];
    for (const c of pairs) if (hypot3(...xyz(sub(c.a, p.a))) > hypot3(...xyz(sub(q.a, p.a)))) q = c;
    const e1 = unit(sub(q.a, p.a));
    let r = pairs[0], most = 0;
    for (const c of pairs) {
        const off = hypot3(...xyz(across(sub(c.a, p.a), e1)));
        if (off > most) { most = off; r = c; }
    }
    if (r === p) return null;
    const e2 = unit(across(sub(r.a, p.a), e1));
    // The same frame on the page, its second axis on the side `r` lies.
    const bx = q.b[0] - p.b[0], by = q.b[1] - p.b[1];
    const bl = hypot2(bx, by);
    const f1: Point2 = [bx / bl, by / bl];
    const rx = r.b[0] - p.b[0], ry = r.b[1] - p.b[1];
    const turn = f1[0] * ry - f1[1] * rx >= 0 ? 1 : -1;
    const f2: Point2 = [-f1[1] * turn, f1[0] * turn];
    return (x) => {
        const d = sub(x, p.a);
        const u = dot(d, e1), w = dot(d, e2);
        return [p.b[0] + u * f1[0] + w * f2[0], p.b[1] + u * f1[1] + w * f2[1]];
    };
}

function at(positions: Float64Array, i: number): V {
    return { x: positions[3 * i], y: positions[3 * i + 1], z: positions[3 * i + 2] };
}

const xyz = (v: V): [number, number, number] => [v.x, v.y, v.z];

/** The radius most creases have, radii within the thickness spread counted as one. */
function mostCommon(radii: readonly number[], t: number): number {
    let best = radii[0] ?? 0;
    let bestCount = 0;
    for (const r of radii) {
        const count = radii.filter((q) => Math.abs(q - r) <= SHEET_THICKNESS_SPREAD * t).length;
        if (count > bestCount) { bestCount = count; best = r; }
    }
    return best;
}
