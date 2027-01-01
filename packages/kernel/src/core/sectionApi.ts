/**
 * Sections: where a plane cuts some placed models, as the areas to fill
 * (outlines with their holes, per body), each stretch of an outline naming
 * the face it came from and carrying that face's exact curve, and the
 * lines where the plane crosses open sheets.
 *
 * The cut is `analysis/SectionCut.ts`'s. Between calls each body's
 * plane-free work is kept while the model's change journal (ADR-120) says
 * nothing in it was written, so a plane dragged through a model pays for
 * the plane, not the model; each face's surface is still read through the
 * face model cache, which checks the face's content.
 */
import type { Model } from './Model';
import type { PlacedModel } from './kernelShapes';
import type { Point3 } from './half-edge/KernelQuery';
import type { Point2 } from './analysis/Unfolding';
import type { CurveDef } from './half-edge/KernelQueryGeometry';
import type { HalfEdgeMesh } from './half-edge/HalfEdgeMesh';
import type { JournalReader } from './half-edge/KernelJournal';
import { meshOf, meshOrNull } from './half-edge/ModelTable';
import { Matrix4, Vector2, Vector3 } from './math/linear';
import { ellipsePrincipalForm } from './math/EllipseMath';
import { toDegrees } from './math/Degrees';
import { RESOLUTION_REL } from './math/tolerances/basis';
import {
    SectionCutCache, cutSection, sectionFaceTraces, sectionLoopArea,
    type SectionCurve, type SectionCutBody, type SectionCutFrame, type SectionLoop as CutLoop,
} from './analysis/SectionCut';
import { clipRingsToStrip, ringArea, pointInRing } from './analysis/SectionCutRings';

/**
 * The plane of a {@link section}: a point on it and its normal, which
 * points toward the side the section is seen from.
 *
 * @since 2027-Q1
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface SectionPlane {
    /** A point on the plane, in world units. */
    readonly origin: Point3;
    /** The plane's normal: toward the viewer. Need not be unit length; must not be zero. */
    readonly normal: Point3;
}

/**
 * A strip of the plane to keep, in the section's frame: `u` between its
 * two values, `v` between its two. An axis left out is not limited.
 *
 * @since 2027-Q1
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface SectionStrip {
    /** The range of `u` to keep, lower value first. */
    readonly u?: readonly [number, number];
    /** The range of `v` to keep, lower value first. */
    readonly v?: readonly [number, number];
}

/**
 * The options of {@link section}.
 *
 * @since 2027-Q1
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface SectionOptions {
    /** Keep only this strip of the plane: a stepped section is built from straight runs this way. */
    readonly within?: SectionStrip;
}

/**
 * The plane of a {@link Section} and the axes its points are written in:
 * a point `[u, v]` stands at `origin + u·uAxis + v·vAxis`.
 *
 * @since 2027-Q1
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface SectionFrame {
    /** The plane's point, as given. */
    readonly origin: Point3;
    /** The plane's unit normal, toward the viewer. */
    readonly normal: Point3;
    /** Unit, horizontal and to the viewer's right (`+X` for a plane facing straight up or down). */
    readonly uAxis: Point3;
    /** Unit, `normal × uAxis`: up the page. */
    readonly vAxis: Point3;
}

/**
 * One stretch of an outline, a hole or a trace: where the plane crosses
 * one face, as that face's exact curve, world space, in the loop's
 * direction.
 *
 * @since 2027-Q1
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface SectionPiece {
    /** The face the stretch lies on. */
    readonly faceId: string;
    /** The stretch, in the same definitions `query(model).edgeCurve` hands out. */
    readonly curve: CurveDef;
}

/**
 * An outline or a hole of a {@link SectionRegion}: its pieces, in order
 * around it, and its points in the section's frame.
 *
 * @since 2027-Q1
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface SectionLoop {
    /** The pieces in order: an outline runs counter-clockwise in the frame, a hole clockwise. */
    readonly pieces: readonly SectionPiece[];
    /** The loop sampled within the drawing deviation, `[u, v]` in the frame, not repeating its first point: ready to fill. */
    readonly points: readonly Point2[];
}

