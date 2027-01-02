/**
 * ADR-123 phase 5 — panel contact: whether any two panels of a folding
 * sheet, or a panel and the rest of the model, pass through each other.
 * The Fold tool stops a fold where they would meet, and `Tab` lets them
 * pass (Q4).
 *
 * Passing through, not touching: two panels penetrate when each crosses
 * the other's plane (vertices strictly on both sides) and their crossings
 * overlap along the line the planes meet in. Layers lying on one another,
 * as a flat-folded sheet's do, touch and do not stop the fold; nor do two
 * panels across a crease, which the solver keeps from folding past 180°;
 * nor two panels that share a corner, where each is drawn in a hair
 * ({@link FOLD_CONTACT_SHRINK}) so the corner they share is not counted.
 *
 * Each panel is split into triangles once, at the sheet's rest positions;
 * a check reads the positions the solver gives, boxes each panel, and
 * tests the triangles of panels whose boxes meet. Which boxes meet is
 * found by sorting them along one axis and sweeping
 * ({@link PanelContact.nearPairs}), not by testing every pair: a crumpled
 * sheet of a few hundred facets has tens of thousands of pairs, and the
 * check runs at every solver step. The sheet is moving, so
 * the model's spatial index (the model at rest) has nothing to say here.
 *
 * The sheet is also tested against the rest of the
 * model near it ({@link ContactObstacles}, read by `ModelObstacles.ts`),
 * which stands still. A gesture checks each solver step as a step
 * ({@link PanelContact.step}), not only where it ends: a panel that went
 * from one side of another (or of a face of the model) to the other over
 * it within the step, or came down on it and left on its far side, is
 * through it (`ContactSweep.ts`), however fast it turned. A pair already through each other when the gesture starts is
 * left out of that gesture, and only that pair.
 *
 * @module
 */
import { earcut } from '../math/earcut';
import type { FoldSheet } from './FoldSheet';
import { FOLD_CONTACT_GAP, FOLD_CONTACT_REST, FOLD_CONTACT_SHRINK, FOLD_CONTACT_THROUGH, FOLD_CONTACT_THROUGH_REST } from '../math/tolerances/folding';
import { meetDuring, sideOf, sweepSide, triangleNormal } from './ContactSweep';
import type { PlateBodies } from './PlateContact';
import { hypot3 } from '../math/hypot';

/**
 * The rest of the model a sheet may meet as it folds: one entry per face,
 * its triangles where they stand, 9 numbers each. They do not move.
 * @internal
 */
export interface ContactObstacles {
    readonly triangles: readonly Float64Array[];
    /** Each entry's face id, when known: what {@link PanelContact.touchingFaceIds} names. */
    readonly faceIds?: readonly string[];
}

/**
 * Which of two panels lying on one another is on top, for a sheet folded
 * flat when a gesture begins (`LayerOrder.layerOrder`): their positions
 * alone do not say, since they coincide.
 * @internal
 */
export interface ContactLayers {
    /** The direction "on top" is measured along: the ground panel's front. */
    readonly up: readonly number[];
    /** For each pair of overlapping panels (key `"i,j"`, `i < j`), the panel on top. */
    readonly above: ReadonlyMap<string, number>;
}

/**
 * Where panels stand beyond their corners: a panel with a curved side
 * is placed by its rigid motion, not its corners alone.
 * The solver is one (`RigidFoldSolver.panelMotion`).
 * @internal
 */
export interface PanelPlacement {
    /** Panel `p`'s rigid motion since rest: rotation (9, row-major) then translation (3). */
    panelMotion(p: number): Float64Array;
}

/**
 * The contact check for one sheet, against itself and against the model.
 * Positions are the sheet's vertices, 3 each (the solver's); a panel with
 * a curved side is placed by `placement` when one is given, else taken at
 * rest.
 * @internal
 */
