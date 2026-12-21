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
 *   allowance `BA = θ·(r + K·t)` along the bend's arc, `K` from DIN 6935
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
import { dinKFactor } from '../folding/BendAllowance';
import { Matrix4 } from '../math/linear';
import { hypot3 } from '../math/hypot';
import { SHEET_THICKNESS_SPREAD } from '../math/tolerances/sheetReading';
import type { SheetReading } from './SheetReading';
import * as libm from '../math/fdlibm';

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
export function sheetFromPart(mesh: HalfEdgeMesh, reading: SheetReading): SheetFromPartResult {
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
        bends.push({ sides: [a, c], axis: b.axis, radius: b.radius, reach: (theta * (b.radius + dinKFactor(b.radius, t) * t)) / 2 });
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
        ...(own.length ? { creases: own } : {}),
    };
    const miss = plateMiss(mesh, reading, read.sheet, material);
    if (!(miss <= SHEET_THICKNESS_SPREAD * t)) return { ok: false, reason: 'plate-not-part', faceIds: [...flats] };
    return { ok: true, mesh: sheet, material, creaseEdgeIds: read.sheet.creases.map((c) => c.edgeId), miss };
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
