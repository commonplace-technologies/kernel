/**
 * The Push of one face into its solid (split out of
 * `OffsetPlanExecution.ts` without change): {@link carvePocketIntoSolid}
 * cuts the swept face out of the solid behind it (exactly, by the BSP
 * Boolean with the re-fit, or by the polyhedral composer), and the two
 * helpers it shares with the executors.
 */
import { Vector3 } from '../math/linear';
import { addPolygonPrismShell } from '../half-edge/CuboidBuilder';
import { flatFaceNormal } from '../half-edge/FaceRegion';
import { HalfEdgeMesh, type Face, type HalfEdge, type Vertex } from '../half-edge/HalfEdgeMesh';
import { giveHalfEdgeIds } from '../half-edge/FaceIdKeep';
import { TOLERANCES } from '../math/KernelTolerances';
import { validateMesh } from '../half-edge/MeshValidator';
import { cutterDepthInAir, cutterSpanInAir, densifiedOuterBoundary, isRefittableRailWall } from '../half-edge/OffsetPlan';
import { composePolyhedralSyncIfReady, liveComposerReady } from '../half-edge/LiveComposer';
import { closedShellsBeside, onOpenSheet } from '../half-edge/ShellParts';
import { onSheetAlone } from './CappedSheetSlab';
import { findSolidShells } from '../half-edge/DisjointShells';
import { detectSubRegionDispatch } from '../half-edge/SubRegionDispatch';
import { wallAboveOutline } from '../half-edge/SubRegionReach';
import { cutterFrame, healInscribedFace } from '../half-edge/SubRegionExtrude';
import { RAIL_SWEEP_HELD, railSweepOrNull } from './railSweepLoader';
import { sweepDirection, sweptFaceCutter } from '../half-edge/SweptFaceCutter';
import { carveCurvedFaceExactly, carveFlatFaceExactly, refusedFoldedCarve, hasCurvedFace, hasCurvedOutline } from '../half-edge/ExactCarve';
import { carveForwardPart } from '../half-edge/FoldedPush';
import { islandOutlines, moatAroundIslands, nothingBehind } from '../half-edge/IslandMoat';
import { partBehind, partLandedOn } from './PushToBackFace';
import { type OffsetNoticeEnv, refuse } from './OffsetStepEnv';
import { offsetSaid } from '../half-edge/OffsetSaid';
import { getPlanarityRel } from '../half-edge/useExactTopology';
import { wallFollowingCutter, wallsMissPrism } from './OffsetWallCutter';
import { snapWallsToCutterSides } from './OffsetWallSnap';
import { ANGULAR_RESOLUTION } from '../math/tolerances/basis';
import { say, sentences } from '../messages/say';
import * as libm from '../math/fdlibm';
import { frustumCarveKeepsGoneFacesGone, frustumNotchesEmpty, frustumSolid, type SlideFrustum } from './OffsetPastEvent';

/**
 * A face carved past the first event of its slide beside a leaning wall:
 * the frustum the slide sweeps (the only cutter tried: the straight prism
 * would leave spikes of the leaning walls), and the slide's own refusal for
 * where it is no answer.
 * @internal
 */
export interface PastEvent {
    readonly frustum: SlideFrustum;
    /** Said where the frustum is no answer, `sliced` then set where the push was made as one cut across the part instead (`sliceBeneath`). */
    readonly refuse: () => void;
    sliced?: boolean;
    /** The cutter `travel` deep where it is not the whole frustum: less what stands in the face, which keeps its ground. */
    readonly solid?: (travel: number) => HalfEdgeMesh | null;
}

/** The frustum of `past` cut out of a solid with a curved face by the exact Boolean, which keeps its curved faces; `false`, `host` as it was, where it is no answer. */
function carveFrustumExactly(host: HalfEdgeMesh, past: PastEvent, travel: number, carver: () => ReturnType<typeof railSweepOrNull> | 'loading'): boolean {
    const drill = carver();
    const cutter = past.solid ? past.solid(travel) : frustumSolid(past.frustum, travel);
    const before = host.toJSON();
    const cut = !!drill && drill !== 'loading' && !!cutter && drill.carveCutterExactly(host, cutter) === null;
    if (cut && frustumCarveKeepsGoneFacesGone(past.frustum, host)) return true;
    if (cut) host.fromJSON(before);
    past.refuse();
    return false;
}