export class PanelContact {
    /** Each straight panel's triangles, as vertex indices, 3 per triangle; null for a filled one. */
    private readonly triangles: (Uint32Array | null)[];
    /**
     * Each straight panel's triangles' insets, 3 per triangle: how far
     * (as a barycentric part) the side opposite each corner is drawn in;
     * 0 for a side inside the panel.
     */
    private readonly insets: (Float64Array | null)[];
    /** Each panel with a curved side: its triangles at rest, drawn in, 9 numbers each. */
    private readonly fill: (Float64Array | null)[];
    /** Panel pairs to test (no crease between them), 2 per pair. */
    private readonly pairs: Uint32Array;
    /**
     * Each pair's index by its bodies, `lower * bodies + higher`, for
     * {@link nearPairs}; null when a pair is listed twice, and then every
     * pair is tested.
     */
    private readonly pairOf: Map<number, number> | null;
    /** The bodies in order along the axis {@link nearPairs} last swept, kept as the next sort's start. */
    private readonly order: Int32Array;
    /** {@link nearPairs}'s boxes (swept or not), 6 per body, and the pairs it found. */
    private readonly reach: Float64Array;
    private readonly near: Int32Array;
    /**
     * Whether each pair shares a corner. Such panels turn about it, and
     * near flat a hair's turn takes one from one side of the other's plane
     * to the other, round the corner and not through: a step is not tested
     * as a sweep for them, only where it ends.
     */
    private readonly cornered: Uint8Array;
    /** Each obstacle face's triangles, drawn in by {@link FOLD_CONTACT_SHRINK}, and its box. */
    private readonly obstacles: Float64Array[];
    /** Each obstacle's face id, when the obstacles named them. */
    private readonly obstacleFaceIds: (string | undefined)[];
    private readonly obstacleBox: Float64Array;
    private readonly gap: number;
    /** How close a corner is to a plane to lie on it ({@link FOLD_CONTACT_REST}). */
    private readonly rest: number;
    /**
     * How close one corner of a triangle is to the other's plane to be
     * taken as on it, the rest of the triangle off it: {@link gap} for
     * this check, {@link rest} for {@link coarse}.
     */
    private readonly snap: number;
    /** Each panel's triangles where the check stands, drawn in, 9 numbers each, and their boxes. */
    private now: Float64Array[];
    private readonly box: Float64Array;
    /** The same, at the step last accepted ({@link begin}, {@link step}). */
    private last: Float64Array[] | null = null;
    private readonly lastBox: Float64Array;
    /** Pairs through each other when the gesture began, which do not stop it: self pairs, then panel × obstacle. */
    private exempt: Uint8Array | null = null;
    /** What met at the step last refused, or at the state {@link throughAt} last found through: bodies, and model faces by obstacle. */
    private met: Met | null = null;
    /**
     * Triangle pairs where one lies on the other after the last accepted
     * step, keyed by {@link restKey}: the side it came down from
     * ({@link sweepSide}). The step being checked writes `nextResting`.
     */
    private resting = new Map<number, number>();
    private nextResting = new Map<number, number>();
    /** The most triangles of any panel or obstacle face, for {@link restKey}. */
    private readonly maxTriangles: number;
    /** ADR-135 D6: a thick sheet's plates and bands, tested in place of its panels. */
    private readonly plates: PlateBodies | null;
    /** How many bodies are tested: the panels, or the plates and bands. */
    private readonly bodies: number;
    /** How far each panel is drawn in ({@link FOLD_CONTACT_SHRINK}, or {@link FOLD_CONTACT_THROUGH} for {@link coarse}). */
    private readonly shrink: number;
    /** What this check was made of, to make {@link coarse} of. */
    private readonly made: { readonly sheet: FoldSheet; readonly obstacles?: ContactObstacles; readonly plates?: PlateBodies };
    /**
     * The same check at the coarser {@link FOLD_CONTACT_THROUGH} (and
     * {@link FOLD_CONTACT_THROUGH_REST}), made
     * when a gesture begins with a pair crossing only at this check's
     * resolution: that pair is tested at the coarser one ({@link begin}).
     */
    private coarse: PanelContact | null = null;
    /** Whether any pair is tested on {@link coarse} in this gesture. */
    private shallow = false;

