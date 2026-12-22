/**
 * The face-kind pair table: for every pair of surface forms the kernel
 * holds, where the two surfaces meet (the exact form of the curve and its
 * algebraic degree) and how `faceFaceCurves` answers (the method, the curve
 * records it writes, whether it certifies the topology). Each row is a
 * case `FaceKindPairs.test.ts` runs, so the table cannot drift from the
 * code: a change to a solver that changes an answer fails that row.
 *
 * ## The forms
 *
 * The forms are geometric, not stored kinds (ADR-134: cylinders, cones,
 * spheres and tori are recognized on the stored kinds, not added as kinds):
 *
 * | Form | Stored as | Surface degree |
 * |---|---|---|
 * | plane | `planar` | 1 |
 * | cylinder | `ruled` on two coaxial arcs of one radius | 2 |
 * | cone | `ruled` on two coaxial arcs (a frustum); a pointed cone is `trimmed-rail` | 2 |
 * | sphere | rational patches (`sphereTorusOf` reads the form) | 2 |
 * | torus | rational patches (`sphereTorusOf` reads the form) | 4 |
 * | ruled | `ruled` on two cubic Bézier rails (also `developable-bezier`, `trimmed-rail`) | at most 6 |
 * | tangent developable | `tangent-developable` over a cubic Bézier | at most 4 |
 * | patch | `rational-bezier-bicubic-patch`, `nurbs-surface-bicubic` | at most 18 |
 *
 * A tensor-product surface of degrees `(m, n)` has implicit degree at most
 * `2mn` (so 6 for cubic rails, 18 for a bicubic patch); the tangent
 * developable of a space cubic is a quartic.
 *
 * ## The degree column
 *
 * The degree of the intersection curve, at most the product of the two
 * surfaces' degrees (Bézout's theorem), less what the two surfaces share at
 * infinity: a sphere holds the absolute conic once and a torus twice, so a
 * sphere and a sphere meet in a circle (4 − 2), a sphere and a torus in a
 * quartic (8 − 4), two tori in an octic (16 − 8). A special position can
 * split the curve (two circles: `2 + 2`) or lower it.
 *
 * ## The closed-form column
 *
 * `yes` where the curve has a closed form the kernel could write (a line,
 * a conic, a circle; a curve with one point on each ruling, which the
 * kernel writes per ruling); `no` where it has none in general (a quartic
 * of two quadrics has genus 1 and no rational parametrization), so a trace
 * is the exact answer: evaluated to rounding on both surfaces, its topology
 * settled at two resolutions (ADR-108 D2).
 *
 * ## The gap column
 *
 * A row whose curve has a closed form the kernel does not write (it
 * traces instead), or whose answer it does not certify, names that and the
 * kernel issue that follows it. ADR-108 D2 keeps a closed form only on
 * measurement against the general solve, so a missing closed form is a
 * candidate, not a promise; a fix flips its row here.
 * @internal
 */
import { Matrix4, Quaternion, Vector3 } from './linear';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import type { BezierCurve } from '../half-edge/EdgeCurve';
import { LINE_CURVE } from '../half-edge/EdgeCurve';
import { carryGeometryWithVertices } from '../half-edge/CarryTransform';
import { cylinder, revolveOpen, sphere, torus } from '../half-edge/RevolvedSolids.testutil';
import { FRAMES, bicubicPatch, handFace, tangentDevelopable } from './CurveSurfaceIntersection.testutil';
import type { FaceFaceMethod } from './FaceIntersection';

/**
 * A surface form of the table.
 * @internal
 */
export type Form = 'plane' | 'cylinder' | 'cone' | 'sphere' | 'torus' | 'ruled' | 'tangent developable' | 'patch';

/**
 * The forms, in the table's order.
 * @internal
 */
export const FORMS: readonly Form[] = ['plane', 'cylinder', 'cone', 'sphere', 'torus', 'ruled', 'tangent developable', 'patch'];