/**
 * One area to fill: where the plane passes through a piece of a solid.
 *
 * @since 2027-Q1
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface SectionRegion {
    /** Which body, by its index in what was given (0 for a single model). */
    readonly body: number;
    /** The region's outer boundary. */
    readonly outline: SectionLoop;
    /** The holes in it. */
    readonly holes: readonly SectionLoop[];
    /**
     * The area, from the exact curves (not the points). Where `within`
     * cuts the region, the area of the part kept, from its points.
     */
    readonly area: number;
}

/**
 * Where the plane crosses a body that bounds nothing it can fill: an open
 * sheet, or a solid whose cut does not close. Lines, with nothing to fill.
 *
 * @since 2027-Q1
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface SectionTrace {
    /** Which body, by its index in what was given. */
    readonly body: number;
    /** The trace's piece: one face, one curve. */
    readonly pieces: readonly SectionPiece[];
    /** The trace sampled within the drawing deviation, `[u, v]` in the frame, ends included. */
    readonly points: readonly Point2[];
}

/**
 * What {@link section} returns.
 *
 * @since 2027-Q1
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface Section {
    /** The plane and the axes the points are written in. */
    readonly frame: SectionFrame;
    /** The areas to fill, by body, in the order the bodies were given. */
    readonly regions: readonly SectionRegion[];
    /** Where the plane crosses bodies with nothing to fill. */
    readonly traces: readonly SectionTrace[];
}

// ─── Keeping each body's work between calls ─────────────────────────

const CACHE = new SectionCutCache();
const JOURNALS = new WeakMap<HalfEdgeMesh, { reader: JournalReader; version: number }>();

/** A number that changes whenever the journal says something in `mesh` was written. */
function versionOf(mesh: HalfEdgeMesh): number {
    let j = JOURNALS.get(mesh);
    if (!j) JOURNALS.set(mesh, j = { reader: mesh.journal.listen(), version: 0 });
    const read = j.reader.read();
    if (read.untracked || read.entities.length > 0) j.version++;
    return j.version;
}

// ─── Words ──────────────────────────────────────────────────────────

// (+ 0 writes −0 as 0.)
const tuple = (p: Vector3): Point3 => [p.x + 0, p.y + 0, p.z + 0];

/**
 * A curve of the cut as `CurveDef`s, world space, in its loop's direction:
 * one, or one per rational quadratic Bézier of a parabola or hyperbola.
 */
function curveDefsOf(c: SectionCurve, M: Matrix4): CurveDef[] {
    const rec = c.record;
    if (rec.kind === 'segment' || rec.kind === 'ruling') return [{ kind: 'line', start: tuple(c.point(0)), end: tuple(c.point(1)) }];
    if (c.conic) return [conicDef(c.conic)];
    if (rec.kind === 'conic-rational-bezier') {
        const pieces = rec.pieces.map((piece) => {
            const controls = piece.controls.map((q) => tuple(q.clone().applyMatrix4(M)));
            const weights = [...piece.weights];
            if (c.reversed) { controls.reverse(); weights.reverse(); }
            return { kind: 'bezier' as const, controls, weights };
        });
        return c.reversed ? pieces.reverse() : pieces;
    }
    return [{ kind: 'on-surface', curve: rec.kind }];
}

/**
 * An arc of `center + cos θ·axisU + sin θ·axisV`: a circular arc when the
 * axes are equal and square, else an elliptical one.
 * @internal
 */
export function conicDef(k: { center: Vector3; axisU: Vector3; axisV: Vector3; startAngle: number; sweepAngle: number }): CurveDef {
    const { center, axisU, axisV } = k;
    const start = toDegrees(k.startAngle), sweep = toDegrees(k.sweepAngle);
    const normal = axisU.clone().cross(axisV).normalize();
    const ru = axisU.length(), rv = axisV.length();
    const band = RESOLUTION_REL * Math.max(ru, rv);
    if (Math.abs(ru - rv) <= band && Math.abs(axisU.dot(axisV)) <= band * Math.max(ru, rv)) {
        return { kind: 'arc', center: tuple(center), normal: tuple(normal), radius: ru, refAxis: tuple(axisU.clone().divideScalar(ru)), startDegrees: start, sweepDegrees: sweep };
    }
    return { kind: 'ellipse', ...ellipseAxes(center, axisU, axisV, normal), startDegrees: start, sweepDegrees: sweep };
}