    /**
     * `plates` (ADR-135 D6, `PlateContact.plateBodies`) tests a thick
     * sheet's plates and bands in place of its zero-thickness panels.
     * `shrink` and `rest` are relative to the sheet's size ({@link coarse}
     * reads both coarser).
     */
    constructor(sheet: FoldSheet, obstacles?: ContactObstacles, plates?: PlateBodies, shrink: number = FOLD_CONTACT_SHRINK, rest: number = FOLD_CONTACT_REST, snapToRest = false) {
        this.gap = sheet.scale * FOLD_CONTACT_GAP;
        this.rest = sheet.scale * rest;
        this.snap = snapToRest ? this.rest : this.gap;
        this.shrink = shrink;
        this.made = { sheet, obstacles, plates };
        this.plates = plates ?? null;
        this.bodies = plates?.count ?? sheet.panelIds.length;
        const p = sheet.positions;
        this.fill = sheet.panelVertices.map((_, k) => {
            if (plates) return null;
            const rest = sheet.panelFill?.[k];
            if (!rest) return null;
            const out = new Float64Array(rest.length - (rest.length % 9));
            for (let i = 0; i < out.length; i += 9) shrunkTriangle(rest, i, out, shrink);
            return out;
        });
        this.triangles = sheet.panelVertices.map((loop, k) => {
            if (this.fill[k] || plates) return null;
            const nx = sheet.panelNormals[k * 3], ny = sheet.panelNormals[k * 3 + 1], nz = sheet.panelNormals[k * 3 + 2];
            // Drop the normal's largest axis: the outline seen along it.
            const ax = Math.abs(nx), ay = Math.abs(ny), az = Math.abs(nz);
            const drop = az >= ax && az >= ay ? 2 : ax >= ay ? 0 : 1;
            // Keep the outline's turn as seen from the panel's front, so a
            // panel triangulates the same way flat and folded: earcut
            // reverses a clockwise outline, which picks other diagonals,
            // and the contact verdict at a panel resting on another then
            // differs between the fold that stopped there and the next.
            const turn = drop === 1 ? ny : drop === 0 ? nx : nz;
            const [u, v] = drop === 2 ? [0, 1] : drop === 0 ? [1, 2] : [2, 0];
            const [a, b] = turn >= 0 ? [u, v] : [v, u];
            const flat: number[] = [];
            const all = [...loop];
            const holeStarts: number[] = [];
            for (const h of sheet.panelHoles?.[k] ?? []) { holeStarts.push(all.length); all.push(...h); }
            for (const i of all) flat.push(p[i * 3 + a], p[i * 3 + b]);
            return Uint32Array.from(earcut(flat, holeStarts.length ? holeStarts : undefined), (t) => all[t]);
        });
        // Which side of each triangle is drawn in: a side on the panel's
        // outline, not one inside it (a diagonal the split chose, or a
        // bent panel's virtual crease). Drawing in every side would leave
        // a slit along each inner one, a hair wide, that a corner coming
        // down on it passes through unseen (fold soak); and the
        // slits would fall where the split put them, so the same sheet
        // split another way would read otherwise.
        const virtual = new Set<string>();
        for (const c of sheet.creases) if (c.virtual) virtual.add(edgeKey(c.start, c.end));
        this.insets = this.triangles.map((tris, k) => {
            if (!tris) return null;
            const outline = new Set<string>();
            for (const ring of [sheet.panelVertices[k], ...(sheet.panelHoles?.[k] ?? [])]) {
                ring.forEach((v, i) => {
                    const key = edgeKey(v, ring[(i + 1) % ring.length]);
                    if (!virtual.has(key)) outline.add(key);
                });
            }
            const out = new Float64Array(tris.length);
            for (let i = 0; i < tris.length; i += 3) {
                // The side opposite corner `j`.
                for (let j = 0; j < 3; j++) out[i + j] = outline.has(edgeKey(tris[i + (j + 1) % 3], tris[i + (j + 2) % 3])) ? shrink / 3 : 0;
            }
            return out;
        });
        const joined = new Set<string>();
        for (const c of sheet.creases) joined.add(c.out < c.in ? `${c.out},${c.in}` : `${c.in},${c.out}`);
        const pairs: number[] = [];
        const n = sheet.panelIds.length;
        for (let a = 0; a < n; a++) for (let b = a + 1; b < n; b++) if (!joined.has(`${a},${b}`)) pairs.push(a, b);
        const corners = sheet.panelVertices.map((loop) => new Set(loop));
        this.pairs = plates?.pairs ?? Uint32Array.from(pairs);
        let pairOf: Map<number, number> | null = new Map();
        for (let k = 0; k < this.pairs.length / 2; k++) {
            const a = this.pairs[k * 2], b = this.pairs[k * 2 + 1];
            const key = Math.min(a, b) * this.bodies + Math.max(a, b);
            if (a === b || pairOf.has(key)) { pairOf = null; break; }
            pairOf.set(key, k);
        }
        this.pairOf = pairOf;
        this.order = Int32Array.from({ length: this.bodies }, (_, k) => k);
        this.reach = new Float64Array(this.bodies * 6);
        this.near = new Int32Array(this.pairs.length / 2);
        this.cornered = plates?.cornered ?? Uint8Array.from({ length: pairs.length / 2 }, (_, k) =>
            sheet.panelVertices[pairs[k * 2 + 1]].some((v) => corners[pairs[k * 2]].has(v)) ? 1 : 0);
        this.now = plates
            ? plates.sizes.map((size) => new Float64Array(size))
            : sheet.panelVertices.map((_, k) => new Float64Array(this.fill[k]?.length ?? (this.triangles[k]!.length * 3)));
        this.box = new Float64Array(this.bodies * 6);
        this.lastBox = new Float64Array(this.bodies * 6);
        const kept = (obstacles?.triangles ?? []).map((_, f) => f).filter((f) => obstacles!.triangles[f].length >= 9);
        this.obstacleFaceIds = kept.map((f) => obstacles?.faceIds?.[f]);
        this.obstacles = kept.map((f) => obstacles!.triangles[f]).map((t) => {
            const out = new Float64Array(t.length - (t.length % 9));
            for (let i = 0; i < out.length; i += 9) shrunkTriangle(t, i, out, shrink);
            return out;
        });
        this.obstacleBox = new Float64Array(this.obstacles.length * 6);
        this.obstacles.forEach((t, f) => boxOf(t, this.obstacleBox, f * 6));
        this.maxTriangles = Math.max(1, ...this.now.map((t) => t.length / 9), ...this.obstacles.map((t) => t.length / 9));
    }

    /** Whether there is nothing to test (a sheet of one crease alone in the model). */
    get trivial(): boolean {
        return this.pairs.length === 0 && this.obstacles.length === 0;
    }

    /**
     * Whether any two panels, or a panel and the model, pass through each
     * other with the sheet's vertices at `positions`. `through` asks
     * whether they are through by more than this check resolves: crossing
     * at the coarser {@link FOLD_CONTACT_THROUGH}, with corners within
     * {@link FOLD_CONTACT_THROUGH_REST} of a plane on it, too. A fold
     * stopped at contact is never through so, however its panels are split.
     */
    penetrates(positions: Float64Array, placement?: PanelPlacement, through = false): boolean {
        if (through) return this.coarseCheck().penetrates(positions, placement);
        this.place(positions, placement);
        for (const k of this.nearPairs(false)) if (this.selfCross(k, false)) return true;
        for (let k = 0; k < this.bodies; k++) {
            for (let f = 0; f < this.obstacles.length; f++) if (this.obstacleCross(k, f, false)) return true;
        }
        return false;
    }