/**
 * The degree of each form's implicit equation (at most, for the last three).
 * @internal
 */
export const FORM_DEGREE: Readonly<Record<Form, number>> = {
    plane: 1, cylinder: 2, cone: 2, sphere: 2, torus: 4, ruled: 6, 'tangent developable': 4, patch: 18,
};

// ─── Shapes ──────────────────────────────────────────────────────────

/**
 * A rigid placement: turned by `angle` about `axis` (through the origin), then moved by `move`.
 * @internal
 */
export interface Pose {
    axis?: readonly [number, number, number];
    angle?: number;
    move?: readonly [number, number, number];
}

function matrixOf(p: Pose): Matrix4 {
    const q = new Quaternion().setFromAxisAngle(new Vector3(...(p.axis ?? [0, 0, 1])).normalize(), p.angle ?? 0);
    const m = new Matrix4().compose(new Vector3(...(p.move ?? [0, 0, 0])), q, new Vector3(1, 1, 1));
    return m;
}

/** `mesh` placed by each pose in turn, its curves and surfaces carried with its vertices. */
function posed(mesh: HalfEdgeMesh, ...poses: Pose[]): HalfEdgeMesh {
    for (const p of poses) {
        const m = matrixOf(p);
        for (const v of mesh.vertices.values()) v.position.applyMatrix4(m);
        carryGeometryWithVertices(mesh, new Set(mesh.vertices.keys()), m);
    }
    return mesh;
}

const walls = (m: HalfEdgeMesh): Face[] => [...m.faces.values()].filter((f) => f.surface.kind !== 'planar');

/**
 * The shapes the rows meet. Each is centered near the origin, about 4 across;
 * a solid of revolution is about the z axis and gives its curved walls (four
 * quarter pieces, as Revolve builds them).
 * @internal
 */
export const SHAPES = {
    /** The plane z = 0, an 18-unit square. */
    plane: (): HalfEdgeMesh => {
        const m = new HalfEdgeMesh(), s = 9;
        const P = (x: number, y: number) => new Vector3(x, y, 0);
        handFace(m, [P(-s, -s), P(s, -s), P(s, s), P(-s, s)], () => ({ kind: 'planar' }));
        return m;
    },
    /** A cylinder of radius `r`, z from −3 to 3. */
    cylinder: (r = 1): HalfEdgeMesh => posed(cylinder(r, 6), { move: [0, 0, -3] }),
    /** A frustum narrowing upward: radius 2 at z = −2, 0.5 at z = 2. */
    frustum: (): HalfEdgeMesh => posed(revolveOpen([0, 0], [{ to: [2, 0] }, { to: [0.5, 4] }, { to: [0, 4] }]), { move: [0, 0, -2] }),
    /** A frustum widening upward: radius 0.4 at z = −2, 3 at z = 2. */
    frustumUp: (): HalfEdgeMesh => posed(revolveOpen([0, 0], [{ to: [0.4, 0] }, { to: [3, 4] }, { to: [0, 4] }]), { move: [0, 0, -2] }),
    /** A pointed cone: radius 2 at z = −2, apex at z = 2. */
    pointedCone: (): HalfEdgeMesh => posed(revolveOpen([0, 0], [{ to: [2, 0] }, { to: [0, 4] }]), { move: [0, 0, -2] }),
    /** A sphere of radius 1.5 about the origin. */
    sphere: (): HalfEdgeMesh => sphere(1.5),
    /** A ring torus, tube radius 0.6 about the circle of radius 2 in z = 0. */
    torus: (): HalfEdgeMesh => torus(2, 0.6),
    /** A ruled face on two cubic Bézier rails that twist against each other (not developable). */
    ruled: (): HalfEdgeMesh => {
        const m = new HalfEdgeMesh();
        const P = (x: number, y: number, z: number) => new Vector3(x, y, z);
        const a: BezierCurve = { type: 'bezier-cubic', controls: [P(-3, -2, 0), P(-1, -2, 1.5), P(1, -2, -1), P(3, -2, 0.5)] };
        const b: BezierCurve = { type: 'bezier-cubic', controls: [P(-3, 2, 0.6), P(-1, 2, -1.2), P(1, 2, 1.4), P(3, 2, -0.3)] };
        handFace(m, [a.controls[0], a.controls[3], b.controls[3], b.controls[0]],
            (ring) => ({ kind: 'ruled', railA: ring[0], railB: ring[2] }), { curves: [a, LINE_CURVE, b, LINE_CURVE] });
        return m;
    },
    /** The tangent developable of a space cubic (`CurveSurfaceIntersection.testutil`), centered. */
    tangentDevelopable: (): HalfEdgeMesh => posed(tangentDevelopable(FRAMES[0]).mesh, { move: [-1.5, -0.6, -0.75] }),
    /** A rational bicubic Bézier dome (`CurveSurfaceIntersection.testutil`), centered. */
    patch: (): HalfEdgeMesh => posed(bicubicPatch(FRAMES[0]).mesh, { move: [0, 0, -0.6] }),
};

