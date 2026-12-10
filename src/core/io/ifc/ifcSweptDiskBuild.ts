/**
 * Swept disks built: each a circle (or a ring) swept along its directrix
 * with the kernel's path sweep, its straight pieces and arcs drawn as the
 * kernel's own lines and arcs, so a bend comes out as the exact surface it
 * is. A disk the sweep refuses (a directrix that closes, or turns tighter
 * than the disk is wide) is reported with the sweep's reason.
 * @internal
 */
import { meshVerbContext } from '../../commands/MeshHistory';
import { meshDifference } from '../../bsp/MeshBoolean';
import { meshUnionOfParts } from '../../half-edge/DisjointShells';
import { HalfEdgeMesh } from '../../half-edge/HalfEdgeMesh';
import { drawCenterRadiusArc, drawCenterRadiusArcParams } from '../../verbs/arcVerb';
import { drawCircle } from '../../verbs/circleVerb';
import { drawPolyline } from '../../verbs/lineVerb';
import { pathSweep } from '../../verbs/pathSweepVerb';
import { revolveVerb } from '../../verbs/revolveVerb';
import type { IfcTurned } from './ifcCsg';
import { cross, unit, type V3 } from './ifcModel';
import type { PathPiece3, SweptDisk } from './ifcSweptDisk';

/**
 * What {@link buildSweptDisks} made: one mesh holding every disk built,
 * and why each disk not built was refused.
 * @internal
 */
export interface SweptDisksBuilt {
    mesh: HalfEdgeMesh | null;
    refused: string[];
}

/** The direction a directrix leaves its first point. */
function startTangent(p: PathPiece3): V3 {
    if (!p.arc) return unit([p.to[0] - p.from[0], p.to[1] - p.from[1], p.to[2] - p.from[2]]);
    const r: V3 = [p.from[0] - p.arc.center[0], p.from[1] - p.arc.center[1], p.from[2] - p.arc.center[2]];
    return unit(cross(p.arc.normal, r));
}

/** Each piece of `path` drawn into `ctx`'s mesh as the kernel's own line or arc; or the reason one was not. */
async function drawPath(ctx: ReturnType<typeof meshVerbContext>, path: readonly PathPiece3[]): Promise<string | null> {
    for (const p of path) {
        const drawn = p.arc
            ? await drawCenterRadiusArc(ctx, drawCenterRadiusArcParams.parse({ center: p.arc.center, start: p.from, normal: p.arc.normal, sweep: p.arc.sweep }))
            : await drawPolyline(ctx, { points: [p.from, p.to] });
        if (!drawn.ok) return drawn.error?.code ?? 'refused';
    }
    return null;
}

/** Every edge of `mesh` with no face on either side, each named once by one of its halves. */
function wireEdges(mesh: HalfEdgeMesh): string[] {
    const edges = new Map<string, string>();
    for (const h of mesh.halfEdges.values()) {
        const twin = h.twin;
        if (h.face || !twin || twin.face) continue;
        const key = h.id < twin.id ? h.id : twin.id;
        if (!edges.has(key)) edges.set(key, h.id);
    }
    return [...edges.values()];
}

/** A meridian turned a whole turn about its axis, in a mesh of its own; or the reason it was not made. */
async function turnMeridian(t: IfcTurned): Promise<HalfEdgeMesh | string> {
    const mesh = new HalfEdgeMesh();
    const ctx = meshVerbContext(mesh);
    const drawn = await drawPath(ctx, t.turn);
    if (drawn) return `the meridian was not drawn (${drawn})`;
    const turned = await revolveVerb(ctx, { profile: { kind: 'wire', edgeIds: wireEdges(mesh) }, axis: t.axis, degrees: 360 });
    if (!turned.ok) return `the revolve refused it (${turned.error?.code ?? 'refused'})`;
    return mesh;
}

/** A circle of `radius` swept along `path`, in a mesh of its own; or the reason it was not made. */
async function sweepCircle(radius: number, path: PathPiece3[]): Promise<HalfEdgeMesh | string> {
    const mesh = new HalfEdgeMesh();
    const ctx = meshVerbContext(mesh);
    const circle = await drawCircle(ctx, { center: path[0].from, radius, normal: startTangent(path[0]) });
    if (!circle.ok) return `the disk was not drawn (${circle.error?.code ?? 'refused'})`;
    const profile = [...mesh.faces.keys()];
    if (profile.length !== 1) return 'the disk was not drawn as one face';
    const drawn = await drawPath(ctx, path);
    if (drawn) return `the directrix was not drawn (${drawn})`;
    // The directrix: every edge with no face on either side.
    const swept = await pathSweep(ctx, { profileFaceId: profile[0], pathEdgeIds: wireEdges(mesh) });
    if (!swept.ok) return `the sweep refused it (${swept.error?.code ?? 'refused'})`;
    return mesh;
}

/**
 * Each swept disk as a solid: the circle swept along the directrix, and a
 * hollow one's inner circle swept the same way and cut from it with the
 * exact Boolean. Each turned meridian (a cone, a sphere) as the solid its
 * whole turn makes.
 * @internal
 */
export async function buildSweptDisks(disks: readonly (SweptDisk | IfcTurned)[]): Promise<SweptDisksBuilt> {
    const built: HalfEdgeMesh[] = [];
    const refused: string[] = [];
    for (const d of disks) {
        if ('turn' in d) {
            try {
                const made = await turnMeridian(d);
                if (typeof made === 'string') refused.push(`${d.what}: ${made}`);
                else built.push(made);
            } catch (e) {
                refused.push(`${d.what}: the revolve failed (${e instanceof Error ? e.message.split('\n')[0] : String(e)})`);
            }
            continue;
        }
        try {
            const outer = await sweepCircle(d.radius, d.path);
            if (typeof outer === 'string') { refused.push(`IfcSweptDiskSolid: ${outer}`); continue; }
            if (d.inner > 0) {
                const inner = await sweepCircle(d.inner, d.path);
                if (typeof inner === 'string') { refused.push(`IfcSweptDiskSolid: the inner ${inner.replace(/^the /, '')}`); continue; }
                const cut = meshDifference(outer, inner, { exactFirst: true, refitCurvedFaces: true });
                if (!cut.ok) { refused.push(`IfcSweptDiskSolid: the hollow was not cut (${cut.reason})`); continue; }
                built.push(cut.mesh);
            } else {
                built.push(outer);
            }
        } catch (e) {
            refused.push(`IfcSweptDiskSolid: the sweep failed (${e instanceof Error ? e.message.split('\n')[0] : String(e)})`);
        }
    }
    const mesh = built.length ? meshUnionOfParts(built[0], built.slice(1)) : null;
    return { mesh, refused };
}