    /**
     * Start a gesture with the sheet at `positions`. Pairs already through
     * each other then are left out of {@link step} for its length: a fold
     * that starts through something is not stopped by it.
     *
     * A pair that crosses only at this check's resolution (a corner a
     * hair past a panel it came to rest on, read with the panels split
     * another way than when it stopped, fold soak) is not through:
     * it is tested for the gesture at the coarser {@link FOLD_CONTACT_THROUGH},
     * so it may move off or slide along, but not pass through.
     *
     * Panels lying on one another as it begins (within
     * {@link FOLD_CONTACT_REST}: a flat-folded stack, or a fold that
     * stopped where they met) are taken to have come down on each other
     * from the side they are on, so one that leaves the other through it
     * is stopped, and one that lifts off it is not. Which side that is
     * comes from `layers` (the sheet's layer order, when it is folded
     * flat), else from where they stand, read to the finer
     * {@link FOLD_CONTACT_GAP}; a pair across each other at that
     * resolution may leave either way.
     */
    begin(positions: Float64Array, placement?: PanelPlacement, layers?: ContactLayers): void {
        this.place(positions, placement);
        const self = this.pairs.length / 2;
        const panels = this.bodies;
        const exempt = new Uint8Array(self + panels * this.obstacles.length);
        for (const k of this.nearPairs(false)) if (this.selfCross(k, false)) exempt[k] = EXEMPT;
        for (let k = 0; k < panels; k++) {
            for (let f = 0; f < this.obstacles.length; f++) if (this.obstacleCross(k, f, false)) exempt[self + k * this.obstacles.length + f] = EXEMPT;
        }
        this.shallow = false;
        if (exempt.some((e) => e === EXEMPT)) {
            const coarse = this.coarseCheck();
            coarse.place(positions, placement);
            for (let k = 0; k < self; k++) if (exempt[k] && !coarse.selfCross(k, false)) { exempt[k] = SHALLOW; this.shallow = true; }
            for (let k = 0; k < panels; k++) {
                for (let f = 0; f < this.obstacles.length; f++) {
                    const e = self + k * this.obstacles.length + f;
                    if (exempt[e] && !coarse.obstacleCross(k, f, false)) { exempt[e] = SHALLOW; this.shallow = true; }
                }
            }
            if (this.shallow) {
                coarse.resting = new Map();
                coarse.accept();
            }
        }
        this.exempt = exempt;
        this.resting = new Map();
        if (!this.plates) this.seedResting(exempt, layers);
        this.accept();
    }

    /**
     * {@link begin}: each pair of triangles lying on one another rests on
     * the side `layers` gives, else the side it stands on.
     */
    private seedResting(exempt: Uint8Array, layers?: ContactLayers): void {
        const { gap, rest } = this;
        const up = layers?.up;
        for (const k of this.nearPairs(false)) {
            if (exempt[k] || this.cornered[k]) continue;
            const a = this.pairs[k * 2], b = this.pairs[k * 2 + 1];
            const top = layers?.above.get(a < b ? `${a},${b}` : `${b},${a}`);
            const ordered = top === a || top === b;
            const ta = this.now[a], tb = this.now[b];
            for (let i = 0; i < ta.length; i += 9) {
                const A = ta.subarray(i, i + 9);
                const na = triangleNormal(A);
                if (!na) continue;
                for (let j = 0; j < tb.length; j += 9) {
                    const B = tb.subarray(j, j + 9);
                    const nb = triangleNormal(B);
                    if (!nb) continue;
                    // A's side of B's plane, and B's of A's: "on top" along `up`, else where they stand.
                    const aSide = ordered ? (top === a ? 1 : -1) * Math.sign(nb[0] * up![0] + nb[1] * up![1] + nb[2] * up![2]) : sideOf(A, nb, B, gap);
                    const bSide = ordered ? (top === b ? 1 : -1) * Math.sign(na[0] * up![0] + na[1] * up![1] + na[2] * up![2]) : sideOf(B, na, A, gap);
                    const key = this.restKey(k, i / 9, j / 9);
                    // Lying on each other and over each other: the landing a sweep in place reads.
                    const va = sweepSide(A, A, B, B, gap, aSide, rest);
                    const vb = sweepSide(B, B, A, A, gap, bSide, rest);
                    if (va.resting) this.resting.set(key, va.resting);
                    if (vb.resting) this.resting.set(key + 1, vb.resting);
                }
            }
        }
    }

    /**
     * Whether the step from the positions last accepted to `positions`
     * may not be taken: a pair (not through each other when the gesture
     * began) is through each other at its end, or one went through the
     * other during it ({@link sweepSide}). A step that may be taken is
     * accepted: the next is measured from it.
     */
    step(positions: Float64Array, placement?: PanelPlacement): boolean {
        if (!this.last) this.begin(positions, placement);
        this.place(positions, placement);
        const self = this.pairs.length / 2;
        const exempt = this.exempt!;
        this.nextResting = new Map();
        // A refused step is read to its end, so that every pair that met is named.
        const met = new Met();
        for (const k of this.nearPairs(true)) if (!exempt[k] && this.selfCross(k, true)) met.pair(this.pairs[k * 2], this.pairs[k * 2 + 1]);
        const panels = this.bodies;
        for (let k = 0; k < panels; k++) {
            for (let f = 0; f < this.obstacles.length; f++) {
                if (!exempt[self + k * this.obstacles.length + f] && this.obstacleCross(k, f, true)) met.obstacle(k, f);
            }
        }
        if (met.any) return this.refused(met);
        const coarse = this.shallow ? this.coarse! : null;
        if (coarse) {
            coarse.place(positions, placement);
            coarse.nextResting = new Map();
            for (let k = 0; k < self; k++) if (exempt[k] === SHALLOW && coarse.selfCross(k, true)) met.pair(this.pairs[k * 2], this.pairs[k * 2 + 1]);
            for (let k = 0; k < panels; k++) {
                for (let f = 0; f < this.obstacles.length; f++) {
                    if (exempt[self + k * this.obstacles.length + f] === SHALLOW && coarse.obstacleCross(k, f, true)) met.obstacle(k, f);
                }
            }
            if (met.any) return this.refused(met);
            coarse.accept();
            coarse.resting = coarse.nextResting;
        }
        this.accept();
        this.resting = this.nextResting;
        return false;
    }

