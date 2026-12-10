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

/** A circle of `radius` swept along `path`, in a mesh of its own; or the reason it was not made. */
async function sweepCircle(radius: number, path: PathPiece3[]): Promise<HalfEdgeMesh | string> {
    const mesh = new HalfEdgeMesh();
    const ctx = meshVerbContext(mesh);
    const circle = await drawCircle(ctx, { center: path[0].from, radius, normal: startTangent(path[0]) });
    if (!circle.ok) return `the disk was not drawn (${circle.error?.code ?? 'refused'})`;
    const profile = [...mesh.faces.keys()];
    if (profile.length !== 1) return 'the disk was not drawn as one face';
    for (const p of path) {
        const drawn = p.arc
            ? await drawCenterRadiusArc(ctx, drawCenterRadiusArcParams.parse({ center: p.arc.center, start: p.from, normal: p.arc.normal, sweep: p.arc.sweep }))
            : await drawPolyline(ctx, { points: [p.from, p.to] });
        if (!drawn.ok) return `the directrix was not drawn (${drawn.error?.code ?? 'refused'})`;
    }
    // The directrix: every edge with no face on either side, each named once.
    const edges = new Map<string, string>();
    for (const h of mesh.halfEdges.values()) {
        const twin = h.twin;
        if (h.face || !twin || twin.face) continue;
        const key = h.id < twin.id ? h.id : twin.id;
        if (!edges.has(key)) edges.set(key, h.id);
    }
    const swept = await pathSweep(ctx, { profileFaceId: profile[0], pathEdgeIds: [...edges.values()] });
    if (!swept.ok) return `the sweep refused it (${swept.error?.code ?? 'refused'})`;
    return mesh;
}

/**
 * Each swept disk as a solid: the circle swept along the directrix, and a
 * hollow one's inner circle swept the same way and cut from it with the
 * exact Boolean.
 * @internal
 */
export async function buildSweptDisks(disks: readonly SweptDisk[]): Promise<SweptDisksBuilt> {
    const built: HalfEdgeMesh[] = [];
    const refused: string[] = [];
    for (const d of disks) {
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
