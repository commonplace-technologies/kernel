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
import { cutterSpanInAir, densifiedOuterBoundary, isRefittableRailWall } from '../half-edge/OffsetPlan';
import { composePolyhedralSyncIfReady, liveComposerReady } from '../half-edge/LiveComposer';
import { closedShellsBeside, onOpenSheet } from '../half-edge/ShellParts';
import { detectSubRegionDispatch } from '../half-edge/SubRegionDispatch';
import { wallAboveOutline } from '../half-edge/SubRegionReach';
import { cutterFrame, healInscribedFace } from '../half-edge/SubRegionExtrude';
import { RAIL_SWEEP_HELD, railSweepOrNull } from './railSweepLoader';
import { sweepDirection, sweptFaceCutter } from '../half-edge/SweptFaceCutter';
import { carveCurvedFaceExactly, carveFlatFaceExactly, refusedFoldedCarve, hasCurvedFace, hasCurvedOutline } from '../half-edge/ExactCarve';
import { islandOutlines, moatAroundIslands, nothingBehind } from '../half-edge/IslandMoat';
import { type OffsetNoticeEnv, refuse } from './OffsetStepEnv';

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
 * the depth it asks for. Refusals go to `env.notify`.
 * @internal
 */
export function carvePocketIntoSolid(
    host: HalfEdgeMesh,
    face: Face,
    distance: number,
    shear: Vector3,
    env: OffsetNoticeEnv,
): boolean {
    // The cutter's outline is the face's DENSIFIED outer boundary, not
    // its corners: a corner outline chords every arc (the pocket would
    // not match the curved preview) and does not exist at all for a
    // monogon / digon face. Same winding as the outer loop, so
    // `addPolygonPrismShell`'s Newell normal is the face's outward
    // normal and the signed `distance` keeps its meaning.
    const corners: Vector3[] = densifiedOuterBoundary(host, face);
    if (corners.length < 3) {
        refuse(env, 'offset.degenerate-face', 'That face has too few corners to offset.', `(pocket carve needs ≥ 3 boundary points; got ${corners.length})`);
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
        refuse(env, 'offset.curved-push-unsupported', 'That curved face is on an open surface, so there is no solid behind it to push into. Pushing in a curved face of an open surface is not supported yet.');
        return false;
    }
    const said = (c: string, m: string, d: string) => refuse(env, c, m, d);
    // A curved wall whose only cutter folds is refused before the cutter's span is measured.
    if (!flat && nn.lengthSq() > 0 && refusedFoldedCarve(host, face, nn, said)) return false;
    const exactFlat = flat && hasCurvedFace(host); // R1: carved exactly or refused, flush (no heal)
    const islands = flat && !exactFlat && distance < 0 ? islandOutlines(host, face) : []; // a pin in the face keeps its ground
    // R1 (`ExactCarve.ts`): curved faces kept; a curved outline on a flat solid carved flush, else composed; rail-wall windows re-fit (E2).
    const carver = () => (RAIL_SWEEP_HELD ? null : railSweepOrNull() ?? 'loading');
    const flatOutline = flat && !exactFlat && distance < 0 && nn.lengthSq() > 0 && hasCurvedOutline(host, face)
        ? carveFlatFaceExactly(host, face, -cutterSpanInAir(host, face, nn, distance).depth, shear.lengthSq() > 0, carver, said)
        : 'unused';
    if (flatOutline !== 'unused') return flatOutline;
    let outline = corners;
    let beforeHeal: ReturnType<HalfEdgeMesh['toJSON']> | null = null;
    let rim: readonly RimHalf[] = []; // the healed face's edges, whose ids the cut's rim takes back
    if (distance < 0 && nn.lengthSq() > 0) {
        const inAir = cutterSpanInAir(host, face, nn, distance);
        span.depth = inAir.depth;
        const window = !exactFlat && liveComposerReady() ? detectSubRegionDispatch(host, face) : null;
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
    const slantPerUnit = shear.clone().divideScalar(reach);
    const start = outline.map((c) => c.clone().addScaledVector(nn, span.lift).addScaledVector(slantPerUnit, -span.lift));
    const sweep = span.lift + span.depth;

    if (!flat && !(face.surface.kind === 'host-patch' && onCurvedRailWall(host, face))) {
        const carved = carveCurvedFaceExactly(host, face, nn, Math.sign(distance) * sweep, !beforeHeal && shear.lengthSq() === 0, carver, said);
        if (!carved && beforeHeal) host.fromJSON(beforeHeal);
        return carved;
    }
    const exact = exactFlat ? carveFlatFaceExactly(host, face, Math.sign(distance) * sweep, shear.lengthSq() > 0, carver, said) : 'unused';
    if (exact !== 'unused') return exact;
    let [sweptMesh, plain] = [new HalfEdgeMesh(), null as HalfEdgeMesh | null]; // a curved face sweeps as its own surface
    try {
        sweptMesh = sweptFaceCutter(host, face, nn, Math.sign(distance) * sweep, span.lift, shear) ?? sweptMesh;
        if (sweptMesh.faces.size === 0) addPolygonPrismShell(sweptMesh, start, Math.sign(distance) * sweep);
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
            [plain, sweptMesh] = [sweptMesh, moatAroundIslands(sweptMesh, islands, moat, cutterFrame(start))];
        }
    } catch (err) {
        if (beforeHeal) host.fromJSON(beforeHeal);
        refuse(env, 
            'offset.sweep-failed',
            'The offset volume could not be built. Try a different distance.',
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
                'offset.rail-drill-unavailable',
                'That window cannot be pushed through a curved wall in this build.',
                'the Boolean carve is held out of this build',
            );
            return false;
        }
        const drill = railSweepOrNull();
        if (!drill) {
            if (beforeHeal) host.fromJSON(beforeHeal);
            refuse(env, 
                'offset.rail-sweep-loading',
                'That push is still loading. Try the offset again in a moment.',
                'the BSP chunk has not landed',
            );
            return false;
        }
        try {
            drill.carveCutterRefitted(host, sweptMesh);
        } catch (err) {
            if (beforeHeal) host.fromJSON(beforeHeal);
            refuse(env, 
                'offset.composer-failed',
                'The offset could not be cut into the solid. Try again, or use a different distance.',
                err instanceof Error ? err.message : String(err),
            );
            return false;
        }
        return true;
    }

    const solid = closedShellsBeside(host, face); // The composer takes closed shells only; open geometry rides beside them (ADR-110 D7).
    let result;
    try {
        // Composed in the cutter's own frame: its caps and walls, and the host faces they lie in, keep their planes through the composer's
        // float32 rounding wherever the solid sits. Shells that run through each other where it cuts (a soup's parts) are united if that is invalid.
        result = composePolyhedralSyncIfReady(solid.shells, sweptMesh, undefined, cutterFrame(start));
        if (result?.overlappingShells && validateMesh(result.mesh, '+1', { expectClosed: true }).length > 0) {
            result = composePolyhedralSyncIfReady(solid.shells, sweptMesh, undefined, cutterFrame(start), true);
        }
        const trial = plain ? composePolyhedralSyncIfReady(solid.shells, plain, undefined, cutterFrame(start))?.mesh : result?.mesh;
        if (distance < 0 && trial && nothingBehind(trial, corners[0], nn)) { // plan 101 Q8: nothing, or only what stands on the face, left
            if (beforeHeal) host.fromJSON(beforeHeal);
            refuse(
                env,
                'offset.face-too-far',
                `Too far: that push would ${plain ? 'go through the' : 'remove the whole'} solid.`,
                `Offset: the solid behind the face is thinner than the push, so ${plain ? 'only what stands on the face' : 'nothing'} would be left.`,
            );
            return false;
        }
    } catch (err) {
        if (beforeHeal) host.fromJSON(beforeHeal);
        refuse(env, 
            'offset.composer-failed',
            'The offset could not be cut into the solid. Try again, or use a different distance.',
            err instanceof Error ? err.message : String(err),
        );
        return false;
    }
    if (!result?.mesh) {
        if (beforeHeal) host.fromJSON(beforeHeal);
        refuse(env, 
            'offset.composer-loading',
            'The solid engine is still loading. Try the offset again in a moment.',
            '(polyhedral bridge not ready)',
        );
        return false;
    }

    // Bug-bash — strip the `kind: 'interior'` tag from every face in the composed result.
    for (const f of result.mesh.faces.values()) if (f.kind === 'interior') f.kind = undefined;

    const carved = solid.carry(result.mesh);
    keepRimIds(carved, rim);
    host.fromJSON(carved.toJSON());
    return true;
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