/**
 * Translate every vertex in `vertices` by `shear` (ADR-095 amendment 2026-09-26).
 * @internal
 */
export function shearVertices(vertices: readonly Vertex[], shear: Vector3): void {
    for (const v of vertices) v.position.add(shear);
}

/**
 * Whether `face` is, or is drawn on (a `host-patch`
 * on), a wall the BSP Boolean's re-fit keeps on its surface
 * (`isRefittableRailWall`). A cut through one is carved by it.
 * @internal
 */
export function onCurvedRailWall(mesh: HalfEdgeMesh, face: Face): boolean {
    const wall = face.surface.kind === 'host-patch' ? mesh.faces.get(face.surface.hostFaceId) : face;
    return !!wall && isRefittableRailWall(wall);
}

/**
 * Bug-bash — offset-into-solid via the polyhedral composer.
 *
 * ADR-078 fast-follow: `distance` is now an explicit parameter (the
 * `OffsetPlan`'s signed distance) rather than read from the tool's live
 * distance, so a scripted or headless offset (the Offset verb) carves at
 * the depth it asks for. Refusals go to `env.notify`. `past`: the face
 * is pushed past the first event of its slide beside a leaning wall, and
 * carved by the frustum the slide sweeps or refused as the slide is.
 * @internal
 */