/** An ellipse's conjugate semi-diameters with its principal axes, as `query(model).edgeCurve` writes them. */
function ellipseAxes(center: Vector3, U: Vector3, V: Vector3, normal: Vector3) {
    const pf = ellipsePrincipalForm({ axisU: U, axisV: V });
    return {
        center: tuple(center), axisU: tuple(U), axisV: tuple(V), normal: tuple(normal),
        major: tuple(pf.major), minor: tuple(pf.minor), phaseDegrees: toDegrees(pf.phi),
    };
}

// ─── The query ──────────────────────────────────────────────────────

/** `Z × normal`, or `+X` when the normal is vertical: horizontal and to the viewer's right. */
function acrossOf(n: Vector3): Vector3 {
    const a = new Vector3(0, 0, 1).cross(n);
    return a.lengthSq() > 0 ? a.normalize() : new Vector3(1, 0, 0);
}

function finitePoint(p: unknown): p is Point3 {
    return Array.isArray(p) && p.length === 3 && p.every((x) => typeof x === 'number' && Number.isFinite(x));
}

/**
 * The section of some models by a plane: where the plane passes through
 * solids, the areas to fill (an outline and its holes, per body), and
 * where it crosses open sheets, the lines. Each stretch of an outline
 * names the face it lies on and carries the face's exact curve (a round
 * column cuts to a true circle), and each area is exact, from those
 * curves. A plane lying on a face, or along an edge, gives the section
 * just behind it, seen from the normal's side.
 *
 * Pass one model, or several placed models (a building is many). Points
 * are written in the section's frame (`frame`): `u` across, `v` up the
 * page. Reads the models; changes nothing. Dragging a plane through
 * models that do not change pays for the plane, not the models.
 *
 * @throws TypeError when the plane's origin or normal is not three finite numbers, or the normal is zero.
 * @since 2027-Q1
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function section(scene: Model | readonly PlacedModel[], plane: SectionPlane, options: SectionOptions = {}): Section {
    if (!plane || !finitePoint(plane.origin) || !finitePoint(plane.normal)) {
        throw new TypeError('section: the plane is { origin, normal }, each three finite numbers.');
    }
    const n = new Vector3(...plane.normal);
    if (!(n.length() > 0)) throw new TypeError('section: the plane\'s normal is zero.');
    n.normalize();
    const x = acrossOf(n);
    return sectionInFrame(scene, { origin: new Vector3(...plane.origin), x, y: n.clone().cross(x), z: n }, options, plane.origin);
}

/**
 * {@link section} in a frame of the caller's: `z` the unit normal toward
 * the viewer, `x` and `y` the unit axes the points are written in. A
 * view's section is written in the view's own axes this way.
 * @internal
 */