    /**
     * Whether no pair that {@link begin} kept in the gesture crosses with
     * the sheet's vertices at `positions`, read at this check's own
     * resolution, where the panels stand (not the way there). It moves
     * nothing: {@link step} still measures from the step last accepted.
     * A check made at the model's linear tolerance says whether a fold
     * stopped at contact clears by it (`RigidFoldSolver.backOff`).
     */
    clearAt(positions: Float64Array, placement?: PanelPlacement): boolean {
        const exempt = this.exempt;
        const self = this.pairs.length / 2;
        this.place(positions, placement);
        for (const k of this.nearPairs(false)) if (!exempt?.[k] && this.selfCross(k, false)) return false;
        for (let k = 0; k < this.bodies; k++) {
            for (let f = 0; f < this.obstacles.length; f++) {
                if (!exempt?.[self + k * this.obstacles.length + f] && this.obstacleCross(k, f, false)) return false;
            }
        }
        return true;
    }

    /** {@link step} refused: keep what met. */
    private refused(met: Met): true {
        this.met = met;
        return true;
    }

    /**
     * The faces that met at the step last refused ({@link step}), or at
     * the state {@link throughAt} last found through: the sheet's own
     * faces (a bend's band names the two faces it joins), then the model's,
     * each once. Empty when nothing met. {@link mark} keeps it too.
     */
    touchingFaceIds(): string[] {
        const met = this.met;
        if (!met) return [];
        const { sheet, plates } = this.made;
        const out = new Set<string>();
        for (const b of [...met.bodies].sort((x, y) => x - y)) {
            const n = sheet.panelIds.length;
            const panel = plates ? plates.panelOf[b] : b;
            if (panel >= 0) out.add(sheet.panelIds[panel]);
            else {
                const crease = plates ? sheet.creases[plates.bands[b - n]] : undefined;
                if (crease) { out.add(sheet.panelIds[crease.out]); out.add(sheet.panelIds[crease.in]); }
            }
        }
        for (const f of [...met.obstacles].sort((x, y) => x - y)) {
            const id = this.obstacleFaceIds[f];
            if (id !== undefined) out.add(id);
        }
        return [...out];
    }

    /**
     * Whether a pair that {@link begin} did not leave out is through each
     * other with the sheet's vertices at `positions`, by more than this
     * check resolves (as {@link penetrates} with `through`). It reads where
     * the panels stand, not the way there, and moves nothing: {@link step}
     * still measures from the step last accepted. A whole state asked of
     * Fold is refused so before any path to it is searched.
     */
    throughAt(positions: Float64Array, placement?: PanelPlacement): boolean {
        const exempt = this.exempt;
        const left = (k: number) => exempt?.[k] === EXEMPT;
        const coarse = this.coarseCheck();
        coarse.place(positions, placement);
        const self = this.pairs.length / 2;
        const met = new Met();
        for (const k of coarse.nearPairs(false)) if (!left(k) && coarse.selfCross(k, false)) met.pair(this.pairs[k * 2], this.pairs[k * 2 + 1]);
        for (let k = 0; k < this.bodies; k++) {
            for (let f = 0; f < this.obstacles.length; f++) {
                if (!left(self + k * this.obstacles.length + f) && coarse.obstacleCross(k, f, false)) met.obstacle(k, f);
            }
        }
        if (!met.any) return false;
        this.met = met;
        return true;
    }

    /**
     * Where {@link step} now measures from; the function returned goes
     * back there (a drive that tried one way and takes another).
     */
    mark(): () => void {
        const last = this.last?.map((t) => Float64Array.from(t)) ?? null;
        const lastBox = Float64Array.from(this.lastBox);
        const resting = new Map(this.resting);
        const met = this.met;
        const coarse = this.coarse?.mark();
        return () => {
            this.met = met;
            this.last = last?.map((t) => Float64Array.from(t)) ?? null;
            this.lastBox.set(lastBox);
            this.resting = new Map(resting);
            coarse?.();
        };
    }

    /**
     * This check at {@link FOLD_CONTACT_THROUGH} ({@link coarse}), made once.
     * It reads a panel as lying on another's plane at the coarser
     * {@link FOLD_CONTACT_THROUGH_REST} as well: drawn in alone, a layer
     * left a hair off another by a fold that stopped on it reads through
     * it or not by how the panels are split.
     */
    private coarseCheck(): PanelContact {
        const { sheet, obstacles, plates } = this.made;
        return (this.coarse ??= new PanelContact(sheet, obstacles, plates, FOLD_CONTACT_THROUGH, FOLD_CONTACT_THROUGH_REST, true));
    }

    /** Keep where the panels now stand as the step last accepted. */
    private accept(): void {
        if (!this.last) this.last = this.now.map((t) => new Float64Array(t.length));
        this.now.forEach((t, k) => this.last![k].set(t));
        this.lastBox.set(this.box);
    }

    /** Each panel's triangles (drawn in) and box with the vertices at `positions`. */
    private place(positions: Float64Array, placement?: PanelPlacement): void {
        if (this.plates) {
            this.plates.place(positions, this.now);
            this.now.forEach((out, k) => {
                for (let i = 0; i < out.length; i += 9) shrunkTriangle(out, i, out, this.shrink);
                boxOf(out, this.box, k * 6);
            });
            return;
        }
        this.now.forEach((out, k) => {
            const fill = this.fill[k];
            if (fill) {
                const m = placement?.panelMotion(k);
                if (!m) out.set(fill);
                else for (let i = 0; i < fill.length; i += 3) {
                    const x = fill[i], y = fill[i + 1], z = fill[i + 2];
                    out[i] = m[0] * x + m[1] * y + m[2] * z + m[9];
                    out[i + 1] = m[3] * x + m[4] * y + m[5] * z + m[10];
                    out[i + 2] = m[6] * x + m[7] * y + m[8] * z + m[11];
                }
            } else {
                const tris = this.triangles[k]!;
                const insets = this.insets[k]!;
                for (let i = 0; i < tris.length; i += 3) shrunk(positions, tris, insets, i, out, i * 3);
            }
            boxOf(out, this.box, k * 6);
        });
    }