export function carvePocketIntoSolid(
    host: HalfEdgeMesh,
    face: Face,
    distance: number,
    shear: Vector3,
    env: OffsetNoticeEnv,
    past?: PastEvent,
): boolean {
    // The cutter's outline is the face's DENSIFIED outer boundary, not
    // its corners: a corner outline chords every arc (the pocket would
    // not match the curved preview) and does not exist at all for a
    // monogon / digon face. Same winding as the outer loop, so
    // `addPolygonPrismShell`'s Newell normal is the face's outward
    // normal and the signed `distance` keeps its meaning.
    const corners: Vector3[] = densifiedOuterBoundary(host, face);
    if (corners.length < 3) {
        refuse(env, 'degenerate-face', sentences(say('degenerate-face#corners')), /* internal */ `(pocket carve needs ≥ 3 boundary points; got ${corners.length})`);
        return false;
    }

    // The cutter's far cap never lies in the plane of a host face: a push that ends on a far
    // wall comes out past it (`cutterSpanInAir`). Flush, it left that wall in place — a pocket
    // with a zero-thickness floor instead of a hole.
    //
    // An inscribed face (a window drawn on a wall) is cut with the whole cutter in general
    // position: the face is healed out of its host, so no cutter wall runs along a host edge, and
    // the cutter starts a margin outside the face (flush, it left the window behind as a zero-volume
    // shell off-axis). A whole face of a solid keeps the flush start: its cutter's walls lie in the
    // solid's walls. Both moves follow the sweep, slant included; the heal is undone if the carve fails.
    const nn = sweepDirection(corners);
    const reach = Math.abs(distance);
    const span = { lift: 0, depth: reach };
    const flat = !!flatFaceNormal(host, face);
    if (!flat && distance < 0 && onOpenSheet(host, face)) {
        // No solid behind a curved face of an open sheet to carve, and its grown segment is not built (`carveOnOpenSheetGrows`):
        // the Boolean ran on the sheet and refused for an unbalanced seam (ABC 0007 00073035).
        refuse(env, 'curved-pull-unsupported', sentences(say('curved-pull-unsupported#open-surface')));
        return false;
    }
    const said = (c: string, m: string, d: string) => refuse(env, c, m, d);
    const carver = () => (RAIL_SWEEP_HELD ? null : railSweepOrNull() ?? 'loading');
    // A freeform wall that folds back along the push: the part that faces along it is carved (`FoldedPush`).
    const forward = flat || past || shear.lengthSq() > 0 ? 'unused' : carveForwardPart(host, face, nn, distance, (ahead, along) =>
        carveCurvedFaceExactly(host, ahead, along, -cutterDepthInAir(host, ahead, along, distance), true, carver, said));
    if (forward !== 'unused') return forward;
    face = host.faces.get(face.id) ?? face; // a split tried and taken back makes the face anew
    // A curved wall whose only cutter folds, or runs into itself, is refused before the cutter's span is measured.
    if (!flat && nn.lengthSq() > 0 && refusedFoldedCarve(host, face, nn, distance, said)) return false;
    const exactFlat = flat && hasCurvedFace(host); // R1: carved exactly or refused, flush (no heal)
    const islands = flat && !exactFlat && distance < 0 && !past?.solid ? islandOutlines(host, face) : []; // a pin in the face keeps its ground
    // R1 (`ExactCarve.ts`): curved faces kept; a curved outline on a flat solid carved flush, else composed; rail-wall windows re-fit (E2).
    const flatOutline = flat && !exactFlat && distance < 0 && nn.lengthSq() > 0 && hasCurvedOutline(host, face)
        ? carveFlatFaceExactly(host, face, -cutterDepthInAir(host, face, nn, distance), shear.lengthSq() > 0, carver, said)
        : 'unused';
    if (flatOutline !== 'unused') return flatOutline;
    // Past the first event of its slide beside a leaning wall: the frustum the slide sweeps, or the slide's refusal.
    if (past && !(flat && shear.lengthSq() === 0 && islands.length === 0 && distance < 0)) { past.refuse(); return false; }
    if (past && exactFlat) return carveFrustumExactly(host, past, -cutterDepthInAir(host, face, nn, distance), carver);
    let outline = corners;
    let beforeHeal: ReturnType<HalfEdgeMesh['toJSON']> | null = null;
    let rim: readonly RimHalf[] = []; // the healed face's edges, whose ids the cut's rim takes back
    if (distance < 0 && nn.lengthSq() > 0) {
        const window = !exactFlat && liveComposerReady() ? detectSubRegionDispatch(host, face) : null;
        const inAir = window ? cutterSpanInAir(host, face, nn, distance) : { lift: 0, depth: cutterDepthInAir(host, face, nn, distance) };
        span.depth = inAir.depth;
        if (window) {
            const snapshot = host.toJSON();
            const rimBefore = rimHalves(host, face);
            if (healInscribedFace(host, face)) {
                rim = rimBefore;
                // On a curved wall the cutter also starts above the wall
                // over the window (a cylinder bulges between a window's
                // corners): a cap of it left under the cutter's start
                // would come back as a loose sliver.
                const above = wallAboveOutline(host, window.hostFace, corners, nn);
                span.lift = inAir.lift + above;
                if (above > 0) {
                    // Its outline is not flat either: the cutter is the
                    // straight prism on the outline's shadow in the plane
                    // of its lowest point, so both its caps are flat.
                    const base = Math.min(...corners.map((c) => c.dot(nn)));
                    outline = corners.map((c) => c.clone().addScaledVector(nn, base - c.dot(nn)));
                }
                beforeHeal = snapshot;
            }
        }
    }
    if (past && (beforeHeal || span.lift !== 0)) { if (beforeHeal) host.fromJSON(beforeHeal); past.refuse(); return false; }
    const slantPerUnit = shear.clone().divideScalar(reach);
    const start = outline.map((c) => c.clone().addScaledVector(nn, span.lift).addScaledVector(slantPerUnit, -span.lift));
    const sweep = span.lift + span.depth;

    if (!flat && !(face.surface.kind === 'host-patch' && onCurvedRailWall(host, face))) {
        let whole: Set<string> | null = null;
        const carved = carveCurvedFaceExactly(host, face, nn, Math.sign(distance) * sweep, !beforeHeal && shear.lengthSq() === 0, carver, (code, message, detail) => {
            // Exactly to the far side of a lone part the push takes the part away, as a flat face's does below.
            whole = code === 'too-far' && !beforeHeal && distance < 0 ? partLandedOn(host, face, nn, distance) : null;
            if (!whole) refuse(env, code, message, detail);
        });
        if (whole) { host.deleteEntities(whole); return true; }
        if (!carved && beforeHeal) host.fromJSON(beforeHeal);
        return carved;
    }
    const whole: Set<string>[] = [];
    const exact = exactFlat ? carveFlatFaceExactly(host, face, Math.sign(distance) * sweep, shear.lengthSq() > 0, carver, (code, message, detail) => {
        // Exactly to the part's far end the push takes the part away; past it, that is as far as it goes (decision 2026-12-21).
        const part = code === 'too-far' && shear.lengthSq() === 0 ? partBehind(host, face) : null;
        if (part && Math.abs(part.far + distance) <= part.tol) whole.push(part.ids);
        else refuse(env, code, message, detail, part ? [-part.far] : undefined);
    }) : 'unused';
    if (whole.length > 0) { host.deleteEntities(whole[0]); return true; }
    if (exact !== 'unused') return exact;
    let sweptMesh = new HalfEdgeMesh(); // a curved face sweeps as its own surface
    let leaned: HalfEdgeMesh | null = null; // the prism with its sides in walls that lean under a fold
    try {
        sweptMesh = sweptFaceCutter(host, face, nn, Math.sign(distance) * sweep, span.lift, shear) ?? sweptMesh;
        if (sweptMesh.faces.size === 0) {
            addPolygonPrismShell(sweptMesh, start, Math.sign(distance) * sweep);
            // A wall beside the face that leans off the push by less than a fold: the cutter's wall lies in it.
            const far = past ? null : flat && !beforeHeal && span.lift === 0 && shear.lengthSq() === 0 && islands.length === 0
                ? leaningWallFarCorners(host, face, start, nn, Math.sign(distance) * sweep)
                : null;
            if (past) {
                leaned = past.solid ? past.solid(Math.sign(distance) * sweep) : frustumSolid(past.frustum, Math.sign(distance) * sweep);
                if (!leaned) { past.refuse(); return false; }
            } else if (far) {
                leaned = new HalfEdgeMesh();
                leaned.fromJSON(sweptMesh.toJSON());
                moveFarCorners(leaned, start, nn, Math.sign(distance) * sweep, far);
            }
        }
        // ADR-095 amendment 2026-09-26 — a slanted carve: the prism's far cap (every vertex off the
        // start plane) moves by the shear, so the cutter is the oblique prism the preview showed.
        if (shear.lengthSq() > 0) {
            const far = [...sweptMesh.vertices.values()].filter((v) =>
                Math.abs(v.position.clone().sub(start[0]).dot(nn)) > sweep / 2);
            // An unmoved cutter takes the shear itself, bit for bit.
            shearVertices(far, sweep === reach ? shear : slantPerUnit.clone().multiplyScalar(sweep));
        }
        if (islands.length > 0) {
            const moat = { nn, sign: Math.sign(distance), length: sweep, lift: span.lift, slantPerUnit };
            sweptMesh = moatAroundIslands(sweptMesh, islands, moat, cutterFrame(start));
        }
    } catch (err) {
        if (beforeHeal) host.fromJSON(beforeHeal);
        refuse(env, 
            'cannot-build', sentences(say('cannot-build#sweep')),
            err instanceof Error ? err.message : String(err),
        );
        return false;
    }

    // A window drawn on a rail wall (a cylinder, a cone, a `trimmed-rail`
    // face) is carved by the BSP Boolean with the re-fit on, so the wall stays on its surface.
    // The wall itself pushed in stays with the compositor.
    if (face.surface.kind === 'host-patch' && onCurvedRailWall(host, face)) {
        if (RAIL_SWEEP_HELD) {
            if (beforeHeal) host.fromJSON(beforeHeal);
            refuse(env, 
                'not-in-build', sentences(say('not-in-build#drill', { wall: 'curved' })),
                /* internal */ 'the Boolean carve is held out of this build',
            );
            return false;
        }
        const drill = railSweepOrNull();
        if (!drill) {
            if (beforeHeal) host.fromJSON(beforeHeal);
            refuse(env, 
                'loading', sentences(say('loading#rail-sweep')),
                /* internal */ 'the BSP chunk has not landed',
            );
            return false;
        }
        try {
            drill.carveCutterRefitted(host, sweptMesh);
        } catch (err) {
            if (beforeHeal) host.fromJSON(beforeHeal);
            refuse(env, 
                'cannot-build', sentences(say('cannot-build#composer')),
                err instanceof Error ? err.message : String(err),
            );
            return false;
        }
        return true;
    }

    // An open sheet (a box with no floor) has no inside for the composer: the exact Boolean cuts it, clear of its open edge.
    if (distance < 0 && !past && onOpenSheet(host, face)) {
        const drill = carver();
        if (drill && drill !== 'loading' && onSheetAlone(host, face.id, (sheet) => drill.carveCutterExactly(sheet, (leaned ?? sweptMesh).clone()) === null)) {
            keepRimIds(host, rim);
            return true;
        }
    }

    // The model's other solids: one the carve left as it was is not read for what stands behind the face.
    const shellsBefore = findSolidShells(host).solids;
    const otherSolids = shellsBefore.some((s) => s.has(face.id)) ? shellsBefore.filter((s) => !s.has(face.id)) : undefined;
    const solidBefore = closedShellsBeside(host, face); // The composer takes closed shells only; open geometry rides beside them (ADR-110 D7).
    let solid = solidBefore;
    // Composed in the cutter's own frame: its caps and walls, and the host faces they lie in, keep their planes through the composer's
    // float32 rounding wherever the solid sits. Shells that run through each other where it cuts (a soup's parts) are united if that is invalid.
    const carveWith = (cutter: HalfEdgeMesh) => {
        const composed = composePolyhedralSyncIfReady(solid.shells, cutter, undefined, cutterFrame(start));
        return composed?.overlappingShells && validateMesh(composed.mesh, '+1', { expectClosed: true }).length > 0
            ? composePolyhedralSyncIfReady(solid.shells, cutter, undefined, cutterFrame(start), true)
            : composed;
    };
    // The prism whose sides lie in walls leaning under a fold, where there are such walls. Where its carve is refused or
    // comes out invalid, the straight prism, then the cutter whose sides are the walls themselves (a mesh read from
    // triangles, each wall leaning its own way), then the straight prism with the walls put on its sides
    // (`snapWallsToCutterSides`: a wall's corners a hair off its plane). None valid: the first cutter's answer stands.
    // Where the first cutter's sides miss a wall, the walls' own cutter goes first: the other would leave the wall standing as a thin shell.
    const straightPush = flat && !beforeHeal && span.lift === 0 && shear.lengthSq() === 0 && islands.length === 0 && distance < 0;
    let unsnap: (() => void) | null = null;
    let following: HalfEdgeMesh | null = null; // the walls' own cutter, while it has not been tried
    const cutters: (() => HalfEdgeMesh | null)[] = past ? [() => leaned] : [
        () => {
            following = straightPush ? wallFollowingCutter(host, face, nn, -sweep) : null;
            if (!following || !wallsMissPrism(following, leaned ?? sweptMesh, nn, -sweep)) return null;
            const first = following;
            following = null;
            return first;
        },
        () => leaned ?? sweptMesh,
        () => (leaned ? sweptMesh : null),
        () => following,
        () => {
            unsnap = straightPush && !leaned ? snapWallsToCutterSides(host, face, nn) : null;
            if (!unsnap) return null;
            solid = closedShellsBeside(host, face);
            return sweptMesh;
        },
    ];
    let result: ReturnType<typeof carveWith> = null;
    try {
        let first: { result: ReturnType<typeof carveWith> } | { error: unknown } | null = null;
        let answered: (() => HalfEdgeMesh | null) | null = null;
        for (const make of cutters) {
            const cutter = make();
            if (!cutter) continue;
            let tried: ReturnType<typeof carveWith>;
            try {
                tried = carveWith(cutter);
            } catch (error) {
                first ??= { error };
                continue;
            }
            if (!tried?.mesh) { first ??= { result: tried }; break; } // still loading: no other cutter will do better
            if (validateMesh(tried.mesh, '+1', { expectClosed: true }).length === 0) { first = { result: tried }; answered = make; break; }
            first ??= { result: tried };
        }
        // The walls go back where they were unless the carve on them is the answer.
        if (unsnap && answered !== cutters[cutters.length - 1]) { (unsnap as () => void)(); solid = solidBefore; }
        if (!first) throw new Error('no cutter could be built');
        if ('error' in first) throw first.error;
        result = first.result;
        // What stands on the face goes on standing, down to the far side of what the push takes (decision 2026-12-24: a push past a back goes on).
        if (distance < 0 && result?.mesh && nothingBehind(result.mesh, corners[0], nn, otherSolids)) {
            if (beforeHeal) host.fromJSON(beforeHeal);
            // Exactly to the part's far end the push takes the part away, beside leaning walls too; past it, that is as far as it goes (decision 2026-12-21).
            const part = shear.lengthSq() > 0 ? null : partBehind(host, host.faces.get(face.id)!);
            if (part && Math.abs(part.far + distance) <= part.tol) {
                host.deleteEntities(part.ids);
                return true;
            }
            const said = offsetSaid('offset/too-far', { what: 'emptied' }, env.formatDistance);
            refuse(env, 'too-far', said.message, said.detail, part ? [-part.far] : undefined);
            return false;
        }
    } catch (err) {
        if (beforeHeal) host.fromJSON(beforeHeal);
        if (past) { past.refuse(); return false; }
        refuse(env, 
            'cannot-build', sentences(say('cannot-build#composer')),
            err instanceof Error ? err.message : String(err),
        );
        return false;
    }
    if (result?.mesh && past && !(frustumNotchesEmpty(past.frustum, solid.shells) && frustumCarveKeepsGoneFacesGone(past.frustum, result.mesh))) { past.refuse(); return false; }
    if (!result?.mesh) {
        if (beforeHeal) host.fromJSON(beforeHeal);
        refuse(env, 
            'loading', sentences(say('loading#composer')),
            /* internal */ '(polyhedral bridge not ready)',
        );
        return false;
    }

    // Bug-bash — strip the `kind: 'interior'` tag from every face in the composed result.
    for (const f of result.mesh.faces.values()) if (f.kind === 'interior') f.kind = undefined;

    // Sheets inside the solid are cut by the cutter too, once the drill has loaded (`carveSheetsCutBy`).
    const drill = solid.split?.sheets ? railSweepOrNull() : null;
    const carved = drill && solid.split ? drill.carveSheetsCutBy(result.mesh, solid.split, sweptMesh) : solid.carry(result.mesh);
    keepRimIds(carved, rim);
    host.fromJSON(carved.toJSON());
    return true;
}