/**
 * A shape of {@link SHAPES} by name, with its argument if it takes one.
 * @internal
 */
export type ShapeName = keyof typeof SHAPES;

/**
 * One side of a row: a shape, placed.
 * @internal
 */
export interface Side {
    shape: ShapeName;
    arg?: number;
    pose?: Pose;
}

/**
 * The faces of a side: the plane's one face, or a shape's curved faces.
 * @internal
 */
export function facesOf(s: Side): Face[] {
    const make = SHAPES[s.shape] as (arg?: number) => HalfEdgeMesh;
    const mesh = posed(make(s.arg), ...(s.pose ? [s.pose] : []));
    return s.shape === 'plane' ? [...mesh.faces.values()] : walls(mesh);
}

/** `|ρ − r(z)|` over the slant, for a surface of revolution about z whose radius runs `r0 + k·(z − z0)`. */
const revolutionDistance = (r0: number, z0: number, k: number) => (p: Vector3) =>
    Math.abs(Math.hypot(p.x, p.y) - (r0 + k * (p.z - z0))) / Math.hypot(1, k);

/** Each analytic shape's distance from its surface, in the shape's own frame (the free forms have none). */
const IMPLICIT: Partial<Record<ShapeName, (arg?: number) => (p: Vector3) => number>> = {
    plane: () => (p) => Math.abs(p.z),
    cylinder: (r = 1) => revolutionDistance(r, 0, 0),
    frustum: () => revolutionDistance(2, -2, -0.375),
    frustumUp: () => revolutionDistance(0.4, -2, 0.65),
    pointedCone: () => revolutionDistance(2, -2, -0.5),
    sphere: () => (p) => Math.abs(p.length() - 1.5),
    torus: () => (p) => Math.abs(Math.hypot(Math.hypot(p.x, p.y) - 2, p.z) - 0.6),
};

/**
 * A side's distance from its surface by the shape's implicit equation
 * (never the solver), or `null` for a free form.
 * @internal
 */
export function implicitOf(s: Side): ((p: Vector3) => number) | null {
    const f = IMPLICIT[s.shape]?.(s.arg);
    if (!f) return null;
    const inv = s.pose ? matrixOf(s.pose).invert() : null;
    return (p) => f(inv ? p.clone().applyMatrix4(inv) : p);
}

/** A plane through `p` square to `n`: the plane shape turned so z goes to `n`, then moved to `p`. */
function planeAt(p: readonly [number, number, number], n: readonly [number, number, number]): Side {
    const z = new Vector3(0, 0, 1), to = new Vector3(...n).normalize();
    const axis = new Vector3().crossVectors(z, to);
    const angle = Math.atan2(axis.length(), z.dot(to));
    return { shape: 'plane', pose: { axis: axis.length() > 0 ? [axis.x, axis.y, axis.z] : [1, 0, 0], angle, move: p } };
}