    /** The key of triangles `i` and `j` of pair `pair` (self pairs, then panel × obstacle), even: +1 for the other way round. */
    private restKey(pair: number, i: number, j: number): number {
        const t = this.maxTriangles;
        return ((pair * t + i) * t + j) * 2;
    }

    /** {@link sweepSide} for one way round of a triangle pair, keeping what rests. */
    private swept(a0: Float64Array, a1: Float64Array, b0: Float64Array, b1: Float64Array, key: number): boolean {
        const before = this.resting.size ? this.resting.get(key) ?? 0 : 0;
        const v = sweepSide(a0, a1, b0, b1, this.gap, before, this.rest);
        if (v.resting) this.nextResting.set(key, v.resting);
        // A triangle that went round the other's edge within the step has not met it.
        if (v.through && this.exactSweep && !before && !meetDuring(a0, a1, b0, b1, this.gap)) return false;
        return v.through;
    }

    /**
     * Read a step's sweep exactly ({@link meetDuring}) rather than as
     * {@link sweepSide}'s conservative verdict: a flexible fold that slips
     * (`contact: 'slip'`) moves panels past each other's edges, which the
     * conservative reading takes for through.
     */
    exactSweep = false;

    /**
     * The self pairs whose boxes may meet (each box with its box at the
     * last step, when `swept`), rising: every pair {@link boxesMeet} lets
     * through is among them, so testing these in turn is testing every
     * pair in turn, with the rest left out. Sort and sweep along the axis
     * the boxes spread furthest on; the bodies' order from the last call
     * starts an insertion sort, which a step barely disturbs.
     */
    private nearPairs(swept: boolean): Int32Array {
        const n = this.bodies, all = this.pairs.length / 2;
        const { box, lastBox, reach, order, near, gap, pairOf } = this;
        let finite = pairOf !== null;
        for (let i = 0; i < n * 6; i++) {
            const v = swept ? (i % 6 < 3 ? Math.min(box[i], lastBox[i]) : Math.max(box[i], lastBox[i])) : box[i];
            if (Number.isNaN(v)) finite = false;
            reach[i] = v;
        }
        if (!finite) {
            for (let k = 0; k < all; k++) near[k] = k;
            return near;
        }
        // The axis whose boxes' centers spread furthest.
        let axis = 0, widest = -1;
        for (let d = 0; d < 3; d++) {
            let lo = Infinity, hi = -Infinity;
            for (let i = 0; i < n; i++) {
                const c = reach[i * 6 + d] + reach[i * 6 + 3 + d];
                if (c < lo) lo = c;
                if (c > hi) hi = c;
            }
            if (hi - lo > widest) { widest = hi - lo; axis = d; }
        }
        for (let s = 1; s < n; s++) {
            const i = order[s], lo = reach[i * 6 + axis];
            let t = s - 1;
            while (t >= 0 && reach[order[t] * 6 + axis] > lo) { order[t + 1] = order[t]; t--; }
            order[t + 1] = i;
        }
        const u = (axis + 1) % 3, w = (axis + 2) % 3;
        let m = 0;
        for (let s = 0; s < n; s++) {
            const i = order[s], o = i * 6;
            const end = reach[o + 3 + axis] + gap;
            for (let t = s + 1; t < n; t++) {
                const j = order[t], q = j * 6;
                // Sorted by low end: every later box starts past this one too.
                if (reach[q + axis] > end) break;
                if (reach[o + u] > reach[q + 3 + u] + gap || reach[q + u] > reach[o + 3 + u] + gap) continue;
                if (reach[o + w] > reach[q + 3 + w] + gap || reach[q + w] > reach[o + 3 + w] + gap) continue;
                const k = pairOf!.get(i < j ? i * n + j : j * n + i);
                if (k !== undefined) near[m++] = k;
            }
        }
        return near.subarray(0, m).sort();
    }

    /** Whether panel `a`'s box (with its box at the last step, when `swept`) meets the box at `other`, `o`. */
    private boxesMeet(a: number, other: Float64Array, o: number, swept: boolean): boolean {
        const { box, lastBox, gap } = this;
        for (let d = 0; d < 3; d++) {
            const lo = swept ? Math.min(box[a * 6 + d], lastBox[a * 6 + d]) : box[a * 6 + d];
            const hi = swept ? Math.max(box[a * 6 + 3 + d], lastBox[a * 6 + 3 + d]) : box[a * 6 + 3 + d];
            if (lo > other[o + 3 + d] + gap || other[o + d] > hi + gap) return false;
        }
        return true;
    }