/**
 * The far corners of the straight cutter of flat `face`, swept from its
 * outline `corners` by `travel` along `nn`, where a flat wall beside the
 * face leans off the push by more than the angular resolution and less
 * than the planarity band read as an angle (`getPlanarityRel`, the angle
 * under which rule 20 reads two faces as folded): that side of the cutter
 * lies in the wall's plane, as the face's own slide keeps it. `null` when
 * no wall leans so, or the outline is not the face's straight edges, or
 * a corner's two sides meet in no line that runs along the push.
 *
 * A straight cutter beside a wall with a slight draft (Thingi10K 472057:
 * a tube's 188 walls lean 0.057° from the axis it is pushed along) leaves
 * a wedge of the wall along the hole, a few thousandths thick at the far
 * end and nothing at the face: two faces at a 0.06° dihedral, a fold.
 * The push was refused (`cannot-build`).
 * @internal
 */
export function leaningWallFarCorners(host: HalfEdgeMesh, face: Face, corners: readonly Vector3[], nn: Vector3, travel: number): Vector3[] | null {
    const edges = host.getFaceEdges(face, 'outer');
    const n = corners.length;
    if (edges.length !== n || n < 3) return null;
    const fold = libm.sin(getPlanarityRel());
    const walls: Vector3[] = [];
    let leans = false;
    for (let i = 0; i < n; i++) {
        const he = edges[i];
        const [from, to] = [corners[(i - 1 + n) % n], corners[i]];
        if ((he.curve && he.curve.type !== 'line') || !he.vertex.position.equals(to)) return null;
        const along = to.clone().sub(from).normalize();
        let wall = along.clone().cross(nn).normalize();
        const beside = he.twin?.face;
        const m = beside && beside !== face ? flatFaceNormal(host, beside)?.normalize() : null;
        const lean = m ? Math.abs(m.dot(nn)) : 0;
        if (m && lean > ANGULAR_RESOLUTION && lean < fold) {
            // The wall's plane, turned about the edge to hold it exactly.
            wall = m.addScaledVector(along, -m.dot(along)).normalize();
            leans = true;
        }
        walls.push(wall);
    }
    if (!leans) return null;
    const far: Vector3[] = [];
    for (let i = 0; i < n; i++) {
        const [a, b] = [walls[i], walls[(i + 1) % n]];
        let line = a.clone().cross(b);
        // Two sides in one plane (a straight run of the outline): the push in it.
        if (line.length() < ANGULAR_RESOLUTION) line = nn.clone().addScaledVector(a, -nn.dot(a));
        line.normalize();
        const run = line.dot(nn);
        if (!(Math.abs(run) > RUN_ALONG_PUSH)) return null;
        far.push(corners[i].clone().addScaledVector(line, travel / run));
    }
    return far;
}