// ─── The rows ────────────────────────────────────────────────────────

/**
 * What `faceFaceCurves` returns for a row, over every pair of the two sides' faces.
 * @internal
 */
export interface Answer {
    /** The methods of the pairs that met (a curve or an overlap). */
    methods: FaceFaceMethod[];
    /**
     * The curve forms: `plane-section:<record kind>` (with `:parabola` or
     * `:hyperbola` on a conic), `ruled-branch`, `ruling`, `marched`.
     */
    forms: string[];
    /** Some pair returned an overlap region. */
    overlap: boolean;
    /** Every pair's topology agreed at two resolutions. */
    certified: boolean;
}

/**
 * A row of the table.
 * @internal
 */
export interface Row {
    a: Form;
    b: Form;
    /** `general`, or the special position. */
    position: string;
    /** Where the two surfaces meet, in exact terms. */
    curve: string;
    /** The curve's algebraic degree (see the module doc). */
    degree: string;
    /** Whether the curve has a closed form (see the module doc). */
    closedForm: 'yes' | 'no' | 'region';
    /** The kernel's answer. */
    answer: Answer;
    /** A shortfall, with its issue: a closed form the kernel does not write, or an answer it does not certify. */
    gap?: string;
    /** The case the test runs. */
    sides: [Side, Side];
}

/** The general placement of the second side: turned and moved off the first's axes. */
const GENERAL: Pose = { axis: [0, 1, 0], angle: 0.7, move: [0.35, 0.25, 0.4] };

const SIDE: Record<Form, Side> = {
    plane: { shape: 'plane' },
    cylinder: { shape: 'cylinder' },
    cone: { shape: 'frustum' },
    sphere: { shape: 'sphere' },
    torus: { shape: 'torus' },
    ruled: { shape: 'ruled' },
    'tangent developable': { shape: 'tangentDevelopable' },
    patch: { shape: 'patch' },
};

const ans = (methods: FaceFaceMethod[], forms: string[], certified = true, overlap = false): Answer => ({ methods, forms, overlap, certified });
const PS = (k: string) => `plane-section:${k}`;
const TRACED = ans(['march'], ['marched']);
const TRACED_UNCERTIFIED = ans(['march'], ['marched'], false);
/** The tangent developable's rows that the march does not certify. */
const TD_GAP = { gap: 'issue 1033: the march does not certify the topology' };
const ADR106 = ans(['ruled-trace'], ['ruled-branch']);

/** A general row: the second side turned and moved off the first. */
function general(a: Form, b: Form, curve: string, closedForm: Row['closedForm'], answer: Answer, extra: Partial<Row> = {}): Row {
    const i = FORMS.indexOf(a), j = FORMS.indexOf(b);
    const deg = FORM_DEGREE[a] * FORM_DEGREE[b];
    const upTo = ['ruled', 'tangent developable', 'patch'].includes(a) || ['ruled', 'tangent developable', 'patch'].includes(b);
    if (i > j) throw new Error(`row ${a} × ${b}: forms out of order`);
    return {
        a, b, position: 'general', curve, closedForm, answer,
        degree: `${upTo ? 'at most ' : ''}${deg}`,
        sides: [SIDE[a], { ...SIDE[b], pose: GENERAL }],
        ...extra,
    };
}


/** A special row: the two sides as given. */
function special(
    a: Form, b: Form, position: string, curve: string, degree: string, closedForm: Row['closedForm'], answer: Answer,
    sides: [Side, Side], extra: Partial<Row> = {},
): Row {
    return { a, b, position, curve, degree, closedForm, answer, sides, ...extra };
}

/** The point at distance `r` from the z axis, at angle `t` from x, in z = 0. */
const polar = (r: number, t: number): [number, number, number] => [r * Math.cos(t), r * Math.sin(t), 0];

const SPACE = 'a space curve';
const PLANE_CURVE = 'a plane curve, one point on each ruling';