    /** Self pair `k` crosses where the panels stand, or (`stepped`) went through during the step from the last. */
    private selfCross(k: number, stepped: boolean): boolean {
        const a = this.pairs[k * 2], b = this.pairs[k * 2 + 1];
        const swept = stepped && !this.cornered[k];
        if (!stepped) {
            if (!this.boxesMeet(a, this.box, b * 6, false)) return false;
        } else {
            // Both move: test a's swept box against b's swept box.
            const bb = SWEPT_SCRATCH;
            for (let d = 0; d < 3; d++) {
                bb[d] = Math.min(this.box[b * 6 + d], this.lastBox[b * 6 + d]);
                bb[3 + d] = Math.max(this.box[b * 6 + 3 + d], this.lastBox[b * 6 + 3 + d]);
            }
            if (!this.boxesMeet(a, bb, 0, true)) return false;
        }
        if (this.plates?.stacked(a, b, this.gap)) return true;
        const ta = this.now[a], tb = this.now[b];
        const pa = this.last?.[a], pb = this.last?.[b];
        const { gap, rest, snap } = this;
        // Triangles whose boxes (over the step, when swept) are further
        // apart than any of the check's distances neither cross, go
        // through nor rest on each other: only those near are tested.
        const margin = Math.max(gap, rest, snap);
        const boxesB = triangleBoxes(tb, swept ? pb! : null, TRI_BOXES_B);
        const boxA = TRI_BOX_A;
        for (let i = 0; i < ta.length; i += 9) {
            const A1 = ta.subarray(i, i + 9);
            triangleBox(ta, swept ? pa! : null, i, boxA, 0);
            for (let j = 0; j < tb.length; j += 9) {
                const o = (j / 9) * 6;
                if (boxA[0] > boxesB[o + 3] + margin || boxesB[o] > boxA[3] + margin
                    || boxA[1] > boxesB[o + 4] + margin || boxesB[o + 1] > boxA[4] + margin
                    || boxA[2] > boxesB[o + 5] + margin || boxesB[o + 2] > boxA[5] + margin) continue;
                const B1 = tb.subarray(j, j + 9);
                if (trianglesCross(A1, B1, gap, rest, snap)) return true;
                if (!swept) continue;
                const A0 = pa!.subarray(i, i + 9), B0 = pb!.subarray(j, j + 9);
                const key = this.restKey(k, i / 9, j / 9);
                if (this.swept(A0, A1, B0, B1, key) || this.swept(B0, B1, A0, A1, key + 1)) return true;
            }
        }
        return false;
    }

    /** Panel `k` and obstacle face `f`, as {@link selfCross}. */
    private obstacleCross(k: number, f: number, stepped: boolean): boolean {
        if (!this.boxesMeet(k, this.obstacleBox, f * 6, stepped)) return false;
        const ta = this.now[k], tb = this.obstacles[f];
        const pa = this.last?.[k];
        const { gap, rest, snap } = this;
        for (let i = 0; i < ta.length; i += 9) {
            const A1 = ta.subarray(i, i + 9);
            for (let j = 0; j < tb.length; j += 9) {
                const B1 = tb.subarray(j, j + 9);
                if (trianglesCross(A1, B1, gap, rest, snap)) return true;
                if (!stepped) continue;
                const A0 = pa!.subarray(i, i + 9);
                const key = this.restKey(this.pairs.length / 2 + k * this.obstacles.length + f, i / 9, j / 9);
                if (this.swept(A0, A1, B1, B1, key) || this.swept(B1, B1, A0, A1, key + 1)) return true;
            }
        }
        return false;
    }
}

const SWEPT_SCRATCH = new Float64Array(6);
const TRI_BOX_A = new Float64Array(6);
let TRI_BOXES_B = new Float64Array(0);

/** The box of the triangle at `i` of `now` (9 numbers each), with where it was in `last` too when given, written to `out` at `o`. */
function triangleBox(now: Float64Array, last: Float64Array | null, i: number, out: Float64Array, o: number): void {
    for (let d = 0; d < 3; d++) {
        let lo = Infinity, hi = -Infinity;
        for (let c = 0; c < 9; c += 3) {
            const v = now[i + c + d];
            if (v < lo) lo = v;
            if (v > hi) hi = v;
            if (last) {
                const w = last[i + c + d];
                if (w < lo) lo = w;
                if (w > hi) hi = w;
            }
        }
        out[o + d] = lo;
        out[o + 3 + d] = hi;
    }
}

/** {@link triangleBox} for every triangle of `now`, 6 numbers each, in a scratch array grown as needed. */
function triangleBoxes(now: Float64Array, last: Float64Array | null, scratch: Float64Array): Float64Array {
    const count = now.length / 9;
    if (scratch.length < count * 6) scratch = TRI_BOXES_B = new Float64Array(count * 6);
    for (let t = 0; t < count; t++) triangleBox(now, last, t * 9, scratch, t * 6);
    return scratch;
}

/** Bodies, and model faces by obstacle, that met ({@link PanelContact.touchingFaceIds}). */
class Met {
    readonly bodies = new Set<number>();
    readonly obstacles = new Set<number>();
    get any(): boolean {
        return this.bodies.size > 0 || this.obstacles.size > 0;
    }
    pair(a: number, b: number): void {
        this.bodies.add(a);
        this.bodies.add(b);
    }
    obstacle(body: number, f: number): void {
        this.bodies.add(body);
        this.obstacles.add(f);
    }
}

/** {@link PanelContact.begin}: a pair through each other when the gesture began, left out of it. */
const EXEMPT = 1;
/** {@link PanelContact.begin}: a pair crossing then only at the check's resolution, tested at the coarser one. */
const SHALLOW = 2;

/** Triangle at `i` of `src` (9 numbers each), drawn in towards its center by `shrink`, into `out` at `i`. */
function shrunkTriangle(src: Float64Array, i: number, out: Float64Array, shrink: number): void {
    for (let a = 0; a < 3; a++) {
        const c = (src[i + a] + src[i + 3 + a] + src[i + 6 + a]) / 3;
        for (let k = 0; k < 3; k++) out[i + k * 3 + a] = src[i + k * 3 + a] + (c - src[i + k * 3 + a]) * shrink;
    }
}