/**
 * The least cosine between the push and the line a corner of the cutter
 * runs along ({@link leaningWallFarCorners}). Two sides a few degrees
 * apart that each lean a thousandth meet in a line some hundredths off
 * the push (472057: 0.034 rad apart, 1e-3 and 4e-4 lean); two sides of
 * one straight run meet in the edge itself, across the push.
 */
const RUN_ALONG_PUSH = 0.5;

/** Move the far corners of a prism swept from `start` by `travel` along `nn` to `far`. */
function moveFarCorners(prism: HalfEdgeMesh, start: readonly Vector3[], nn: Vector3, travel: number, far: readonly Vector3[]): void {
    const straight = start.map((c) => c.clone().addScaledVector(nn, travel));
    for (const v of prism.vertices.values()) {
        if (!(Math.abs(v.position.clone().sub(start[0]).dot(nn)) > Math.abs(travel) / 2)) continue;
        let best = 0;
        for (let i = 1; i < straight.length; i++) if (straight[i].distanceToSquared(v.position) < straight[best].distanceToSquared(v.position)) best = i;
        v.position.copy(far[best]);
    }
}

/** A half-edge of a face's rim: its id, and where it runs from and to. */
interface RimHalf { readonly id: string; readonly from: Vector3; readonly to: Vector3 }