/**
 * Every pair of forms in general position, then the special positions.
 * @internal
 */
export const ROWS: readonly Row[] = [
    // ── General position: every pair of forms ─────────────────────────
    general('plane', 'plane', 'a line', 'yes', ans(['plane-section'], [PS('segment')])),
    general('plane', 'cylinder', 'an ellipse', 'yes', ans(['plane-section'], [PS('ellipse')])),
    general('plane', 'cone', 'a conic (an ellipse here)', 'yes', ans(['plane-section'], [PS('ellipse')])),
    general('plane', 'sphere', 'a circle', 'yes', ans(['plane-section'], [PS('circle')])),
    general('plane', 'torus', 'a spiric section (a plane quartic)', 'no', ans(['plane-section'], [PS('traced')])),
    general('plane', 'ruled', PLANE_CURVE, 'yes', ans(['plane-section'], [PS('traced')])),
    general('plane', 'tangent developable', PLANE_CURVE, 'yes', ans(['plane-section'], [PS('traced')])),
    general('plane', 'patch', 'a plane curve', 'no', ans(['plane-section'], [PS('traced')])),
    general('cylinder', 'cylinder', SPACE, 'no', ADR106),
    general('cylinder', 'cone', SPACE, 'no', ADR106),
    general('cylinder', 'sphere', SPACE, 'no', TRACED),
    general('cylinder', 'torus', SPACE, 'no', TRACED),
    general('cylinder', 'ruled', SPACE, 'no', ADR106),
    general('cylinder', 'tangent developable', SPACE, 'no', TRACED_UNCERTIFIED, TD_GAP),
    general('cylinder', 'patch', SPACE, 'no', TRACED),
    general('cone', 'cone', SPACE, 'no', ADR106),
    general('cone', 'sphere', SPACE, 'no', TRACED),
    general('cone', 'torus', SPACE, 'no', TRACED),
    general('cone', 'ruled', SPACE, 'no', ADR106),
    general('cone', 'tangent developable', SPACE, 'no', TRACED_UNCERTIFIED, TD_GAP),
    general('cone', 'patch', SPACE, 'no', TRACED),
    general('sphere', 'sphere', 'a circle', 'yes', TRACED, { degree: '2', gap: 'issue 1031: two spheres always meet in a circle, but the coaxial solve reads the mirrored crossing of the two profiles as a parallel on the axis and gives way to the march' }),
    general('sphere', 'torus', SPACE, 'no', TRACED, { degree: '4' }),
    general('sphere', 'ruled', SPACE, 'no', TRACED),
    general('sphere', 'tangent developable', SPACE, 'no', TRACED_UNCERTIFIED, TD_GAP),
    general('sphere', 'patch', SPACE, 'no', TRACED),
    general('torus', 'torus', SPACE, 'no', TRACED, { degree: '8' }),
    general('torus', 'ruled', SPACE, 'no', TRACED),
    general('torus', 'tangent developable', SPACE, 'no', TRACED_UNCERTIFIED, TD_GAP),
    general('torus', 'patch', SPACE, 'no', TRACED),
    general('ruled', 'ruled', SPACE, 'no', ADR106),
    general('ruled', 'tangent developable', SPACE, 'no', TRACED_UNCERTIFIED, TD_GAP),
    general('ruled', 'patch', SPACE, 'no', TRACED),
    general('tangent developable', 'tangent developable', SPACE, 'no', TRACED_UNCERTIFIED, TD_GAP),
    general('tangent developable', 'patch', SPACE, 'no', TRACED_UNCERTIFIED, TD_GAP),
    general('patch', 'patch', SPACE, 'no', TRACED),

    // ── Special positions ────────────────────────────────────────────
    special('plane', 'cylinder', 'square to the axis', 'a circle', '2', 'yes', ans(['plane-section'], [PS('circle')]),
        [{ shape: 'cylinder' }, planeAt([0, 0, 0.5], [0, 0, 1])]),
    special('plane', 'cylinder', 'along the axis', 'two rulings', '1 + 1', 'yes', ans(['plane-section'], [PS('ruling')]),
        [{ shape: 'cylinder' }, planeAt(polar(0.5, Math.PI / 4), polar(1, Math.PI / 4))]),
    special('plane', 'cylinder', 'tangent', 'one ruling, touching', '1 (twice)', 'yes', ans(['plane-section'], [PS('ruling')]),
        [{ shape: 'cylinder' }, planeAt(polar(1, Math.PI / 4), polar(1, Math.PI / 4))]),
    special('plane', 'cone', 'square to the axis', 'a circle', '2', 'yes', ans(['plane-section'], [PS('circle')]),
        [{ shape: 'frustum' }, planeAt([0, 0, 0.5], [0, 0, 1])]),
    special('plane', 'cone', 'parallel to a ruling', 'a parabola', '2', 'yes', ans(['plane-section'], [PS('conic-rational-bezier:parabola')]),
        [{ shape: 'frustum' }, planeAt([0.3, 0, 0], [4, 0, 1.5])]),
    special('plane', 'cone', 'steeper than the rulings', 'a hyperbola', '2', 'yes', ans(['plane-section'], [PS('conic-rational-bezier:hyperbola')]),
        [{ shape: 'frustum' }, planeAt([0.6, 0, 0], [1, 0, 0])]),
    special('plane', 'cone', 'pointed cone, aslant', 'an ellipse', '2', 'yes', ans(['plane-section'], [PS('traced')]),
        [{ shape: 'pointedCone' }, planeAt([0, 0, 0.5], [0.3, 0, 1])],
        { gap: 'issue 1032: a pointed cone is stored `trimmed-rail`, and its sections are traced per ruling, not written as the conic' }),
    special('plane', 'cone', 'pointed cone, through the axis', 'two rulings through the apex', '1 + 1', 'yes', ans(['plane-section'], [PS('ruling')], false),
        [{ shape: 'pointedCone' }, planeAt([0, 0, 0], polar(1, 0.5 + Math.PI / 2))], { gap: 'issue 1032: not certified' }),
    special('plane', 'torus', 'square to the axis', 'two circles', '2 + 2', 'yes', ans(['plane-section'], [PS('circle')]),
        [{ shape: 'torus' }, planeAt([0, 0, 0.3], [0, 0, 1])]),
    special('plane', 'torus', 'through the axis', 'two circles (meridians)', '2 + 2', 'yes', ans(['plane-section'], [PS('circle')]),
        [{ shape: 'torus' }, planeAt([0, 0, 0], polar(1, 0.5 + Math.PI / 2))]),
    special('plane', 'torus', 'bitangent', 'two circles (Villarceau circles)', '2 + 2', 'yes', ans(['plane-section'], [PS('traced')]),
        [{ shape: 'torus' }, planeAt([0, 0, 0], [0.3, 0, Math.sqrt(1 - 0.09)])],
        { gap: 'issue 1035: traced; a closed-form candidate under ADR-108 D2' }),
    special('plane', 'plane', 'one plane', 'the region inside both', '—', 'region', ans(['plane-section'], [], true, true),
        [{ shape: 'plane' }, { shape: 'plane' }]),
    special('cylinder', 'cylinder', 'equal radii, axes crossing', 'two ellipses (a Steinmetz pair)', '2 + 2', 'yes', ans(['plane-section'], [PS('ellipse')]),
        [{ shape: 'cylinder' }, { shape: 'cylinder', pose: { axis: [0, 1, 0], angle: 0.6 } }]),
    special('cylinder', 'cylinder', 'parallel axes', 'two rulings', '1 + 1', 'yes', ans(['ruled-parallel'], ['ruling']),
        [{ shape: 'cylinder' }, { shape: 'cylinder', arg: 1.3, pose: { move: [1.5, 0, 0] } }]),
    special('cylinder', 'cylinder', 'one axis, one radius', 'the region inside both', '—', 'region', ans(['ruled-parallel', 'ruled-trace'], ['ruling'], true, true),
        [{ shape: 'cylinder' }, { shape: 'cylinder', pose: { move: [0, 0, 1] } }]),
    special('cylinder', 'cone', 'one axis', 'a circle', '2', 'yes', ADR106,
        [{ shape: 'cylinder' }, { shape: 'frustum' }],
        { gap: 'issue 1035: two rail pairs about one axis meet in parallels, but the coaxial solve takes only pairs with a sphere or torus, so ADR-106 traces the circle; a closed-form candidate under ADR-108 D2' }),
    special('cone', 'cone', 'one axis', 'a circle', '2', 'yes', ADR106,
        [{ shape: 'frustum' }, { shape: 'frustumUp' }],
        { gap: 'issue 1035: as cylinder × cone about one axis' }),
    special('cylinder', 'sphere', 'center on the axis', 'two circles', '2 + 2', 'yes', ans(['plane-section'], [PS('circle')]),
        [{ shape: 'cylinder' }, { shape: 'sphere', pose: { move: [0, 0, 0.3] } }]),
    special('cone', 'sphere', 'center on the axis', 'two circles', '2 + 2', 'yes', ans(['plane-section'], [PS('circle')]),
        [{ shape: 'frustum' }, { shape: 'sphere', pose: { move: [0, 0, 0.3] } }]),
    special('cylinder', 'torus', 'one axis', 'two circles', '2 + 2', 'yes', ans(['plane-section'], [PS('circle')]),
        [{ shape: 'cylinder', arg: 1.6 }, { shape: 'torus' }]),
    special('cone', 'torus', 'one axis', 'two circles', '2 + 2', 'yes', ans(['plane-section'], [PS('circle')]),
        [{ shape: 'frustumUp' }, { shape: 'torus' }]),
    special('sphere', 'sphere', 'one center, one radius', 'the region inside both', '—', 'region', ans(['march'], [], false, true),
        [{ shape: 'sphere' }, { shape: 'sphere' }], { gap: 'issue 1034: not certified, with a cloud of contact points where patches share an edge' }),
    special('sphere', 'torus', 'center on the axis', 'two circles', '2 + 2', 'yes', ans(['plane-section'], [PS('circle')]),
        [{ shape: 'torus' }, { shape: 'sphere', pose: { move: [0, 0, 0.5] } }]),
    special('torus', 'torus', 'one axis', 'two circles', '2 + 2', 'yes', ans(['plane-section'], [PS('circle')]),
        [{ shape: 'torus' }, { shape: 'torus', pose: { move: [0, 0, 0.5] } }]),
];

// ─── The table as Markdown ───────────────────────────────────────────

/** The kernel's answer, in words. */
function answerText(a: Answer): string {
    const how: Record<FaceFaceMethod, string> = {
        'plane-section': 'plane section', 'ruled-trace': 'ruled trace (ADR-106)', 'ruled-parallel': 'parallel rulings', march: 'march',
    };
    const forms = a.forms.map((f) => f.replace(/^plane-section:/, '')).join(', ');
    return [a.methods.map((m) => how[m]).join(' + '), forms && `: ${forms}`, a.overlap ? ' (overlap)' : '', a.certified ? '' : ', not certified'].join('');
}

/**
 * {@link ROWS} as a Markdown table, one line per row.
 * @internal
 */
export function renderRows(rows: readonly Row[] = ROWS): string {
    const head = '| Pair | Position | Curve | Degree | Closed form | Kernel | Gap |\n|---|---|---|---|---|---|---|';
    const cell = (s: string) => s.replace(/\|/g, '\\|');
    return [head, ...rows.map((r) => `| ${r.a} × ${r.b} | ${r.position} | ${cell(r.curve)} | ${r.degree} | ${r.closedForm} | ${cell(answerText(r.answer))} | ${cell(r.gap ?? '')} |`)].join('\n');
}