/** The box of points `t` (3 numbers each) into `out` at `o`. */
function boxOf(t: Float64Array, out: Float64Array, o: number): void {
    out[o] = out[o + 1] = out[o + 2] = Infinity;
    out[o + 3] = out[o + 4] = out[o + 5] = -Infinity;
    for (let i = 0; i < t.length; i += 3) for (let a = 0; a < 3; a++) {
        if (t[i + a] < out[o + a]) out[o + a] = t[i + a];
        if (t[i + a] > out[o + 3 + a]) out[o + 3 + a] = t[i + a];
    }
}

/**
 * Triangle `i` of `tris` at `positions`, its sides drawn in by `insets`
 * ({@link PanelContact.insets}), into `out` at `o`: each corner moved to
 * the point whose barycentric part along each other corner is that
 * corner's opposite side's inset. With every inset {@link FOLD_CONTACT_SHRINK}
 * / 3 it is the triangle drawn towards its center by FOLD_CONTACT_SHRINK.
 */
function shrunk(positions: Float64Array, tris: Uint32Array, insets: Float64Array, i: number, out: Float64Array, o: number): void {
    const e0 = insets[i], e1 = insets[i + 1], e2 = insets[i + 2];
    const v0 = tris[i] * 3, v1 = tris[i + 1] * 3, v2 = tris[i + 2] * 3;
    for (let a = 0; a < 3; a++) {
        const x0 = positions[v0 + a], x1 = positions[v1 + a], x2 = positions[v2 + a];
        out[o + a] = (1 - e1 - e2) * x0 + e1 * x1 + e2 * x2;
        out[o + 3 + a] = e0 * x0 + (1 - e0 - e2) * x1 + e2 * x2;
        out[o + 6 + a] = e0 * x0 + e1 * x1 + (1 - e0 - e1) * x2;
    }
}

/** An unordered key of the side between sheet vertices `a` and `b`. */
function edgeKey(a: number, b: number): string {
    return a < b ? `${a},${b}` : `${b},${a}`;
}

/**
 * Signed distances of `t`'s corners from the plane of `n` through `o`,
 * snapped to 0 within `snap`; null unless they straddle it. A triangle
 * whose corners are all within `rest` of the plane lies in it.
 */
function straddle(t: Float64Array, n: readonly number[], o: Float64Array, snap: number, rest: number): [number, number, number] | null {
    const d: [number, number, number] = [0, 0, 0];
    let above = false, below = false, off = false;
    for (let k = 0; k < 3; k++) {
        const x = n[0] * (t[k * 3] - o[0]) + n[1] * (t[k * 3 + 1] - o[1]) + n[2] * (t[k * 3 + 2] - o[2]);
        d[k] = Math.abs(x) <= snap ? 0 : x;
        if (d[k] > 0) above = true;
        if (d[k] < 0) below = true;
        if (Math.abs(x) > rest) off = true;
    }
    return above && below && off ? d : null;
}

/** Where triangle `t` crosses the other's plane, along `dir`: [from, to]. */
function crossing(t: Float64Array, d: readonly number[], dir: readonly number[]): [number, number] {
    const along = (k: number) => dir[0] * t[k * 3] + dir[1] * t[k * 3 + 1] + dir[2] * t[k * 3 + 2];
    let lo = Infinity, hi = -Infinity;
    const take = (x: number) => { if (x < lo) lo = x; if (x > hi) hi = x; };
    for (let k = 0; k < 3; k++) {
        if (d[k] === 0) take(along(k));
        const m = (k + 1) % 3;
        if (d[k] * d[m] < 0) {
            const s = d[k] / (d[k] - d[m]);
            take(along(k) + (along(m) - along(k)) * s);
        }
    }
    return [lo, hi];
}

/**
 * Whether two triangles (9 numbers each) pass through each other: each
 * straddles the other's plane (corners within `snap` of it on it, default
 * `gap`, and a triangle within `rest` of it, default `gap`, lying in it)
 * and their crossings overlap by more than `gap` (Möller's interval test,
 * touching left out).
 *
 * A coarser `snap` reads a corner near the plane as on it, which moves
 * where a side runs into the plane. For a side lying almost in the other
 * plane, that moves it far along the side: a panel resting edge-on
 * against another, its far corner a hair past the plane, then reads as
 * crossing all along that side, though the side's corners read where
 * they stand cross only where the other panel ends (fold hunt). Through
 * is then through either way, the corners snapped and where they stand.
 * @internal
 */
export function trianglesCross(A: Float64Array, B: Float64Array, gap: number, rest = gap, snap = gap): boolean {
    return crossesAt(A, B, gap, rest, snap) && (snap <= gap || crossesAt(A, B, gap, rest, gap));
}

/** {@link trianglesCross} with corners snapped to a plane within `snap` alone. */
function crossesAt(A: Float64Array, B: Float64Array, gap: number, rest: number, snap: number): boolean {
    const nb = triangleNormal(B), na = triangleNormal(A);
    if (!na || !nb) return false;
    const da = straddle(A, nb, B, snap, rest);
    if (!da) return false;
    const db = straddle(B, na, A, snap, rest);
    if (!db) return false;
    const dx = na[1] * nb[2] - na[2] * nb[1], dy = na[2] * nb[0] - na[0] * nb[2], dz = na[0] * nb[1] - na[1] * nb[0];
    const l = hypot3(dx, dy, dz);
    if (l === 0) return false;
    const dir = [dx / l, dy / l, dz / l];
    const [a0, a1] = crossing(A, da, dir);
    const [b0, b1] = crossing(B, db, dir);
    return Math.min(a1, b1) - Math.max(a0, b0) > gap;
}