/** Both halves of each edge of `face`'s outline. */
function rimHalves(mesh: HalfEdgeMesh, face: Face): RimHalf[] {
    const out: RimHalf[] = [];
    for (const h of mesh.getFaceHalfEdges(face, 'outer')) {
        for (const x of [h, h.twin]) if (x?.twin) out.push({ id: x.id, from: x.twin.vertex.position.clone(), to: x.vertex.position.clone() });
    }
    return out;
}

/**
 * The healed face's rim, cut again by the cutter's walls, is the same
 * edges where the face was: each half that runs where a rim half ran
 * takes its id back, so the edges of the hole keep their ids, as a
 * pocket's do. The cutter's walls start on the rim, so its edges come
 * back where they were, to the composer's rounding.
 */
function keepRimIds(mesh: HalfEdgeMesh, rim: readonly RimHalf[]): void {
    if (rim.length === 0) return;
    const renames = new Map<HalfEdge, string>();
    const byHead = new Map<string, HalfEdge[]>();
    for (const h of mesh.halfEdges.values()) {
        if (!h.twin) continue;
        const list = byHead.get(h.vertex.id);
        if (list) list.push(h); else byHead.set(h.vertex.id, [h]);
    }
    const vertices = [...mesh.vertices.values()];
    for (const r of rim) {
        const tol = Math.max(TOLERANCES.retagLinearFloor, TOLERANCES.retagRelativeLinear * r.from.distanceTo(r.to));
        const head = vertices.find((v) => v.position.distanceTo(r.to) <= tol);
        const h = head && byHead.get(head.id)?.find((x) => x.twin!.vertex.position.distanceTo(r.from) <= tol);
        if (h && !renames.has(h)) renames.set(h, r.id);
    }
    giveHalfEdgeIds(mesh, renames);
}