export function sectionInFrame(
    scene: Model | readonly PlacedModel[], frame: SectionCutFrame, options: SectionOptions = {}, given: Point3 = tuple(frame.origin),
): Section {
    const { origin, x, y, z: n } = frame;
    const single = meshOrNull(scene);
    const placed: SectionCutBody[] = single
        ? [{ mesh: single }]
        : (scene as readonly PlacedModel[]).map((p) => ({ mesh: meshOf(p.model), matrix: p.matrix ? new Matrix4().fromArray(Array.from(p.matrix)) : null }));
    const cut = cutSection(placed, frame, { cache: CACHE, versions: placed.map((b) => versionOf(b.mesh)), keepFaceModels: false });

    const inFrame = (p: Vector3): Point2 => { const q = p.clone().sub(origin); return [q.dot(x) + 0, q.dot(y) + 0]; };
    const loopOf = (l: CutLoop): SectionLoop => ({
        pieces: l.curves.flatMap((c) => curveDefsOf(c, matrixOf(placed[l.body])).map((curve) => ({ faceId: c.faceId, curve }))),
        points: l.points.map(inFrame),
    });
    // A loop of straight pieces is its points: the shoelace formula is exact there.
    const straight = (l: CutLoop) => l.curves.every((c) => c.record.kind === 'segment' || c.record.kind === 'ruling');
    const areaOf = (l: CutLoop, ring: Vector2[]) => straight(l) ? ringArea(ring) : sectionLoopArea(l, { origin, xAxis: x, yAxis: y });
    const strip = options.within;
    const clip = strip ? { xFrom: strip.u?.[0], xTo: strip.u?.[1], yFrom: strip.v?.[0], yTo: strip.v?.[1] } : null;

    const regions: SectionRegion[] = [];
    const byBody = new Map<number, number[]>();
    cut.loops.forEach((l, i) => { const list = byBody.get(l.body); if (list) list.push(i); else byBody.set(l.body, [i]); });
    for (const [body, idx] of [...byBody].sort((a, b) => a[0] - b[0])) {
        for (const group of groupLoops(idx.map((i) => cut.rings[i]), idx)) {
            const outline = cut.loops[group.outer];
            const holes = group.holes.map((i) => cut.loops[i]);
            const exact = areaOf(outline, cut.rings[group.outer]) + group.holes.reduce((s, i) => s + areaOf(cut.loops[i], cut.rings[i]), 0);
            const whole = { body, outline: loopOf(outline), holes: holes.map(loopOf), area: exact };
            if (!clip) { regions.push(whole); continue; }
            const rings = [cut.rings[group.outer], ...group.holes.map((i) => cut.rings[i])];
            const kept = clipRingsToStrip(rings, clip);
            const untouched = kept.length === rings.length && kept.every((r, i) => r === rings[i]);
            if (untouched) { regions.push(whole); continue; }
            for (const g of groupLoops(kept, kept.map((_, i) => i))) {
                const pts = (r: Vector2[]): Point2[] => r.map((p) => [p.x, p.y]);
                regions.push({
                    body,
                    outline: { pieces: whole.outline.pieces, points: pts(kept[g.outer]) },
                    holes: g.holes.map((i) => ({ pieces: [], points: pts(kept[i]) })),
                    area: ringArea(kept[g.outer]) + g.holes.reduce((s, i) => s + ringArea(kept[i]), 0),
                });
            }
        }
    }

    const traces: SectionTrace[] = [];
    for (const body of cut.refused) {
        const b = placed[body];
        for (const face of b.mesh.faces.values()) {
            for (const t of sectionFaceTraces(b.mesh, face, b.matrix ?? null, { point: origin, normal: n }) ?? []) {
                traces.push({ body, pieces: [{ faceId: face.id, curve: traceCurve(t.points, t.conic, t.exact) }], points: t.points.map(inFrame) });
            }
        }
    }
    return { frame: { origin: [...given], normal: tuple(n), uAxis: tuple(x), vAxis: tuple(y) }, regions, traces };
}

function matrixOf(b: SectionCutBody): Matrix4 {
    return b.matrix ? new Matrix4().fromArray(Array.from(b.matrix.elements)) : new Matrix4();
}

/** A trace's curve: the conic it carries, a line, or a curve on the face's surface. */
function traceCurve(points: readonly Vector3[], conic: Parameters<typeof conicDef>[0] | null, exact: boolean): CurveDef {
    if (conic) return conicDef(conic);
    if (exact) return { kind: 'line', start: tuple(points[0]), end: tuple(points[points.length - 1]) };
    return { kind: 'on-surface', curve: 'traced' };
}

/**
 * Rings grouped as `groupRingsWithHoles` groups them (each hole to the
 * smallest outline around its first point), by index.
 */
function groupLoops(rings: readonly Vector2[][], ids: readonly number[]): { outer: number; holes: number[] }[] {
    const outers: { id: number; ring: Vector2[]; area: number; holes: number[] }[] = [];
    const holes: { id: number; ring: Vector2[] }[] = [];
    rings.forEach((ring, k) => {
        if (ring.length < 3) return;
        const a = ringArea(ring);
        if (a > 0) outers.push({ id: ids[k], ring, area: a, holes: [] });
        else if (a < 0) holes.push({ id: ids[k], ring });
    });
    outers.sort((p, q) => p.area - q.area);
    for (const h of holes) outers.find((o) => pointInRing(h.ring[0], o.ring))?.holes.push(h.id);
    return outers.map((o) => ({ outer: o.id, holes: o.holes }));
}
